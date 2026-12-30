import { lazy, Suspense } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import ProtectedRoute from "./components/ProtectedRoute";
import PermissionGuard from "./components/PermissionGuard";
import ErrorBoundary from "./components/ErrorBoundary";
import DashboardLayout from "./features/dashboard/DashboardLayout";

const LoginPage = lazy(() => import("./features/auth/LoginPage"));
const SetupPage = lazy(() => import("./features/auth/SetupPage"));
const ChangePasswordPage = lazy(() => import("./features/auth/ChangePasswordPage"));
const ForgotPasswordPage = lazy(() => import("./features/auth/ForgotPasswordPage"));
const ResetPasswordPage = lazy(() => import("./features/auth/ResetPasswordPage"));
const KachaBillPage = lazy(() => import("./features/bills/KachaBillPage"));
const PakkaBillPage = lazy(() => import("./features/bills/PakkaBillPage"));
const OrderDetailPage = lazy(() => import("./features/bills/OrderDetailPage"));
const DashboardPage = lazy(() => import("./features/dashboard/DashboardPage"));
const FinishedInventoryPage = lazy(() => import("./features/inventory/FinishedInventoryPage"));
const SemiFinishedInventoryPage = lazy(() => import("./features/inventory/SemiFinishedInventoryPage"));
const RawInventoryPage = lazy(() => import("./features/inventory/RawInventoryPage"));
const WarehousesPage = lazy(() => import("./features/inventory/WarehousesPage"));
const LandingPage = lazy(() => import("./features/landing/LandingPage"));
const ChatPage = lazy(() => import("./features/ai/ChatPage"));
const ProfilePage = lazy(() => import("./features/profile/ProfilePage"));
const SettingsPage = lazy(() => import("./features/settings/SettingsPage"));
const WhatsAppSettingsPage = lazy(() => import("./features/whatsapp/WhatsAppSettingsPage"));
const WhatsAppInboxPage = lazy(() => import("./features/whatsapp/WhatsAppInboxPage"));
const AiNotebookPage = lazy(() => import("./features/notebook/AiNotebookPage"));
const ApprovalsCenterPage = lazy(() => import("./features/approvals/ApprovalsCenterPage"));
const WorkersPage = lazy(() => import("./features/workers/WorkersPage"));
const UsersPage = lazy(() => import("./features/users/UsersPage"));
const RolesPage = lazy(() => import("./features/roles/RolesPage"));
const AuditLogsPage = lazy(() => import("./features/audit/AuditLogsPage"));

function RouteFallback() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50">
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-slate-200 border-t-blue-600" />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/setup" element={<SetupPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          {/* Public SaaS signup removed; redirect cleanly to private login */}
          <Route path="/signup" element={<Navigate to="/login" replace />} />

          <Route element={<ProtectedRoute />}>
            <Route path="/change-password" element={<ChangePasswordPage />} />
            <Route element={<DashboardLayout />}>
              <Route
                path="/dashboard"
                element={
                  <PermissionGuard required="dashboard.view">
                    <DashboardPage />
                  </PermissionGuard>
                }
              />
              <Route
                path="/bills/kacha"
                element={
                  <PermissionGuard required={["bills.view", "orders.view"]}>
                    <KachaBillPage />
                  </PermissionGuard>
                }
              />
              <Route
                path="/bills/pakka"
                element={
                  <PermissionGuard required={["invoices.view", "orders.view"]}>
                    <PakkaBillPage />
                  </PermissionGuard>
                }
              />
              <Route
                path="/bills/order/:id"
                element={
                  <PermissionGuard required={["bills.view", "invoices.view", "orders.view"]}>
                    <OrderDetailPage />
                  </PermissionGuard>
                }
              />
              <Route
                path="/inventory/finished"
                element={
                  <PermissionGuard required="inventory.view">
                    <FinishedInventoryPage />
                  </PermissionGuard>
                }
              />
              <Route
                path="/inventory/semi-finished"
                element={
                  <PermissionGuard required="inventory.view">
                    <SemiFinishedInventoryPage />
                  </PermissionGuard>
                }
              />
              <Route
                path="/inventory/raw"
                element={
                  <PermissionGuard required="inventory.view">
                    <RawInventoryPage />
                  </PermissionGuard>
                }
              />
              <Route
                path="/inventory/warehouses"
                element={
                  <PermissionGuard required={["warehouses.view", "inventory.view"]}>
                    <WarehousesPage />
                  </PermissionGuard>
                }
              />
              <Route
                path="/workers"
                element={
                  <PermissionGuard required={["workers.view", "production.view"]}>
                    <WorkersPage />
                  </PermissionGuard>
                }
              />
              <Route
                path="/ai-assistant"
                element={
                  <PermissionGuard required={["ai_notebook.view", "reports.view", "dashboard.view"]}>
                    <ChatPage />
                  </PermissionGuard>
                }
              />
              <Route path="/profile" element={<ProfilePage />} />
              <Route
                path="/settings"
                element={
                  <PermissionGuard required={["settings.view", "company_profile.view"]}>
                    <SettingsPage />
                  </PermissionGuard>
                }
              />
              <Route
                path="/whatsapp"
                element={
                  <PermissionGuard required="whatsapp.view">
                    <WhatsAppInboxPage />
                  </PermissionGuard>
                }
              />
              <Route
                path="/whatsapp/:conversationId"
                element={
                  <PermissionGuard required="whatsapp.view">
                    <WhatsAppInboxPage />
                  </PermissionGuard>
                }
              />
              <Route
                path="/ai-notebook"
                element={
                  <PermissionGuard required="ai_notebook.view">
                    <AiNotebookPage />
                  </PermissionGuard>
                }
              />
              <Route
                path="/approvals"
                element={
                  <PermissionGuard required={["approvals.view", "business_actions.view"]}>
                    <ApprovalsCenterPage />
                  </PermissionGuard>
                }
              />
              <Route
                path="/settings/integrations/whatsapp"
                element={
                  <PermissionGuard required="whatsapp.view">
                    <WhatsAppSettingsPage />
                  </PermissionGuard>
                }
              />
              <Route
                path="/users"
                element={
                  <PermissionGuard required="users.view">
                    <UsersPage />
                  </PermissionGuard>
                }
              />
              <Route
                path="/roles"
                element={
                  <PermissionGuard required="roles.view">
                    <RolesPage />
                  </PermissionGuard>
                }
              />
              <Route
                path="/audit-logs"
                element={
                  <PermissionGuard required="audit_logs.view">
                    <AuditLogsPage />
                  </PermissionGuard>
                }
              />
            </Route>
          </Route>

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </ErrorBoundary>
  );
}
