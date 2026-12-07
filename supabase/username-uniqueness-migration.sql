-- ============================================================
-- Log!t Global Case-Insensitive Username Uniqueness Migration
-- Run in Supabase SQL Editor (https://supabase.com/dashboard)
-- Safe & Idempotent:
--   1. Validates table/columns & runs pre-flight duplicate/length checks FIRST
--   2. Never modifies or deletes data if conflicts exist
--   3. Creates replacement unique index BEFORE dropping legacy index
--   4. Revokes & removes public email lookup RPC to prevent enumeration
-- ============================================================

-- 0. Verify target table & columns exist cleanly
DO $$
BEGIN
  IF to_regclass('public.users') IS NULL THEN
    RAISE EXCEPTION 'Migration aborted: public.users table does not exist. Run supabase/schema.sql for fresh installations.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'username'
  ) THEN
    RAISE EXCEPTION 'Migration aborted: public.users.username column is missing.';
  END IF;
END $$;

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;

-- 1. Pre-flight duplicate check (case-insensitive + trimmed): abort cleanly without modifying data
DO $$
DECLARE
  dup_report text;
  invalid_len_report text;
BEGIN
  SELECT string_agg(
    format('"%s" (%s accounts: %s)', norm, cnt, account_ids),
    '; '
  )
  INTO dup_report
  FROM (
    SELECT
      lower(trim(username)) AS norm,
      count(*) AS cnt,
      string_agg(id::text, ', ' ORDER BY created_at NULLS LAST, id) AS account_ids
    FROM public.users
    WHERE username IS NOT NULL AND trim(username) <> ''
    GROUP BY lower(trim(username))
    HAVING count(*) > 1
  ) dups;

  IF dup_report IS NOT NULL THEN
    RAISE EXCEPTION 'Migration aborted: existing case-insensitive duplicate usernames detected: %. Resolve duplicate usernames manually (rename conflicting accounts without deleting user data) before re-running.', dup_report;
  END IF;

  -- Check length bounds before applying CHECK constraint
  SELECT string_agg(format('id=%s (len=%s)', id::text, length(trim(username))), ', ')
  INTO invalid_len_report
  FROM public.users
  WHERE username IS NOT NULL
    AND trim(username) <> ''
    AND (length(trim(username)) < 2 OR length(trim(username)) > 60);

  IF invalid_len_report IS NOT NULL THEN
    RAISE EXCEPTION 'Migration aborted: existing usernames violate 2..60 character length bounds: %. Update those usernames manually before re-running.', invalid_len_report;
  END IF;
END $$;

-- 2. Normalize existing non-conflicting usernames to trimmed lowercase
UPDATE public.users
SET username = lower(trim(username))
WHERE username IS NOT NULL
  AND username <> lower(trim(username));

-- 3. Create replacement case-insensitive unique index BEFORE dropping legacy index/constraint
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_ci_unique
  ON public.users (lower(trim(username)))
  WHERE username IS NOT NULL AND trim(username) <> '';

DROP INDEX IF EXISTS idx_users_username;
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_username_key;

-- 4. Enforce username length bounds at database level (idempotent)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_username_length') THEN
    ALTER TABLE public.users
      ADD CONSTRAINT chk_users_username_length
      CHECK (
        username IS NULL
        OR trim(username) = ''
        OR (length(trim(username)) >= 2 AND length(trim(username)) <= 60)
      );
  END IF;
END $$;

-- 5. Security Fix: Revoke and drop public username->email RPC to prevent email harvesting
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'get_email_for_username'
  ) THEN
    REVOKE ALL ON FUNCTION public.get_email_for_username(text) FROM PUBLIC, anon, authenticated;
  END IF;
END $$;
DROP FUNCTION IF EXISTS public.get_email_for_username(text);

-- 6. Hardened boolean-only username availability RPC (never exposes emails or user IDs)
CREATE OR REPLACE FUNCTION public.check_username_available(check_username text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  clean_username text;
BEGIN
  IF check_username IS NULL THEN
    RETURN false;
  END IF;

  clean_username := lower(trim(check_username));
  IF length(clean_username) < 2 OR length(clean_username) > 60 OR position('@' IN clean_username) > 0 THEN
    RETURN false;
  END IF;

  RETURN NOT EXISTS (
    SELECT 1 FROM public.users
    WHERE lower(trim(username)) = clean_username
  );
END;
$$;

REVOKE ALL ON FUNCTION public.check_username_available(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_username_available(text) TO anon, authenticated, service_role;
