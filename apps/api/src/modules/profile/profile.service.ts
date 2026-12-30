import { hasEffectivePermission } from '@insightloop/shared';
import type { EffectiveAuthContext } from '../../types/express.js';
import type { TenantScope } from '../../types/tenant.js';
import { ForbiddenError, UnauthorizedError } from '../../utils/errors.js';
import { AuditService } from '../audit/audit.service.js';
import { ProfileRepository } from './profile.repository.js';

export interface UpdateProfileInput {
  name?: string;
  phone?: string;
  location?: string;
  username?: string;
  company_name?: string;
  company_email?: string;
  company_phone?: string;
  address?: string;
  gst_number?: string;
  bank_name?: string;
  ifsc_code?: string;
  bank_account_number?: string;
  branch_name?: string;
  logo_url?: string;
  stamp_url?: string;
  signature_url?: string;
  timezone?: string;
  currency?: string;
  invoice_prefix?: string;
  financial_year_start_month?: number;
}

export interface UpdateSettingsInput {
  realtime_dashboard_refresh?: boolean;
  jwt_session_authentication?: boolean;
  ai_assistant_enabled?: boolean;
  inventory_workspace_mode?: boolean;
  whatsapp_inbox_enabled?: boolean;
  ai_order_intelligence_enabled?: boolean;
  ai_notebook_enabled?: boolean;
  comments?: boolean;
  weekly_summary?: boolean;
  updates?: boolean;
}

export class ProfileService {
  static async getProfile(userId: string, scope: TenantScope, authCtx?: EffectiveAuthContext) {
    const user = await ProfileRepository.getUserById(userId);
    if (!user) throw new UnauthorizedError('User not found.', 'user_not_found');

    const company = await ProfileRepository.getCompany(scope);
    const canViewFinancialCompanyDetails =
      !authCtx ||
      authCtx.isOwner ||
      hasEffectivePermission(
        authCtx.permissions,
        ['company_profile.view', 'bills.view', 'invoices.view', 'financial_ledger.view'],
        'any'
      );

    return {
      user: {
        name: user.name ?? '',
        email: user.email ?? '',
        phone: user.phone ?? null,
        location: user.location ?? null,
        username: user.username ?? user.email?.split('@')[0] ?? '',
        profile_pic: user.profile_pic ?? null,
      },
      company: company
        ? {
            company_id: company.company_id,
            name: company.name ?? '',
            address: company.address ?? null,
            email: company.email ?? null,
            phone: company.phone ?? null,
            gst_number: canViewFinancialCompanyDetails ? (company.gst_number ?? null) : null,
            logo_url: company.logo_url ?? null,
            stamp_url: canViewFinancialCompanyDetails ? (company.stamp_url ?? null) : null,
            signature_url: canViewFinancialCompanyDetails ? (company.signature_url ?? null) : null,
            bank_account_number: canViewFinancialCompanyDetails ? (company.bank_account_number ?? null) : null,
            ifsc_code: canViewFinancialCompanyDetails ? (company.ifsc_code ?? null) : null,
            bank_name: canViewFinancialCompanyDetails ? (company.bank_name ?? null) : null,
            branch_name: canViewFinancialCompanyDetails ? (company.branch_name ?? null) : null,
          }
        : null,
    };
  }

