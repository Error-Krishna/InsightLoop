export interface TenantScope {
  readonly companyId?: string;
  readonly company_id?: string;
}

/**
 * Normalizes TenantScope to a guaranteed non-null company identifier string.
 */
export function getScopeCompanyId(scope: TenantScope): string {
  return scope.companyId ?? scope.company_id ?? '';
}
