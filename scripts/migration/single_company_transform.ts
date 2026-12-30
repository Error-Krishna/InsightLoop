import { and, eq, sql } from 'drizzle-orm';
import {
  DEFAULT_ROLE_DEFINITIONS,
  type PermissionKey,
} from '@insightloop/shared';
import {
  approvalRules,
  bills,
  companies,
  companyMemberships,
  companySequences,
  financialJournalEntries,
  inventoryItems,
  roles,
  systemSettings,
  userRoles,
  users,
  whatsappConnections,
  workers,
  type PgDbOrTx,
} from '../../apps/api/src/db/schema/index.js';
import { connectPostgres, closePostgres, withSystemBypassRls } from '../../apps/api/src/db/postgres.js';

export interface SingleCompanyMigrationOptions {
  targetCompanyName?: string;
  targetCompanyId?: string;
  timezone?: string;
  currency?: string;
  dryRun?: boolean;
}

export interface MigrationReport {
  primaryCompanyId: string;
  primaryCompanyName: string;
  legacyCompanyId: string;
  totalCompaniesFound: number;
  otherCompaniesDisposition: { id: string; legacyCompanyId: string; name: string; action: 'retained_non_primary' }[];
  rolesSeeded: string[];
  usersMapped: number;
  usersDeactivatedFromOtherCompanies: number;
  verification: {
    billsCount: number;
    inventoryCount: number;
    workersCount: number;
    journalEntriesCount: number;
    unbalancedJournals: number;
    sequencesCount: number;
    whatsappConnectionsCount: number;
  };
}

export const DEFAULT_APPROVAL_RULES = [
  {
    actionType: 'LARGE_INVOICE',
    label: 'Large Invoice Approval',
    description: 'Require approval before creating or converting invoices above the configured amount.',
    enabled: false,
    thresholdAmount: '100000.00',
    requiredPermission: 'invoices.approve',
    approverRoleSlugs: ['owner', 'admin'],
  },
  {
    actionType: 'PAYMENT_REVERSAL',
    label: 'Payment & Ledger Reversal',
    description: 'Require approval before reversing posted ledger journal groups or payments.',
    enabled: true,
    thresholdAmount: null,
    requiredPermission: 'financial_ledger.approve',
    approverRoleSlugs: ['owner', 'accountant'],
  },
  {
    actionType: 'PRICE_CHANGE',
    label: 'Significant Price Change',
    description: 'Require approval when product selling or cost price changes beyond threshold.',
    enabled: false,
    thresholdAmount: '50000.00',
    requiredPermission: 'inventory.approve',
    approverRoleSlugs: ['owner', 'admin'],
  },
  {
    actionType: 'FINANCIAL_ADJUSTMENT',
    label: 'Sensitive Financial Adjustment',
    description: 'Require approval for manual profit overrides or expense adjustments above threshold.',
    enabled: false,
    thresholdAmount: '25000.00',
    requiredPermission: 'approvals.approve',
    approverRoleSlugs: ['owner'],
  },
] as const;

export async function seedDefaultRolesAndRulesTx(
  tx: PgDbOrTx,
  companyUuid: string
): Promise<Map<string, string>> {
  const roleIdBySlug = new Map<string, string>();

  for (const def of DEFAULT_ROLE_DEFINITIONS) {
    const existing = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.companyId, companyUuid), eq(roles.slug, def.slug)))
      .limit(1);

    if (existing[0]) {
      roleIdBySlug.set(def.slug, existing[0].id);
    } else {
      const [created] = await tx
        .insert(roles)
        .values({
          companyId: companyUuid,
          slug: def.slug,
          name: def.name,
          description: def.description,
          permissions: [...def.permissions] as PermissionKey[],
          isSystem: def.is_system,
          isActive: true,
        })
        .returning({ id: roles.id });
      roleIdBySlug.set(def.slug, created.id);
    }
  }

  for (const rule of DEFAULT_APPROVAL_RULES) {
    await tx
      .insert(approvalRules)
      .values({
        companyId: companyUuid,
        actionType: rule.actionType,
        label: rule.label,
        description: rule.description,
        enabled: rule.enabled,
        thresholdAmount: rule.thresholdAmount,
        requiredPermission: rule.requiredPermission,
        approverRoleSlugs: [...rule.approverRoleSlugs],
      })
      .onConflictDoNothing();
  }

  return roleIdBySlug;
}

