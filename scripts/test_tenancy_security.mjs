/**
 * Single-Company Private Security & RBAC Isolation Sweep
 *
 * Verifies:
 * 1. Public SaaS registration (/auth/signup) is permanently blocked (403).
 * 2. Owner bootstrap initializes Shiv Shambhu Jute once and locks subsequent setup calls (403).
 * 3. Granular RBAC prevents privilege escalation and unauthorized access across Owner, Admin,
 *    Accountant, and Worker accounts, including pricing/financial redaction for Workers.
 * 4. Audit logs are append-only (405 on writes) and accessible only to authorized roles.
 * 5. Account deactivation immediately invalidates live Bearer tokens (401).
 */

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
const PG_TEST_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://insightloop_app:insightloop_dev_pw@127.0.0.1:5432/insightloop_test';

if (!PG_TEST_URL.endsWith('_test') && !PG_TEST_URL.includes('_test?')) {
  console.error('FATAL: Refusing to run security sweep on non-test PostgreSQL DB:', PG_TEST_URL);
  process.exit(1);
}

process.env.DATABASE_URL = PG_TEST_URL;
process.env.DB_BACKEND = 'postgres';
process.env.REDIS_URL = process.env.REDIS_URL || '';

let NODE_BASE_URL = process.env.API_BASE_URL || '';
let server = null;

async function request(endpoint, options = {}) {
  const url = `${NODE_BASE_URL}/api/v1${endpoint}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  let body;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, headers: res.headers, body };
}

async function cleanPgTestDb() {
  const postgresMod = await import('../apps/api/node_modules/postgres/src/index.js');
  const postgres = postgresMod.default;
  const adminCandidates = [
    process.env.TEST_PG_ADMIN_URL,
    `postgresql://${os.userInfo().username}@127.0.0.1:5432/insightloop_test`,
    'postgresql://postgres:postgres@127.0.0.1:5432/insightloop_test',
  ].filter(Boolean);

  for (const url of adminCandidates) {
    const adminSql = postgres(url, { max: 1 });
    try {
      await adminSql.unsafe('TRUNCATE TABLE audit_logs CASCADE');
      break;
    } catch {
      // try next admin candidate
    } finally {
      await adminSql.end({ timeout: 2 });
    }
  }

  const { withSystemBypassRls } = await import('../apps/api/dist/db/postgres.js');
  const { sql } = await import('../apps/api/node_modules/drizzle-orm/index.js');
  await withSystemBypassRls(async (tx) => {
    for (const table of [
      'approval_rules',
      'login_history',
      'password_reset_tokens',
      'user_sessions',
      'user_roles',
      'roles',
      'system_settings',
      'bill_shipments',
      'bill_costs',
      'bill_payments',
      'bill_line_items',
      'bills',
      'inventory_items',
      'warehouses',
      'workers',
      'company_sequences',
      'company_memberships',
      'users',
      'companies',
    ]) {
      await tx.execute(sql.raw(`DELETE FROM ${table}`));
    }
  });
}

