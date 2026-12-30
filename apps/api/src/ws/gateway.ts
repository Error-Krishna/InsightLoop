import { EventEmitter } from 'node:events';
import type { Server } from 'node:http';
import { URL } from 'node:url';
import { hasEffectivePermission } from '@insightloop/shared';
import { WebSocket, WebSocketServer } from 'ws';
import { AiService } from '../modules/ai/ai.service.js';
import { sanitizeDashboardOverview } from '../modules/dashboard/dashboard.controller.js';
import { DashboardService } from '../modules/dashboard/dashboard.service.js';
import { RbacService } from '../modules/rbac/rbac.service.js';
import { verifyAccessToken } from '../utils/jwt.js';
import { logger } from '../utils/logger.js';
import { publishWsCoordinationEvent, subscribeWsCoordinationEvents } from '../db/redis.js';
import { CacheService } from '../services/cache.service.js';
import type { EffectiveAuthContext } from '../types/express.js';
import type { TenantScope } from '../types/tenant.js';

export const wsEvents = new EventEmitter();

let coordinationRegistered = false;
function registerWsCacheListeners(): void {
  if (coordinationRegistered) return;
  coordinationRegistered = true;

  wsEvents.on('dashboard.update', (event: { companyId?: string; _fromRedis?: boolean }) => {
    if (!event?.companyId) return;
    void CacheService.invalidateCompanyNamespace(event.companyId, 'dashboard');
    if (!event._fromRedis) {
      void publishWsCoordinationEvent('dashboard.update', event);
    }
  });

  wsEvents.on('whatsapp.event', (event: { companyId?: string; _fromRedis?: boolean }) => {
    if (!event?.companyId || event._fromRedis) return;
    void publishWsCoordinationEvent('whatsapp.event', event);
  });
}

registerWsCacheListeners();

let globalWss: WebSocketServer | null = null;

export function closeWebSockets(code = 1001, reason = 'Server shutting down'): void {
  if (globalWss) {
    for (const client of globalWss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.close(code, reason);
      }
    }
  }
}

async function resolveSocketAuth(token: string) {
  const payload = verifyAccessToken(token);
  const authCtx = await RbacService.resolveEffectiveAuthContext({
    userId: payload.user_id,
    companyIdHint: payload.company_id,
    sessionId: payload.sid,
    tokenVersion: payload.tv,
    jwtRole: payload.role,
  });
  return { payload, authCtx };
}

