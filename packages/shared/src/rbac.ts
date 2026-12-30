export const RBAC_MODULES = [
  'dashboard',
  'orders',
  'customers',
  'inventory',
  'warehouses',
  'production',
  'workers',
  'payroll',
  'bills',
  'invoices',
  'payments',
  'financial_ledger',
  'reports',
  'exports',
  'whatsapp',
  'ai_notebook',
  'business_actions',
  'approvals',
  'users',
  'roles',
  'company_profile',
  'settings',
  'audit_logs',
] as const;

export type RbacModule = (typeof RBAC_MODULES)[number];

export const RBAC_ACTIONS = [
  'view',
  'create',
  'edit',
  'delete',
  'approve',
  'export',
] as const;

export type RbacAction = (typeof RBAC_ACTIONS)[number];

export type PermissionKey = `${RbacModule}.${RbacAction}`;

export const PERMISSION_COMBINATION_MODES = ['union', 'intersection'] as const;
export type PermissionCombinationMode = (typeof PERMISSION_COMBINATION_MODES)[number];

export const DEFAULT_ROLE_SLUGS = ['owner', 'admin', 'accountant', 'worker'] as const;
export type DefaultRoleSlug = (typeof DEFAULT_ROLE_SLUGS)[number];

export interface PermissionDefinition {
  key: PermissionKey;
  module: RbacModule;
  action: RbacAction;
  label: string;
}

export const MODULE_LABELS: Record<RbacModule, string> = {
  dashboard: 'Dashboard',
  orders: 'Orders',
  customers: 'Customers',
  inventory: 'Inventory',
  warehouses: 'Warehouses',
  production: 'Production',
  workers: 'Workers',
  payroll: 'Payroll',
  bills: 'Bills (Kacha)',
  invoices: 'Invoices (Pakka GST)',
  payments: 'Payments',
  financial_ledger: 'Financial Ledger',
  reports: 'Reports',
  exports: 'Exports',
  whatsapp: 'WhatsApp',
  ai_notebook: 'AI Notebook',
  business_actions: 'Business Actions',
  approvals: 'Approvals',
  users: 'Users',
  roles: 'Roles',
  company_profile: 'Company Profile',
  settings: 'Settings',
  audit_logs: 'Audit Logs',
};

export const ACTION_LABELS: Record<RbacAction, string> = {
  view: 'View',
  create: 'Create',
  edit: 'Edit',
  delete: 'Delete / Archive',
  approve: 'Approve',
  export: 'Export',
};

export function makePermissionKey(mod: RbacModule, act: RbacAction): PermissionKey {
  return `${mod}.${act}`;
}

export const ALL_PERMISSION_KEYS: readonly PermissionKey[] = RBAC_MODULES.flatMap((mod) =>
  RBAC_ACTIONS.map((act) => makePermissionKey(mod, act))
);

export const ALL_PERMISSION_DEFINITIONS: readonly PermissionDefinition[] = RBAC_MODULES.flatMap((mod) =>
  RBAC_ACTIONS.map((act) => ({
    key: makePermissionKey(mod, act),
    module: mod,
    action: act,
    label: `${MODULE_LABELS[mod]} — ${ACTION_LABELS[act]}`,
  }))
);

function expandModulePermissions(
  entries: Partial<Record<RbacModule, readonly RbacAction[]>>
): PermissionKey[] {
  const keys: PermissionKey[] = [];
  for (const [mod, actions] of Object.entries(entries) as [RbacModule, readonly RbacAction[]][]) {
    for (const act of actions) {
      keys.push(makePermissionKey(mod, act));
    }
  }
  return keys;
}

export interface DefaultRoleDefinition {
  slug: DefaultRoleSlug;
  name: string;
  description: string;
  is_system: boolean;
  permissions: readonly PermissionKey[];
}

