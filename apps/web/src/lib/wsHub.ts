import { useEffect, useRef } from "react";
import { getAccessToken, getCompanyId, getCurrentUser } from "./auth";
import { registerTenantCacheReset } from "./queryClient";
import { WebSocketClient } from "./ws";

export type TenantWsChannel = "dashboard" | "whatsapp";

export interface TenantWsEventPayload {
  type?: string;
  companyId?: string;
  conversationId?: string | null;
  messageId?: string;
  proposalId?: string;
  status?: string;
  [key: string]: unknown;
}

type ParsedWsListener = (payload: TenantWsEventPayload) => void;

interface SocketEntry {
  client: WebSocketClient;
  listeners: Set<ParsedWsListener>;
  closeTimer: ReturnType<typeof setTimeout> | null;
}

const activeSockets = new Map<string, SocketEntry>();

function isTestRuntime(): boolean {
  return Boolean(typeof import.meta !== "undefined" && import.meta.env?.MODE === "test");
}

export function closeAllTenantSockets(): void {
  for (const entry of activeSockets.values()) {
    if (entry.closeTimer) {
      clearTimeout(entry.closeTimer);
    }
    entry.listeners.clear();
    entry.client.close();
  }
  activeSockets.clear();
}

registerTenantCacheReset(closeAllTenantSockets);

function buildChannelPath(channel: TenantWsChannel, companyId: string, token: string): string {
  const encodedToken = encodeURIComponent(token);
  if (channel === "dashboard") {
    return `/ws/dashboard/${companyId}/?token=${encodedToken}`;
  }
  return `/ws/whatsapp/${companyId}/?token=${encodedToken}`;
}

/**
 * Reference-counted tenant WebSocket subscription hook.
 * Deduplicates socket connections across sibling views (e.g. Inbox <-> Approvals),
 * parses JSON payloads once per incoming frame, and isolates connections by user/company.
 */
export function useTenantWsEvent(
  channel: TenantWsChannel,
  onEvent: ParsedWsListener,
  enabled = true
): void {
  const onEventRef = useRef(onEvent);

  useEffect(() => {
    onEventRef.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    if (!enabled) return;

    const companyId = getCompanyId();
    const token = getAccessToken();
    if (!companyId || !token) return;

    const user = getCurrentUser();
    const key = `${user?.id ?? "anon"}:${companyId}:${channel}`;

    let entry = activeSockets.get(key);
    if (!entry) {
      const client = new WebSocketClient(buildChannelPath(channel, companyId, token));
      const listeners = new Set<ParsedWsListener>();

      client.on("message", (rawEvent: unknown) => {
        const messageEvent = rawEvent as MessageEvent;
        if (typeof messageEvent?.data !== "string") return;
        let parsed: TenantWsEventPayload;
        try {
          parsed = JSON.parse(messageEvent.data) as TenantWsEventPayload;
        } catch {
          return;
        }
        // Filter initial connection handshake ACK on whatsapp channel
        if (parsed.type === "whatsapp.connected") {
          return;
        }
        for (const listener of listeners) {
          listener(parsed);
        }
      });

      entry = { client, listeners, closeTimer: null };
      activeSockets.set(key, entry);
      client.connect();
    } else if (entry.closeTimer) {
      clearTimeout(entry.closeTimer);
      entry.closeTimer = null;
    }

    const subscriber: ParsedWsListener = (payload) => {
      onEventRef.current(payload);
    };
    entry.listeners.add(subscriber);

    return () => {
      const current = activeSockets.get(key);
      if (!current) return;
      current.listeners.delete(subscriber);
      if (current.listeners.size === 0) {
        if (isTestRuntime()) {
          current.client.close();
          activeSockets.delete(key);
        } else {
          current.closeTimer = setTimeout(() => {
            const latest = activeSockets.get(key);
            if (latest?.listeners.size === 0) {
              latest.client.close();
              activeSockets.delete(key);
            }
          }, 150);
        }
      }
    };
  }, [channel, enabled]);
}
