-- 001_auth_rbac.sql
-- Non-destructive, idempotent migration for Google OAuth 2.0, RBAC, whitelist, sessions, and audit logs.
-- Preserves all existing users and personal data (categories, projects, notes, tasks, decisions, daily_reviews).

-- 1. Ensure users table exists (for clean installs before drizzle-kit push)
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  uid TEXT UNIQUE,
  google_sub TEXT UNIQUE,
  email TEXT NOT NULL,
  name TEXT,
  avatar_url TEXT,
  display_name TEXT,
  photo_url TEXT,
  role TEXT NOT NULL DEFAULT 'user',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  settings_json JSONB NOT NULL DEFAULT '{"autoGeolocation":true,"theme":"light","defaultCategory":"Работа"}'::jsonb,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  last_login_at TIMESTAMP
);

-- 2. Safely add new columns to existing users table if missing
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS name TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user';
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS comment TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMP;

-- Allow legacy uid column to be NULL for users created via Google OAuth directly
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'uid' AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE users ALTER COLUMN uid DROP NOT NULL;
  END IF;
END $$;

-- 3. Backfill normalized email, name, and avatar_url from existing legacy columns without losing data
UPDATE users
SET
  email = lower(btrim(email)),
  name = COALESCE(name, display_name),
  avatar_url = COALESCE(avatar_url, photo_url)
WHERE email <> lower(btrim(email))
   OR (name IS NULL AND display_name IS NOT NULL)
   OR (avatar_url IS NULL AND photo_url IS NOT NULL);

-- Ensure role defaults and CHECK constraint on users.role
UPDATE users SET role = 'user' WHERE role IS NULL OR role NOT IN ('admin', 'user');

CREATE UNIQUE INDEX IF NOT EXISTS users_google_sub_idx ON users (google_sub);

CREATE UNIQUE INDEX IF NOT EXISTS users_email_norm_idx ON users (lower(btrim(email)));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'users_role_check'
  ) THEN
    ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'user'));
  END IF;
END $$;

-- 4. Create allowed_emails table (Gmail whitelist)
CREATE TABLE IF NOT EXISTS allowed_emails (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL,
  assigned_role TEXT NOT NULL DEFAULT 'user',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  comment TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT allowed_emails_role_check CHECK (assigned_role IN ('admin', 'user'))
);

ALTER TABLE allowed_emails ADD COLUMN IF NOT EXISTS comment TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS allowed_emails_email_norm_idx ON allowed_emails (lower(btrim(email)));

-- 5. Create user_sessions table (persistent HttpOnly cookie sessions stored as SHA-256 hashes)
CREATE TABLE IF NOT EXISTS user_sessions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMP NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS user_sessions_user_id_idx ON user_sessions (user_id);
CREATE INDEX IF NOT EXISTS user_sessions_expires_at_idx ON user_sessions (expires_at);

-- 6. Create admin_audit_logs table (tracks administrative actions without storing secrets/tokens)
CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id SERIAL PRIMARY KEY,
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_email TEXT NOT NULL,
  action TEXT NOT NULL,
  target_user_id INTEGER,
  target_email TEXT,
  details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS admin_audit_logs_created_at_idx ON admin_audit_logs (created_at DESC);

-- 7. Create app_config table for idempotent one-time flags
CREATE TABLE IF NOT EXISTS app_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- 8. One-time backfill: preserve access for already existing users created before whitelist rollout.
-- Guarded by app_config so subsequent admin deletions from allowed_emails are never undone on restart.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_config WHERE key = 'legacy_users_backfilled_v1') THEN
    INSERT INTO allowed_emails (email, assigned_role, is_active, created_at, updated_at)
    SELECT lower(btrim(email)), role, is_active, NOW(), NOW()
    FROM users
    WHERE btrim(email) <> ''
    ON CONFLICT DO NOTHING;

    INSERT INTO app_config (key, value, updated_at)
    VALUES ('legacy_users_backfilled_v1', 'true', NOW())
    ON CONFLICT (key) DO NOTHING;
  END IF;
END $$;
