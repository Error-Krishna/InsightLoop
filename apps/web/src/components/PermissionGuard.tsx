import type { ReactNode } from "react";
import { ShieldAlert } from "lucide-react";
import { Link } from "react-router-dom";
import type { PermissionKey } from "@insightloop/shared";
import { userHasPermission } from "../lib/auth";

interface PermissionGuardProps {
  required: PermissionKey | readonly PermissionKey[];
  matchMode?: "all" | "any";
  children: ReactNode;
}

export default function PermissionGuard({
  required,
  matchMode = "any",
  children,
}: PermissionGuardProps) {
  if (!userHasPermission(required, matchMode)) {
    return (
      <div className="mx-auto max-w-lg rounded-3xl border border-amber-200 bg-white p-8 text-center shadow-sm">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50 text-amber-600">
          <ShieldAlert className="h-6 w-6" />
        </div>
        <h2 className="text-lg font-bold text-slate-900">Access Restricted</h2>
        <p className="mt-2 text-sm text-slate-500">
          Your current role permissions do not allow viewing this section. Contact the Shiv Shambhu Jute Owner or Admin if you need access.
        </p>
        <Link
          to="/dashboard"
          className="mt-6 inline-flex items-center rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
        >
          Return to Workspace
        </Link>
      </div>
    );
  }

  return <>{children}</>;
}