export function setupWebSocketGateway(server: Server): WebSocketServer {
  void subscribeWsCoordinationEvents((event, payload) => {
    wsEvents.emit(event, { ...payload, _fromRedis: true });
  }).catch(() => {
    // SILENT-FALLBACK-REASON: Cross-instance Redis WS coordination degrades to local single-node EventEmitter
  });
  const wss = new WebSocketServer({ noServer: true });
  globalWss = wss;

  server.on('upgrade', (request, socket, head) => {
    try {
      const parsedUrl = new URL(request.url ?? '', `http://${request.headers.host ?? 'localhost'}`);
      const pathname = parsedUrl.pathname;

      if (
        pathname.startsWith('/ws/dashboard/') ||
        pathname.startsWith('/ws/whatsapp/') ||
        pathname.startsWith('/ws/ai-assistant/')
      ) {
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request);
        });
      } else {
        socket.destroy();
      }
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', (ws: WebSocket, request) => {
    void (async () => {
      const parsedUrl = new URL(request.url ?? '', `http://${request.headers.host ?? 'localhost'}`);
      const pathname = parsedUrl.pathname;

      // 1. DASHBOARD CONSUMER: /ws/dashboard/:companyId/
      if (pathname.startsWith('/ws/dashboard/')) {
        const authHeader = typeof request.headers.authorization === 'string' ? request.headers.authorization : '';
        const token =
          parsedUrl.searchParams.get('token') ||
          (authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null);

        if (!token) {
          ws.close(4001, 'Authentication token required');
          return;
        }

        let authCtx: EffectiveAuthContext | null;
        try {
          const resolved = await resolveSocketAuth(token);
          authCtx = resolved.authCtx;
        } catch {
          ws.close(4001, 'Invalid or expired token');
          return;
        }

        if (!authCtx) {
          ws.close(4001, 'User not found or deactivated');
          return;
        }

        if (!authCtx.isOwner && !authCtx.permissions.has('dashboard.view')) {
          ws.close(4003, 'Permission denied for dashboard stream');
          return;
        }

        const companyId = authCtx.companyId;
        const match = /^\/ws\/dashboard\/([^/]+)\/?$/.exec(pathname);
        if (match?.[1] && match[1] !== companyId) {
          ws.close(4001, 'Cross-company dashboard access forbidden');
          return;
        }

        const scope: TenantScope = { companyId };

        try {
          const data = await DashboardService.getDashboardData(scope);
          ws.send(JSON.stringify(sanitizeDashboardOverview(data, authCtx)));
        } catch (err) {
          logger.error({ err }, 'Failed to send initial dashboard snapshot');
        }

        const boundUserId = authCtx.userId;
        const boundSid = authCtx.sessionId;
        const onUpdate = (event: { companyId: string; data?: unknown }) => {
          if (event.companyId !== companyId || ws.readyState !== WebSocket.OPEN) return;
          void (async () => {
            const liveAuth = await RbacService.resolveEffectiveAuthContext({
              userId: boundUserId,
              companyIdHint: companyId,
              sessionId: boundSid,
            });
            if (!liveAuth || (!liveAuth.isOwner && !liveAuth.permissions.has('dashboard.view'))) {
              ws.close(4001, 'Session or permission revoked');
              return;
            }
            if (event.data) {
              ws.send(
                JSON.stringify(
                  sanitizeDashboardOverview(event.data as Record<string, unknown>, liveAuth)
                )
              );
            } else {
              CacheService.invalidateCompanyNamespace(companyId, 'dashboard')
                .then(() => DashboardService.getDashboardData(scope))
                .then((freshData) => {
                  if (ws.readyState === WebSocket.OPEN) {
                    ws.send(
                      JSON.stringify(
                        sanitizeDashboardOverview(freshData, liveAuth)
                      )
                    );
                  }
                })
                .catch((_err: unknown) => {
                  // SILENT-FALLBACK-REASON: Live dashboard update drop handled on next broadcast
                });
            }
          })();
        };

        wsEvents.on('dashboard.update', onUpdate);
        ws.on('close', () => {
          wsEvents.off('dashboard.update', onUpdate);
        });
        return;
      }

      // 1b. WHATSAPP & APPROVALS REALTIME CONSUMER: /ws/whatsapp/:companyId/
      if (pathname.startsWith('/ws/whatsapp/')) {
        const authHeader = typeof request.headers.authorization === 'string' ? request.headers.authorization : '';
        const token =
          parsedUrl.searchParams.get('token') ||
          (authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null);

        if (!token) {
          ws.close(4001, 'Authentication token required');
          return;
        }

        let authCtx: EffectiveAuthContext | null;
        try {
          const resolved = await resolveSocketAuth(token);
          authCtx = resolved.authCtx;
        } catch {
          ws.close(4001, 'Invalid or expired token');
          return;
        }

        if (!authCtx) {
          ws.close(4001, 'User not found or deactivated');
          return;
        }

        if (
          !authCtx.isOwner &&
          !hasEffectivePermission(authCtx.permissions, ['whatsapp.view', 'approvals.view'], 'any')
        ) {
          ws.close(4003, 'Permission denied for WhatsApp/Approvals stream');
          return;
        }

        const companyId = authCtx.companyId;
        const match = /^\/ws\/whatsapp\/([^/]+)\/?$/.exec(pathname);
        if (!companyId || (match?.[1] && match[1] !== companyId)) {
          ws.close(4001, 'Cross-company WhatsApp stream access forbidden');
          return;
        }

        const boundUserId = authCtx.userId;
        const boundSid = authCtx.sessionId;
        const onWhatsAppEvent = (event: { companyId: string; type: string; [key: string]: unknown }) => {
          if (event.companyId !== companyId || ws.readyState !== WebSocket.OPEN) return;
          void (async () => {
            const liveAuth = await RbacService.resolveEffectiveAuthContext({
              userId: boundUserId,
              companyIdHint: companyId,
              sessionId: boundSid,
            });
            if (!liveAuth) {
              ws.close(4001, 'Session or user revoked');
              return;
            }
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify(event));
            }
          })();
        };

        wsEvents.on('whatsapp.event', onWhatsAppEvent);
        ws.on('close', () => {
          wsEvents.off('whatsapp.event', onWhatsAppEvent);
        });
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'whatsapp.connected', companyId }));
        }
        return;
      }

      // 2. AI ASSISTANT CONSUMER: /ws/ai-assistant/
      if (pathname.startsWith('/ws/ai-assistant/')) {
        let authenticated = false;
        let authState: EffectiveAuthContext | null = null;
        let readyForMessages = false;
        const pendingMessages: unknown[] = [];

        const handleAiMessage = async (data: unknown) => {
          try {
            const msgStr = typeof data === 'string' ? data : String(data);
            const msg = JSON.parse(msgStr) as { token?: string; command?: string; assistant?: string };

            if (!authenticated) {
              if (msg.token) {
                try {
                  const resolved = await resolveSocketAuth(msg.token);
                  if (!resolved.authCtx) {
                    ws.send(JSON.stringify({ type: 'error', content: 'User not found or deactivated.' }));
                    ws.close(4001, 'User deactivated');
                    return;
                  }
                  authState = resolved.authCtx;
                  authenticated = true;
                  ws.send(
                    JSON.stringify({
                      type: 'session_status',
                      authenticated: true,
                    })
                  );
                  return;
                } catch {
                  ws.send(
                    JSON.stringify({
                      type: 'error',
                      content: 'Invalid or expired token.',
                    })
                  );
                  ws.close(4001, 'Invalid or expired token');
                  return;
                }
              } else {
                ws.send(
                  JSON.stringify({
                    type: 'error',
                    content: 'Authentication required.',
                  })
                );
                return;
              }
            }

            // Live RBAC & deactivation check before executing every AI command
            const liveAuth = authState
              ? await RbacService.resolveEffectiveAuthContext({
                  userId: authState.userId,
                  companyIdHint: authState.companyId,
                  sessionId: authState.sessionId,
                })
              : null;

            if (!liveAuth) {
              ws.send(
                JSON.stringify({
                  type: 'error',
                  action: 'error',
                  content: 'User account has been deactivated or session expired.',
                })
              );
              ws.close(4001, 'User revoked');
              return;
            }

            if (
              !liveAuth.isOwner &&
              !hasEffectivePermission(
                liveAuth.permissions,
                ['ai_notebook.view', 'reports.view', 'dashboard.view'],
                'any'
              )
            ) {
              ws.send(
                JSON.stringify({
                  type: 'error',
                  action: 'error',
                  content: 'Permission denied for AI Assistant.',
                })
              );
              return;
            }

            const command = msg.command ?? '';
            const assistant = msg.assistant ?? 'jarvis';
            const scope: TenantScope = { companyId: liveAuth.companyId };
            const response = await AiService.processAiCommand(
              scope,
              liveAuth.email,
              command,
              assistant,
              liveAuth
            );
            ws.send(JSON.stringify(response));
          } catch {
            ws.send(
              JSON.stringify({
                type: 'error',
                action: 'error',
                content:
                  'Error processing your request: An unexpected error occurred while processing your command.',
              })
            );
          }
        };

        ws.on('message', (data) => {
          if (!readyForMessages) {
            pendingMessages.push(data);
            return;
          }
          void handleAiMessage(data);
        });

        const authHeader = typeof request.headers.authorization === 'string' ? request.headers.authorization : '';
        const tokenParam =
          parsedUrl.searchParams.get('token') ||
          (authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null);

        if (tokenParam) {
          try {
            const resolved = await resolveSocketAuth(tokenParam);
            if (!resolved.authCtx) {
              ws.close(4001, 'User not found or deleted');
              return;
            }
            authState = resolved.authCtx;
            authenticated = true;
          } catch {
            ws.close(4001, 'Invalid or expired token');
            return;
          }
        }

        ws.send(
          JSON.stringify({
            type: 'session_status',
            authenticated,
            message: 'Connected to AI Assistant',
          })
        );
        readyForMessages = true;
        for (const buffered of pendingMessages.splice(0, pendingMessages.length)) {
          await handleAiMessage(buffered);
        }
        return;
      }
    })();
  });

  return wss;
}