export const DEFAULT_ROLE_DEFINITIONS: readonly DefaultRoleDefinition[] = [
  {
    slug: 'owner',
    name: 'Owner',
    description:
      'Full system access across all operations, financials, user & role administration, approvals, security configuration, and audit logs.',
    is_system: true,
    permissions: [...ALL_PERMISSION_KEYS],
  },
  {
    slug: 'admin',
    name: 'Admin',
    description:
      'Broad operational access across orders, inventory, production, dispatch, WhatsApp, and staff management below Owner level.',
    is_system: true,
    permissions: expandModulePermissions({
      dashboard: ['view', 'export'],
      orders: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
      customers: ['view', 'create', 'edit', 'delete', 'export'],
      inventory: ['view', 'create', 'edit', 'delete', 'export'],
      warehouses: ['view', 'create', 'edit', 'delete'],
      production: ['view', 'create', 'edit', 'delete', 'approve'],
      workers: ['view', 'create', 'edit', 'delete'],
      payroll: ['view', 'create', 'edit'],
      bills: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
      invoices: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
      payments: ['view', 'create', 'edit', 'approve'],
      financial_ledger: ['view'],
      reports: ['view', 'export'],
      exports: ['view', 'export'],
      whatsapp: ['view', 'create', 'edit', 'delete', 'approve'],
      ai_notebook: ['view', 'create', 'edit'],
      business_actions: ['view', 'create', 'edit', 'approve'],
      approvals: ['view', 'approve'],
      users: ['view', 'create', 'edit'],
      roles: ['view'],
      company_profile: ['view', 'edit'],
      settings: ['view'],
    }),
  },
  {
    slug: 'accountant',
    name: 'Accountant',
    description:
      'Access to bills, GST invoices, customer and worker payments, financial ledgers, tax reports, exports, and audit log viewing.',
    is_system: true,
    permissions: expandModulePermissions({
      dashboard: ['view', 'export'],
      orders: ['view', 'export'],
      customers: ['view', 'create', 'edit', 'export'],
      inventory: ['view'],
      warehouses: ['view'],
      bills: ['view', 'create', 'edit', 'export'],
      invoices: ['view', 'create', 'edit', 'export'],
      payments: ['view', 'create', 'edit', 'export'],
      workers: ['view'],
      payroll: ['view', 'create', 'edit', 'export'],
      financial_ledger: ['view', 'create', 'export'],
      reports: ['view', 'export'],
      exports: ['view', 'export'],
      ai_notebook: ['view', 'create'],
      business_actions: ['view'],
      approvals: ['view'],
      company_profile: ['view'],
      audit_logs: ['view'],
    }),
  },
  {
    slug: 'worker',
    name: 'Worker',
    description:
      'Floor and production access: assigned production tasks, material assignments, production batch updates, and restricted inventory/dispatch visibility.',
    is_system: true,
    permissions: expandModulePermissions({
      dashboard: ['view'],
      orders: ['view', 'edit'],
      inventory: ['view'],
      warehouses: ['view'],
      production: ['view', 'create', 'edit'],
      workers: ['view'],
    }),
  },
];

export function isValidPermissionKey(value: string): value is PermissionKey {
  return (ALL_PERMISSION_KEYS as readonly string[]).includes(value);
}

/**
 * Combines permissions across multiple assigned roles.
 * Default strategy is UNION (additive across roles); intersection is supported
 * only when explicitly selected by the Owner in security settings.
 */
export function combineRolePermissions(
  rolePermissionLists: readonly (readonly string[])[],
  mode: PermissionCombinationMode = 'union'
): PermissionKey[] {
  if (rolePermissionLists.length === 0) return [];

  if (mode === 'intersection') {
    const first = new Set(rolePermissionLists[0].filter(isValidPermissionKey));
    for (let i = 1; i < rolePermissionLists.length; i += 1) {
      const next = new Set(rolePermissionLists[i]);
      for (const perm of first) {
        if (!next.has(perm)) {
          first.delete(perm);
        }
      }
    }
    return Array.from(first).sort();
  }

  const combined = new Set<PermissionKey>();
  for (const list of rolePermissionLists) {
    for (const perm of list) {
      if (isValidPermissionKey(perm)) {
        combined.add(perm);
      }
    }
  }
  return Array.from(combined).sort();
}

export function hasEffectivePermission(
  granted: ReadonlySet<string> | readonly string[],
  required: PermissionKey | readonly PermissionKey[],
  matchMode: 'any' | 'all' = 'all'
): boolean {
  const set = granted instanceof Set ? granted : new Set(granted);
  const reqList = Array.isArray(required) ? required : [required];
  if (reqList.length === 0) return true;
  if (matchMode === 'any') {
    return reqList.some((p) => set.has(p));
  }
  return reqList.every((p) => set.has(p));
}
