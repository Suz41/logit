-- ============================================================
-- Log!t Email Policy, Anti-Fake-Account & Account Reuse Migration
-- Run in Supabase SQL Editor (https://supabase.com/dashboard)
-- Idempotent: Safe to re-run on new or existing installations.
-- ============================================================

-- 1. Canonicalize email addresses (collapses Gmail/Googlemail dots & +tags)
CREATE OR REPLACE FUNCTION public.canonicalize_email(raw_email text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  clean text;
  at_pos integer;
  local_part text;
  domain_part text;
  plus_pos integer;
BEGIN
  IF raw_email IS NULL THEN
    RETURN NULL;
  END IF;

  clean := lower(trim(raw_email));
  at_pos := position('@' IN clean);
  IF at_pos <= 1 THEN
    RETURN clean;
  END IF;

  local_part := substring(clean FROM 1 FOR at_pos - 1);
  domain_part := substring(clean FROM at_pos + 1);

  IF domain_part IN ('gmail.com', 'googlemail.com') THEN
    plus_pos := position('+' IN local_part);
    IF plus_pos > 0 THEN
      local_part := substring(local_part FROM 1 FOR plus_pos - 1);
    END IF;
    local_part := replace(local_part, '.', '');
    domain_part := 'gmail.com';
  END IF;

  RETURN local_part || '@' || domain_part;
END;
$$;

-- 2. Restrict signups to trusted providers and block disposable / +alias emails
CREATE OR REPLACE FUNCTION public.is_allowed_signup_email(raw_email text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  clean text;
  at_pos integer;
  local_part text;
  domain_part text;
BEGIN
  IF raw_email IS NULL THEN
    RETURN false;
  END IF;

  clean := lower(trim(raw_email));
  IF clean !~ '^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$' THEN
    RETURN false;
  END IF;

  at_pos := position('@' IN clean);
  local_part := substring(clean FROM 1 FOR at_pos - 1);
  domain_part := substring(clean FROM at_pos + 1);

  IF length(local_part) < 1 OR length(local_part) > 64 THEN
    RETURN false;
  END IF;

  IF left(local_part, 1) = '.' OR right(local_part, 1) = '.' THEN
    RETURN false;
  END IF;

  IF position('..' IN local_part) > 0 OR position('..' IN domain_part) > 0 THEN
    RETURN false;
  END IF;

  -- Block +tag alias abuse
  IF position('+' IN local_part) > 0 THEN
    RETURN false;
  END IF;

  -- Explicit disposable / temp-mail domain & pattern block
  IF domain_part = ANY (ARRAY[
    'tempmail.com', 'temp-mail.org', 'temp-mail.io', 'tempmailo.com',
    'tempmailaddress.com', 'tempmails.net', 'tempail.com', 'tempinbox.com',
    'tempr.email', 'mailinator.com', 'guerrillamail.com', 'guerrillamail.info',
    'guerrillamail.net', 'guerrillamailblock.com', 'sharklasers.com', 'grr.la',
    'pokemail.net', 'yopmail.com', 'yopmail.fr', '10minutemail.com',
    '10minutemail.net', 'trashmail.com', 'trashmail.net', 'getnada.com',
    'nada.email', 'maildrop.cc', 'dispostable.com', 'mohmal.com',
    'fakeinbox.com', 'fakemail.net', 'throwawaymail.com', 'emailondeck.com',
    'burnermail.io', 'mailnesia.com', 'mintemail.com', 'spamgourmet.com',
    'mytemp.email', 'mailcatch.com', 'discard.email', 'dropmail.me',
    'moakt.com', 'emailfake.com', 'tmailor.com', 'tmpmail.org', 'tmpmail.net',
    'inboxbear.com', 'spambox.us', 'binkmail.com', 'anonbox.net',
    'harakirimail.com', 'mailnull.com', 'mytrashmail.com', 'meltmail.com',
    'incognitomail.org', 'wegwerfmail.de', 'jetable.org', 'filzmail.com',
    'getairmail.com', 'instantemailaddress.com', '1secmail.com', '1secmail.org',
    '1secmail.net', 'crazymailing.com', 'emailtemp.org', 'mail.tm', 'mail.gw'
  ]) THEN
    RETURN false;
  END IF;

  IF domain_part ~* '(tempmail|temp-mail|10minutemail|guerrillamail|mailinator|yopmail|throwaway|trashmail|fakeinbox|fakemail|disposable|burnermail|1secmail)' THEN
    RETURN false;
  END IF;

  -- Require a major trusted email provider
  RETURN domain_part = ANY (ARRAY[
    'gmail.com', 'googlemail.com',
    'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
    'yahoo.com', 'yahoo.co.in', 'yahoo.co.uk', 'ymail.com',
    'icloud.com', 'me.com', 'mac.com',
    'proton.me', 'protonmail.com', 'pm.me'
  ]);
END;
$$;

-- 3. Boolean-only email availability RPC (never leaks user IDs or email rows)
CREATE OR REPLACE FUNCTION public.check_email_available(check_email text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  canon text;
BEGIN
  IF NOT public.is_allowed_signup_email(check_email) THEN
    RETURN false;
  END IF;

  canon := public.canonicalize_email(check_email);

  RETURN NOT EXISTS (
    SELECT 1 FROM public.users
    WHERE deleted_at IS NULL
      AND email IS NOT NULL
      AND public.canonicalize_email(email) = canon
  )
  AND NOT EXISTS (
    SELECT 1 FROM auth.users
    WHERE deleted_at IS NULL
      AND email IS NOT NULL
      AND public.canonicalize_email(email) = canon
  );
END;
$$;

REVOKE ALL ON FUNCTION public.check_email_available(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_email_available(text) TO anon, authenticated, service_role;

-- 4. Unique canonical email index on active public.users rows
--    (deleted_at IS NULL allows re-registration once an account is deleted)
DO $$
DECLARE
  dup_report text;
BEGIN
  IF to_regclass('public.users') IS NOT NULL THEN
    SELECT string_agg(
      format('"%s" (%s accounts: %s)', canon, cnt, account_ids),
      '; '
    )
    INTO dup_report
    FROM (
      SELECT
        public.canonicalize_email(email) AS canon,
        count(*) AS cnt,
        string_agg(id::text, ', ' ORDER BY created_at NULLS LAST, id) AS account_ids
      FROM public.users
      WHERE deleted_at IS NULL AND email IS NOT NULL AND trim(email) <> ''
      GROUP BY public.canonicalize_email(email)
      HAVING count(*) > 1
    ) dups;

    IF dup_report IS NOT NULL THEN
      RAISE EXCEPTION 'Migration aborted: existing duplicate canonical emails found in public.users (%). Resolve conflicts before creating unique index.', dup_report;
    END IF;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_canonical_unique
      ON public.users (public.canonicalize_email(email))
      WHERE email IS NOT NULL AND trim(email) <> '' AND deleted_at IS NULL;
  END IF;
END $$;

-- 5. Server-side trigger on auth.users to block temp-mail signups & active-email duplicates
CREATE OR REPLACE FUNCTION public.enforce_auth_user_email_policy()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  canon text;
BEGIN
  IF NEW.email IS NULL OR NOT public.is_allowed_signup_email(NEW.email) THEN
    RAISE EXCEPTION 'Temporary or unsupported email addresses are not allowed'
      USING ERRCODE = 'check_violation';
  END IF;

  canon := public.canonicalize_email(NEW.email);

  IF EXISTS (
    SELECT 1 FROM auth.users
    WHERE id <> NEW.id
      AND deleted_at IS NULL
      AND email IS NOT NULL
      AND public.canonicalize_email(email) = canon
  ) OR (
    to_regclass('public.users') IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.users
      WHERE id <> NEW.id
        AND deleted_at IS NULL
        AND email IS NOT NULL
        AND public.canonicalize_email(email) = canon
    )
  ) THEN
    RAISE EXCEPTION 'An account with this email already exists'
      USING ERRCODE = 'unique_violation';
  END IF;

  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_enforce_auth_user_email_policy ON auth.users;
    CREATE TRIGGER trg_enforce_auth_user_email_policy
      BEFORE INSERT ON auth.users
      FOR EACH ROW
      EXECUTE FUNCTION public.enforce_auth_user_email_policy();
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'Skipped auth.users trigger (insufficient privilege in current role)';
END $$;

-- 6. Self-service account purge RPC (deletes public data AND auth.users row so email can be reused)
CREATE OR REPLACE FUNCTION public.delete_own_account()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF to_regclass('public.movies') IS NOT NULL THEN
    DELETE FROM public.movies WHERE user_id = v_uid;
  END IF;
  IF to_regclass('public.pending_movies') IS NOT NULL THEN
    DELETE FROM public.pending_movies WHERE user_id = v_uid;
  END IF;
  IF to_regclass('public.user_backups') IS NOT NULL THEN
    DELETE FROM public.user_backups WHERE user_id = v_uid;
  END IF;
  IF to_regclass('public.settings') IS NOT NULL THEN
    DELETE FROM public.settings WHERE user_id = v_uid;
  END IF;
  IF to_regclass('public.users') IS NOT NULL THEN
    DELETE FROM public.users WHERE id = v_uid;
  END IF;

  DELETE FROM auth.users WHERE id = v_uid;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_own_account() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_own_account() TO authenticated;
