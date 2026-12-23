import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { db, pool } from './index.ts';
import { adminAuditLogs, allowedEmails, users } from './schema.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function normalizeEmail(raw: string | undefined | null): string {
  return (raw ?? '').trim().toLowerCase();
}

export function getInitialAdminEmail(): string {
  return normalizeEmail(process.env['INITIAL_ADMIN_EMAIL']);
}

export function isInitialAdminEmail(email: string | undefined | null): boolean {
  const configured = getInitialAdminEmail();
  return Boolean(configured && normalizeEmail(email) === configured);
}

/**
 * Checks whether PostgreSQL is configured in environment variables.
 */
export function isDatabaseConfigured(): boolean {
  return Boolean(
    process.env['DATABASE_URL'] ||
      (process.env['SQL_HOST'] && process.env['SQL_DB_NAME'] && process.env['SQL_USER']),
  );
}

/**
 * Resolves the SQL migration file path in both tsx dev mode and bundled production server.mjs.
 */
function findMigrationFile(filename: string): string | null {
  const candidates = [
    path.resolve(__dirname, 'migrations', filename),
    path.resolve(process.cwd(), 'src', 'db', 'migrations', filename),
    path.resolve(process.cwd(), 'migrations', filename),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

async function isSchemaAlreadyMigrated(): Promise<boolean> {
  const client = await pool.connect();
  try {
    const tablesRes = await client.query<{ cnt: string }>(`
      SELECT count(*)::text AS cnt
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name IN ('users', 'allowed_emails', 'user_sessions', 'admin_audit_logs', 'app_config')
    `);
    if (Number(tablesRes.rows[0]?.cnt ?? 0) < 5) return false;

    const colsRes = await client.query<{ cnt: string }>(`
      SELECT count(*)::text AS cnt
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'users'
        AND column_name IN ('google_sub', 'name', 'avatar_url', 'role', 'is_active', 'last_login_at')
    `);
    return Number(colsRes.rows[0]?.cnt ?? 0) === 6;
  } finally {
    client.release();
  }
}

async function isEmailAuthMigrated(): Promise<boolean> {
  const client = await pool.connect();
  try {
    const tblRes = await client.query<{ cnt: string }>(`
      SELECT count(*)::text AS cnt
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name = 'email_verification_codes'
    `);
    if (Number(tblRes.rows[0]?.cnt ?? 0) < 1) return false;

    const userColsRes = await client.query<{ cnt: string }>(`
      SELECT count(*)::text AS cnt
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'users'
        AND column_name IN ('password_hash', 'email_verified_at')
    `);
    if (Number(userColsRes.rows[0]?.cnt ?? 0) < 2) return false;

    const sessColsRes = await client.query<{ cnt: string }>(`
      SELECT count(*)::text AS cnt
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'user_sessions'
        AND column_name IN ('user_agent', 'ip_address', 'device_label')
    `);
    return Number(sessColsRes.rows[0]?.cnt ?? 0) === 3;
  } finally {
    client.release();
  }
}

async function applySqlMigration(filename: string): Promise<void> {
  const migrationPath = findMigrationFile(filename);
  if (!migrationPath) {
    throw new Error(`Migration file ${filename} not found.`);
  }

  const migrationSql = fs.readFileSync(migrationPath, 'utf8');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(migrationSql);
    await client.query('COMMIT');
    console.log(`[DB] Migration ${filename} applied successfully.`);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(`[DB] Failed to apply migration ${filename}:`, err);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Applies idempotent SQL migrations safely before handling requests.
 */
export async function runDatabaseMigrations(): Promise<void> {
  if (!isDatabaseConfigured()) {
    console.warn('[DB] PostgreSQL environment variables are not set; skipping automatic migration.');
    return;
  }

  // Skip DDL when schema is already applied (e.g. Cloud SQL where runtime user has DML-only rights)
  if (await isSchemaAlreadyMigrated()) {
    console.log('[DB] Auth/RBAC schema already present.');
  } else {
    await applySqlMigration('001_auth_rbac.sql');
  }

  if (await isEmailAuthMigrated()) {
    console.log('[DB] Email auth & sessions schema already present.');
  } else {
    await applySqlMigration('002_email_auth_sessions.sql');
  }
}

/**
 * Ensures INITIAL_ADMIN_EMAIL is handled safely on every startup:
 * - Never demotes previously assigned admins if INITIAL_ADMIN_EMAIL changed.
 * - If unset, logs a clear configuration error and does NOT promote anyone automatically.
 * - If user already exists with that normalized email, upgrades role to 'admin' and records audit entry.
 * - If user does not exist yet, stores/updates normalized email in allowed_emails with assigned_role='admin'.
 */
export async function syncInitialAdminFromEnv(): Promise<void> {
  if (!isDatabaseConfigured()) return;

  const initialEmail = getInitialAdminEmail();
  if (!initialEmail) {
    console.error(
      '[Auth Config Error] INITIAL_ADMIN_EMAIL is not configured. No administrator will be assigned automatically. Set INITIAL_ADMIN_EMAIL=owner@example.com in server environment variables.',
    );
    return;
  }

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(initialEmail)) {
    console.error(
      '[Auth Config Error] INITIAL_ADMIN_EMAIL has an invalid email format. Ignoring automatic admin bootstrap.',
    );
    return;
  }

  await db.transaction(async (tx) => {
    const existingUsers = await tx
      .select()
      .from(users)
      .where(sql`lower(btrim(${users.email})) = ${initialEmail}`)
      .limit(1);

    const existingAllowed = await tx
      .select()
      .from(allowedEmails)
      .where(sql`lower(btrim(${allowedEmails.email})) = ${initialEmail}`)
      .limit(1);

    if (existingAllowed.length === 0) {
      await tx.insert(allowedEmails).values({
        email: initialEmail,
        assignedRole: 'admin',
        isActive: true,
        createdBy: existingUsers[0]?.id ?? null,
      });
      console.log(`[Auth] Initial admin email registered in whitelist: ${initialEmail}`);
    } else if (existingAllowed[0].assignedRole !== 'admin' || !existingAllowed[0].isActive) {
      await tx
        .update(allowedEmails)
        .set({ assignedRole: 'admin', isActive: true, updatedAt: new Date() })
        .where(sql`id = ${existingAllowed[0].id}`);
      console.log(`[Auth] Initial admin email reactivated/promoted in whitelist: ${initialEmail}`);
    }

    if (existingUsers.length > 0) {
      const user = existingUsers[0];
      if (user.role !== 'admin' || !user.isActive) {
        await tx
          .update(users)
          .set({ role: 'admin', isActive: true, updatedAt: new Date() })
          .where(sql`id = ${user.id}`);

        await tx.insert(adminAuditLogs).values({
          actorUserId: null,
          actorEmail: 'system:INITIAL_ADMIN_EMAIL',
          action: 'initial_admin_assigned',
          targetUserId: user.id,
          targetEmail: user.email,
          detailsJson: { previousRole: user.role, newRole: 'admin' },
        });
        console.log(`[Auth] Existing user promoted to admin via INITIAL_ADMIN_EMAIL: ${user.email}`);
      }
    }
  });
}