export async function runSingleCompanyMigration(
  options: SingleCompanyMigrationOptions = {}
): Promise<MigrationReport> {
  const targetName = (options.targetCompanyName || 'Shiv Shambhu Jute').trim();
  const timezone = options.timezone || 'Asia/Kolkata';
  const currency = options.currency || 'INR';

  return withSystemBypassRls(async (tx) => {
    const allCompanies = await tx.select().from(companies);
    if (allCompanies.length === 0) {
      throw new Error('No companies found in database. Use first-run setup bootstrap for fresh installations.');
    }

    let primary = options.targetCompanyId
      ? allCompanies.find(
          (c) => c.id === options.targetCompanyId || c.legacyCompanyId === options.targetCompanyId
        )
      : undefined;

    if (!primary) {
      primary = allCompanies.find(
        (c) => c.name.trim().toLowerCase() === targetName.toLowerCase()
      );
    }
    if (!primary) {
      primary = allCompanies.find((c) => c.name.toLowerCase().includes('shiv shambhu'));
    }
    if (!primary && allCompanies.length === 1) {
      primary = allCompanies[0];
    }

    if (!primary) {
      throw new Error(
        `Multiple companies (${allCompanies.length}) found and none matched "${targetName}". Pass --company-id explicitly to avoid ambiguity.`
      );
    }

    const otherCompanies = allCompanies.filter((c) => c.id !== primary.id);

    if (!options.dryRun) {
      await tx.update(companies).set({ isPrimary: false });
      await tx
        .update(companies)
        .set({
          isPrimary: true,
          timezone,
          currency,
          updatedAt: new Date(),
        })
        .where(eq(companies.id, primary.id));
    }

    const roleIdBySlug = options.dryRun
      ? new Map<string, string>()
      : await seedDefaultRolesAndRulesTx(tx, primary.id);

    const allUsers = await tx.select().from(users);
    const memberships = await tx.select().from(companyMemberships);
    const membershipByUser = new Map<string, typeof memberships[number]>();
    for (const m of memberships) {
      if (m.companyId === primary.id) {
        membershipByUser.set(m.userId, m);
      }
    }

    let usersMapped = 0;
    let usersDeactivatedFromOtherCompanies = 0;
    let primaryOwnerId: string | null = null;

    for (const u of allUsers) {
      const belongsToPrimary =
        u.companyId === primary.id ||
        u.legacyCompanyId === primary.legacyCompanyId ||
        membershipByUser.has(u.id);

      if (belongsToPrimary) {
        const memRole = membershipByUser.get(u.id)?.role;
        const normalizedRole = String(memRole || u.role || 'owner').toLowerCase();
        const mappedSlug =
          normalizedRole === 'owner' ||
          normalizedRole === 'admin' ||
          normalizedRole === 'accountant' ||
          normalizedRole === 'worker'
            ? normalizedRole
            : 'worker';

        if (mappedSlug === 'owner' && !primaryOwnerId && u.isActive !== false) {
          primaryOwnerId = u.id;
        }

        if (!options.dryRun) {
          const roleId = roleIdBySlug.get(mappedSlug) ?? roleIdBySlug.get('worker');
          if (roleId) {
            await tx
              .insert(userRoles)
              .values({
                companyId: primary.id,
                userId: u.id,
                roleId,
              })
              .onConflictDoNothing();
          }
          if (u.companyId !== primary.id) {
            await tx
              .update(users)
              .set({
                companyId: primary.id,
                legacyCompanyId: primary.legacyCompanyId,
                updatedAt: new Date(),
              })
              .where(eq(users.id, u.id));
          }
        }
        usersMapped += 1;
      } else {
        if (!options.dryRun && u.isActive !== false) {
          await tx
            .update(users)
            .set({
              isActive: false,
              deactivatedAt: new Date(),
              tokenVersion: (u.tokenVersion ?? 1) + 1,
              updatedAt: new Date(),
            })
            .where(eq(users.id, u.id));
        }
        usersDeactivatedFromOtherCompanies += 1;
      }
    }

    if (!options.dryRun) {
      const existingSettings = await tx
        .select()
        .from(systemSettings)
        .where(eq(systemSettings.singletonKey, 'default'))
        .limit(1);
      if (existingSettings[0]) {
        await tx
          .update(systemSettings)
          .set({
            primaryCompanyId: primary.id,
            setupCompleted: Boolean(primaryOwnerId),
            setupCompletedAt: existingSettings[0].setupCompletedAt ?? (primaryOwnerId ? new Date() : null),
            setupCompletedBy: existingSettings[0].setupCompletedBy ?? primaryOwnerId,
            updatedAt: new Date(),
          })
          .where(eq(systemSettings.id, existingSettings[0].id));
      } else {
        await tx.insert(systemSettings).values({
          singletonKey: 'default',
          primaryCompanyId: primary.id,
          setupCompleted: Boolean(primaryOwnerId),
          setupCompletedAt: primaryOwnerId ? new Date() : null,
          setupCompletedBy: primaryOwnerId,
        });
      }
    }

    const [billCountRow] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(bills)
      .where(eq(bills.companyId, primary.id));
    const [invCountRow] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(inventoryItems)
      .where(eq(inventoryItems.companyId, primary.id));
    const [workerCountRow] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(workers)
      .where(eq(workers.companyId, primary.id));
    const [journalCountRow] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(financialJournalEntries)
      .where(eq(financialJournalEntries.companyId, primary.id));
    const [unbalancedRow] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(financialJournalEntries)
      .where(
        and(
          eq(financialJournalEntries.companyId, primary.id),
          sql`total_debit <> total_credit`
        )
      );
    const [seqCountRow] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(companySequences)
      .where(eq(companySequences.companyId, primary.id));
    const [waCountRow] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(whatsappConnections)
      .where(eq(whatsappConnections.companyId, primary.id));

    return {
      primaryCompanyId: primary.id,
      primaryCompanyName: primary.name,
      legacyCompanyId: primary.legacyCompanyId,
      totalCompaniesFound: allCompanies.length,
      otherCompaniesDisposition: otherCompanies.map((c) => ({
        id: c.id,
        legacyCompanyId: c.legacyCompanyId,
        name: c.name,
        action: 'retained_non_primary' as const,
      })),
      rolesSeeded: DEFAULT_ROLE_DEFINITIONS.map((r) => r.slug),
      usersMapped,
      usersDeactivatedFromOtherCompanies,
      verification: {
        billsCount: billCountRow?.count ?? 0,
        inventoryCount: invCountRow?.count ?? 0,
        workersCount: workerCountRow?.count ?? 0,
        journalEntriesCount: journalCountRow?.count ?? 0,
        unbalancedJournals: unbalancedRow?.count ?? 0,
        sequencesCount: seqCountRow?.count ?? 0,
        whatsappConnectionsCount: waCountRow?.count ?? 0,
      },
    };
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const idIdx = args.indexOf('--company-id');
  const nameIdx = args.indexOf('--company-name');
  const targetCompanyId = idIdx >= 0 ? args[idIdx + 1] : undefined;
  const targetCompanyName = nameIdx >= 0 ? args[nameIdx + 1] : 'Shiv Shambhu Jute';

  connectPostgres()
    .then(() => runSingleCompanyMigration({ dryRun, targetCompanyId, targetCompanyName }))
    .then((report) => {
      console.log(JSON.stringify({ dryRun, report }, null, 2));
    })
    .catch((err) => {
      console.error('Migration failed:', err);
      process.exitCode = 1;
    })
    .finally(() => closePostgres());
}
