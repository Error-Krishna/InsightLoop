import { useQuery } from "@tanstack/react-query";
import { AlertCircle, Clock } from "lucide-react";
import api from "../lib/api";
import { getTenantCacheKey, queryKeys } from "../lib/queryClient";

export interface WhatsAppFeatureConnection {
  connected: boolean;
  feature_status?: "available" | "in_development";
  status?: string;
}

export function useWhatsAppFeatureStatus() {
  const tenantKey = getTenantCacheKey();
  const query = useQuery({
    queryKey: queryKeys.whatsapp.status(tenantKey),
    queryFn: async () => {
      try {
        const { data } = await api.get<WhatsAppFeatureConnection>("/whatsapp/connection/");
        return data;
      } catch {
        // Default safely to in_development if status endpoint is unreachable or unmocked
        return { connected: false, feature_status: "in_development" as const };
      }
    },
    staleTime: 60_000,
    retry: false,
  });

  const isAvailable = query.data?.feature_status === "available";
  return {
    isAvailable,
    isInDevelopment: !isAvailable,
    connection: query.data,
    isLoading: query.isLoading,
  };
}

export function WhatsAppInDevBadge({ className = "" }: { className?: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-800 ${className}`}
    >
      <Clock className="h-2.5 w-2.5 shrink-0" />
      In Development
    </span>
  );
}

export function WhatsAppInDevBanner({
  compact = false,
  title = "WhatsApp Integration — In Development",
  description = "WhatsApp Business messaging is currently in development and disabled across workspaces while Meta Cloud API approval is pending. Billing, PDF downloads, inventory, workers, ledger, and typed AI Business Notebook workflows remain fully operational.",
}: {
  compact?: boolean;
  title?: string;
  description?: string;
}) {
  return (
    <div
      role="status"
      className={`flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50/80 ${
        compact ? "p-3.5 text-xs" : "p-4 text-sm"
      } text-amber-900`}
    >
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-semibold text-amber-950">{title}</p>
          <WhatsAppInDevBadge />
        </div>
        <p className={`${compact ? "text-[11px]" : "text-xs"} leading-relaxed text-amber-800`}>
          {description}
        </p>
      </div>
    </div>
  );
}
