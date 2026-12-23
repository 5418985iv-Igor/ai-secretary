-- 002_email_auth_sessions.sql
-- Non-destructive, idempotent migration replacing Google OAuth with email + password + numeric email verification codes
-- and extending user_sessions with device/IP metadata for session management.
-- Preserves all existing users, allowed_emails whitelist, and personal data.

-- 1. Extend users table for password authentication and email verification
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMP;

-- 2. Extend user_sessions table with device metadata for session management
ALTER TABLE user_sessions ADD COLUMN IF NOT EXISTS user_agent TEXT;
ALTER TABLE user_sessions ADD COLUMN IF NOT EXISTS ip_address TEXT;
ALTER TABLE user_sessions ADD COLUMN IF NOT EXISTS device_label TEXT;

-- 3. Create email_verification_codes table (stores ONLY SHA-256 hashes of numeric OTP codes)
CREATE TABLE IF NOT EXISTS email_verification_codes (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL,
  purpose TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  payload_json JSONB,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMP NOT NULL,
  consumed_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT email_verification_codes_purpose_check CHECK (purpose IN ('register', 'login', 'reset_password'))
);

CREATE INDEX IF NOT EXISTS email_verification_codes_email_purpose_idx
  ON email_verification_codes (lower(btrim(email)), purpose);
CREATE INDEX IF NOT EXISTS email_verification_codes_expires_at_idx
  ON email_verification_codes (expires_at);