async function run() {
  const distAppPath = path.resolve(ROOT, 'apps/api/dist/app.js');
  if (!fs.existsSync(distAppPath)) {
    console.log('Building shared & API bundles before security sweep...');
    execSync('pnpm --filter @insightloop/shared build && pnpm --filter @insightloop/api build', {
      cwd: ROOT,
      stdio: 'inherit',
    });
  }

  const { connectPostgres, closePostgres } = await import('../apps/api/dist/db/postgres.js');
  const { app } = await import('../apps/api/dist/app.js');

  await connectPostgres();
  await cleanPgTestDb();

  if (!NODE_BASE_URL) {
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const port = server.address().port;
    NODE_BASE_URL = `http://127.0.0.1:${port}`;
  }

  console.log('=======================================================');
  console.log('SHIV SHAMBHU JUTE SINGLE-COMPANY SECURITY & RBAC SWEEP');
  console.log(`Target: ${NODE_BASE_URL}/api/v1`);
  console.log('=======================================================');

  let passedChecks = 0;
  let totalChecks = 0;

  function check(title, condition, detail = '') {
    totalChecks++;
    if (condition) {
      console.log(`  [PASS] ${title}${detail ? ` (${detail})` : ''}`);
      passedChecks++;
    } else {
      console.error(`  [FAIL] ${title}${detail ? ` (${detail})` : ''}`);
      process.exitCode = 1;
    }
  }

  try {
    // 1. Verify public signup is disabled
    const blockedSignup = await request('/auth/signup/', {
      method: 'POST',
      body: JSON.stringify({
        name: 'External Attacker',
        email: 'attacker@example.com',
        password: 'Password123!',
        company_name: 'Attacker Org',
      }),
    });
    check('Public /auth/signup blocked', blockedSignup.status === 403, `status=${blockedSignup.status}`);

    // 2. First-run bootstrap & permanent setup lock
    const bootRes = await request('/auth/setup/bootstrap', {
      method: 'POST',
      body: JSON.stringify({
        owner_name: 'Shiv Shambhu Owner',
        owner_email: 'owner@shivshambhujute.com',
        owner_username: 'owner_ssj',
        password: 'OwnerPassword123!',
        company_name: 'Shiv Shambhu Jute',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        financial_year_start_month: 4,
      }),
    });
    check('Initial Owner bootstrap succeeds', bootRes.status === 201 && Boolean(bootRes.body?.tokens?.access));
    const ownerToken = bootRes.body.tokens.access;
    const ownerId = bootRes.body.user.id;

    const dupBoot = await request('/auth/setup/bootstrap', {
      method: 'POST',
      body: JSON.stringify({
        owner_name: 'Rogue Owner',
        owner_email: 'rogue@example.com',
        password: 'OwnerPassword123!',
        company_name: 'Rogue Org',
      }),
    });
    check('Second bootstrap permanently locked', dupBoot.status === 403, `status=${dupBoot.status}`);

    // 3. Seed ERP records & staff roles
    const rawRes = await request('/inventory/raw/', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ name: 'Raw Jute Bale', cost_price: 500, selling_price: 750, unit: 'kg', quantity: 100 }),
    });
    check('Owner creates inventory item', rawRes.status === 201);

    const billRes = await request('/bills/kacha/', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({
        buyer: { name: 'Kolkata Mills', phone: '9830000001' },
        products: [{ name: 'Hessian Cloth', quantity: 10, rate: 500, unit: 'pcs' }],
      }),
    });
    check('Owner creates bill', billRes.status === 201);
    const billId = billRes.body.id;

    const rolesRes = await request('/roles/', { headers: { Authorization: `Bearer ${ownerToken}` } });
    const roleMap = Object.fromEntries((rolesRes.body || []).map((r) => [r.slug, r.id]));

    async function createAndLogin(name, email, roleSlug) {
      const created = await request('/users/', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
          name,
          email,
          initial_password: 'StaffPassword123!',
          role_ids: [roleMap[roleSlug]],
          must_change_password: false,
        }),
      });
      check(`Owner provisions ${roleSlug}`, created.status === 201);
      const login = await request('/auth/login/', {
        method: 'POST',
        body: JSON.stringify({ identifier: email, password: 'StaffPassword123!' }),
      });
      return { id: created.body.user.id, token: login.body.tokens.access };
    }

    const adminUser = await createAndLogin('Factory Admin', 'admin@shivshambhujute.com', 'admin');
    const accUser = await createAndLogin('Accounts Officer', 'accounts@shivshambhujute.com', 'accountant');
    const workerUser = await createAndLogin('Loom Worker', 'worker@shivshambhujute.com', 'worker');

    // 4. Security & RBAC Probes
    const workerCreateInv = await request('/inventory/raw/', {
      method: 'POST',
      headers: { Authorization: `Bearer ${workerUser.token}` },
      body: JSON.stringify({ name: 'Unauthorized', unit: 'kg', quantity: 1 }),
    });
    check('Worker denied POST /inventory/raw', workerCreateInv.status === 403, `status=${workerCreateInv.status}`);

    const workerInvView = await request('/inventory/raw/', {
      headers: { Authorization: `Bearer ${workerUser.token}` },
    });
    check(
      'Worker inventory pricing redacted',
      workerInvView.status === 200 && workerInvView.body?.[0]?.pricing_restricted === true && workerInvView.body?.[0]?.cost_price === null
    );

    const workerDash = await request('/dashboard/overview/', {
      headers: { Authorization: `Bearer ${workerUser.token}` },
    });
    check(
      'Worker dashboard financials redacted',
      workerDash.status === 200 && workerDash.body?.financial_restricted === true && workerDash.body?.total_revenue === null
    );

    const workerAudit = await request('/audit-logs/', {
      headers: { Authorization: `Bearer ${workerUser.token}` },
    });
    check('Worker denied GET /audit-logs', workerAudit.status === 403, `status=${workerAudit.status}`);

    const workerProfit = await request(`/bills/${billId}/profit-preview/`, {
      headers: { Authorization: `Bearer ${workerUser.token}` },
    });
    check('Worker denied GET /bills/:id/profit-preview', workerProfit.status === 403, `status=${workerProfit.status}`);

    const adminCreateOwner = await request('/users/', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminUser.token}` },
      body: JSON.stringify({
        name: 'Rogue Owner',
        email: 'rogue2@shivshambhujute.com',
        initial_password: 'StaffPassword123!',
        role_ids: [roleMap.owner],
      }),
    });
    check('Admin blocked from granting Owner role', adminCreateOwner.status === 403, `status=${adminCreateOwner.status}`);

    const adminDeactOwner = await request(`/users/${ownerId}/deactivate/`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminUser.token}` },
    });
    check('Admin blocked from deactivating Owner', adminDeactOwner.status === 403, `status=${adminDeactOwner.status}`);

    const accCreateRole = await request('/roles/', {
      method: 'POST',
      headers: { Authorization: `Bearer ${accUser.token}` },
      body: JSON.stringify({ name: 'Escalated', permissions: ['users.create'] }),
    });
    check('Accountant blocked from creating roles', accCreateRole.status === 403, `status=${accCreateRole.status}`);

    const auditWrite = await request('/audit-logs/', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    check('Audit log delete rejected (405)', auditWrite.status === 405, `status=${auditWrite.status}`);

    const deactWorker = await request(`/users/${workerUser.id}/deactivate/`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    check('Owner deactivates worker', deactWorker.status === 200);

    const deactivatedAccess = await request('/inventory/raw/', {
      headers: { Authorization: `Bearer ${workerUser.token}` },
    });
    check('Deactivated worker JWT revoked immediately', deactivatedAccess.status === 401, `status=${deactivatedAccess.status}`);

    console.log('\n=======================================================');
    console.log(`SINGLE-COMPANY RBAC SECURITY RESULTS: ${passedChecks}/${totalChecks} PASSED`);
    console.log('=======================================================');
    if (passedChecks !== totalChecks) {
      process.exitCode = 1;
    }
  } finally {
    await cleanPgTestDb().catch(() => {});
    if (server) server.close();
    await closePostgres().catch(() => {});
    await import('../apps/api/dist/db/redis.js').then((m) => m.closeRedis()).catch(() => {});
  }
}

run().catch(async (err) => {
  console.error('FATAL EXCEPTION:', err);
  process.exit(1);
});