  static async updateProfile(
    userId: string,
    scope: TenantScope,
    data: UpdateProfileInput,
    actorRole = 'owner',
    authCtx?: EffectiveAuthContext
  ) {
    const userUpdate: Record<string, unknown> = {};
    if (data.name !== undefined) userUpdate.name = data.name;
    if (data.phone !== undefined) userUpdate.phone = data.phone;
    if (data.location !== undefined) userUpdate.location = data.location;
    if (data.username !== undefined) userUpdate.username = data.username;

    if (Object.keys(userUpdate).length > 0) {
      await ProfileRepository.updateUser(userId, userUpdate);
    }

    const companyUpdate: Record<string, unknown> = {};
    if (data.company_name !== undefined) companyUpdate.name = data.company_name;
    if (data.company_email !== undefined) companyUpdate.email = data.company_email;
    if (data.company_phone !== undefined) companyUpdate.phone = data.company_phone;
    if (data.address !== undefined) companyUpdate.address = data.address;
    if (data.gst_number !== undefined) companyUpdate.gst_number = data.gst_number;
    if (data.bank_name !== undefined) companyUpdate.bank_name = data.bank_name;
    if (data.ifsc_code !== undefined) companyUpdate.ifsc_code = data.ifsc_code;
    if (data.bank_account_number !== undefined) companyUpdate.bank_account_number = data.bank_account_number;
    if (data.branch_name !== undefined) companyUpdate.branch_name = data.branch_name;
    if (data.logo_url !== undefined) companyUpdate.logo_url = data.logo_url;
    if (data.stamp_url !== undefined) companyUpdate.stamp_url = data.stamp_url;
    if (data.signature_url !== undefined) companyUpdate.signature_url = data.signature_url;

    if (Object.keys(companyUpdate).length > 0) {
      const canEditCompany =
        actorRole === 'owner' ||
        actorRole === 'admin' ||
        authCtx?.isOwner ||
        authCtx?.permissions.has('company_profile.edit');
      if (!canEditCompany) {
        throw new ForbiddenError('You do not have permission to modify company profile settings.');
      }
      const prevCompany = await ProfileRepository.getCompany(scope);
      await ProfileRepository.updateCompany(scope, companyUpdate);
      await AuditService.record({
        scope,
        actorUserId: authCtx?.userId ?? userId,
        actorEmail: authCtx?.email ?? prevCompany?.email ?? 'system',
        actorName: authCtx?.name ?? null,
        action: 'UPDATE',
        module: 'company_profile',
        entityType: 'company',
        entityId: scope.companyId ?? null,
        previousValues: prevCompany,
        newValues: companyUpdate,
      });
    }

    return this.getProfile(userId, scope, authCtx);
  }

  static async getSettings(userId: string, scope: TenantScope) {
    const user = await ProfileRepository.getUserById(userId);
    const company = await ProfileRepository.getCompany(scope);

    return {
      workspace_settings: company?.workspace_settings ?? {
        ai_assistant_enabled: true,
        ai_order_intelligence_enabled: true,
        ai_notebook_enabled: true,
      },
      notifications: user?.notifications ?? {
        comments: true,
        weekly_summary: false,
        updates: true,
      },
    };
  }

  static async updateSettings(
    userId: string,
    scope: TenantScope,
    data: UpdateSettingsInput,
    authCtx?: EffectiveAuthContext
  ) {
    const currentSettings = await this.getSettings(userId, scope);

    const newWorkspaceSettings = {
      ...currentSettings.workspace_settings,
      ...(data.realtime_dashboard_refresh !== undefined && { realtime_dashboard_refresh: Boolean(data.realtime_dashboard_refresh) }),
      ...(data.jwt_session_authentication !== undefined && { jwt_session_authentication: Boolean(data.jwt_session_authentication) }),
      ...(data.ai_assistant_enabled !== undefined && { ai_assistant_enabled: Boolean(data.ai_assistant_enabled) }),
      ...(data.inventory_workspace_mode !== undefined && { inventory_workspace_mode: Boolean(data.inventory_workspace_mode) }),
      ...(data.whatsapp_inbox_enabled !== undefined && { whatsapp_inbox_enabled: Boolean(data.whatsapp_inbox_enabled) }),
      ...(data.ai_order_intelligence_enabled !== undefined && { ai_order_intelligence_enabled: Boolean(data.ai_order_intelligence_enabled) }),
      ...(data.ai_notebook_enabled !== undefined && { ai_notebook_enabled: Boolean(data.ai_notebook_enabled) }),
    };

    const newNotifications = {
      ...currentSettings.notifications,
      ...(data.comments !== undefined && { comments: Boolean(data.comments) }),
      ...(data.weekly_summary !== undefined && { weekly_summary: Boolean(data.weekly_summary) }),
      ...(data.updates !== undefined && { updates: Boolean(data.updates) }),
    };

    await ProfileRepository.updateCompany(scope, {
      workspace_settings: newWorkspaceSettings,
    });

    await ProfileRepository.updateUser(userId, {
      notifications: newNotifications,
    });

    await AuditService.record({
      scope,
      actorUserId: authCtx?.userId ?? userId,
      actorEmail: authCtx?.email ?? 'system',
      actorName: authCtx?.name ?? null,
      action: 'UPDATE',
      module: 'settings',
      entityType: 'workspace_settings',
      entityId: scope.companyId ?? null,
      previousValues: currentSettings.workspace_settings,
      newValues: newWorkspaceSettings,
    });

    return {
      workspace_settings: newWorkspaceSettings,
      notifications: newNotifications,
    };
  }
}
