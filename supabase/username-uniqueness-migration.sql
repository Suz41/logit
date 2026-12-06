-- ============================================================
-- Log!t Global Case-Insensitive Username Uniqueness Migration
-- Run in Supabase SQL Editor (https://supabase.com/dashboard)
-- Safe & Idempotent: Pre-checks for duplicate conflicts before modifying constraints.
-- ============================================================

-- 1. Pre-flight duplicate check: abort safely without modifying or deleting data if conflicts exist
DO $$
DECLARE
  dup_report text;
BEGIN
  SELECT string_agg(norm || ' (' || cnt || ' accounts)', ', ')
  INTO dup_report
  FROM (
    SELECT lower(trim(username)) AS norm, count(*) AS cnt
    FROM public.users
    WHERE username IS NOT NULL AND trim(username) <> ''
    GROUP BY lower(trim(username))
    HAVING count(*) > 1
  ) dups;

  IF dup_report IS NOT NULL THEN
    RAISE EXCEPTION 'Migration aborted: existing case-insensitive duplicate usernames found (%). Resolve duplicates manually before re-running.', dup_report;
  END IF;
END $$;

-- 2. Normalize existing non-conflicting usernames to trimmed lowercase
UPDATE public.users
SET username = lower(trim(username))
WHERE username IS NOT NULL
  AND username <> lower(trim(username));

-- 3. Replace old case-sensitive index with case-insensitive normalized unique index
DROP INDEX IF EXISTS idx_users_username;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_ci_unique
  ON public.users (lower(trim(username)))
  WHERE username IS NOT NULL AND trim(username) <> '';

-- 4. Enforce username length bounds at database level
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_username_length') THEN
    ALTER TABLE public.users
      ADD CONSTRAINT chk_users_username_length
      CHECK (username IS NULL OR (length(trim(username)) >= 2 AND length(trim(username)) <= 60));
  END IF;
END $$;

-- 5. Update username lookup & availability RPCs to use normalized comparison
CREATE OR REPLACE FUNCTION get_email_for_username(lookup_username text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  clean_username text;
  found_email text;
BEGIN
  IF lookup_username IS NULL THEN
    RETURN NULL;
  END IF;

  clean_username := lower(trim(lookup_username));
  IF length(clean_username) = 0 OR length(clean_username) > 60 THEN
    RETURN NULL;
  END IF;

  SELECT email INTO found_email
  FROM public.users
  WHERE lower(trim(username)) = clean_username
    AND deleted_at IS NULL
  LIMIT 1;

  RETURN found_email;
END;
$$;

CREATE OR REPLACE FUNCTION check_username_available(check_username text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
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

GRANT EXECUTE ON FUNCTION get_email_for_username(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION check_username_available(text) TO anon, authenticated, service_role;
