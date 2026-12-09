-- ============================================================
-- Log!t Row Level Security & Access Control Setup
-- Run in Supabase SQL Editor (https://supabase.com/dashboard)
-- Idempotent: Safe to execute on new or existing installations.
-- ============================================================

-- 1. Enable Row Level Security on all application tables
ALTER TABLE IF EXISTS public.movies ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.pending_movies ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.user_backups ENABLE ROW LEVEL SECURITY;

-- 2. Movies Policies
DO $$
BEGIN
  IF to_regclass('public.movies') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Users can view own movies" ON public.movies;
    CREATE POLICY "Users can view own movies" ON public.movies FOR SELECT USING (auth.uid() = user_id);

    DROP POLICY IF EXISTS "Users can insert own movies" ON public.movies;
    CREATE POLICY "Users can insert own movies" ON public.movies FOR INSERT WITH CHECK (auth.uid() = user_id);

    DROP POLICY IF EXISTS "Users can update own movies" ON public.movies;
    CREATE POLICY "Users can update own movies" ON public.movies FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

    DROP POLICY IF EXISTS "Users can delete own movies" ON public.movies;
    CREATE POLICY "Users can delete own movies" ON public.movies FOR DELETE USING (auth.uid() = user_id);
  END IF;
END $$;

-- 3. Settings Policies
DO $$
BEGIN
  IF to_regclass('public.settings') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Users can view own settings" ON public.settings;
    CREATE POLICY "Users can view own settings" ON public.settings FOR SELECT USING (auth.uid() = user_id);

    DROP POLICY IF EXISTS "Users can insert own settings" ON public.settings;
    CREATE POLICY "Users can insert own settings" ON public.settings FOR INSERT WITH CHECK (auth.uid() = user_id);

    DROP POLICY IF EXISTS "Users can update own settings" ON public.settings;
    CREATE POLICY "Users can update own settings" ON public.settings FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

    DROP POLICY IF EXISTS "Users can delete own settings" ON public.settings;
    CREATE POLICY "Users can delete own settings" ON public.settings FOR DELETE USING (auth.uid() = user_id);
  END IF;
END $$;

-- 4. Users Profile Policies (Hardened: NEVER expose other users' emails or profile rows)
DO $$
BEGIN
  IF to_regclass('public.users') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Users can view profiles" ON public.users;
    DROP POLICY IF EXISTS "Users can view own profile" ON public.users;
    CREATE POLICY "Users can view own profile" ON public.users FOR SELECT USING (auth.uid() = id);

    DROP POLICY IF EXISTS "Users can insert own profile" ON public.users;
    CREATE POLICY "Users can insert own profile" ON public.users FOR INSERT WITH CHECK (auth.uid() = id);

    DROP POLICY IF EXISTS "Users can update own profile" ON public.users;
    CREATE POLICY "Users can update own profile" ON public.users FOR UPDATE USING (auth.uid() = id) WITH CHECK (auth.uid() = id);

    DROP POLICY IF EXISTS "Users can delete own profile" ON public.users;
    CREATE POLICY "Users can delete own profile" ON public.users FOR DELETE USING (auth.uid() = id);
  END IF;
END $$;

-- 5. Pending Movies Policies
DO $$
BEGIN
  IF to_regclass('public.pending_movies') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Users can view own pending movies" ON public.pending_movies;
    CREATE POLICY "Users can view own pending movies" ON public.pending_movies FOR SELECT USING (auth.uid() = user_id);

    DROP POLICY IF EXISTS "Users can insert own pending movies" ON public.pending_movies;
    CREATE POLICY "Users can insert own pending movies" ON public.pending_movies FOR INSERT WITH CHECK (auth.uid() = user_id);

    DROP POLICY IF EXISTS "Users can update own pending movies" ON public.pending_movies;
    CREATE POLICY "Users can update own pending movies" ON public.pending_movies FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

    DROP POLICY IF EXISTS "Users can delete own pending movies" ON public.pending_movies;
    CREATE POLICY "Users can delete own pending movies" ON public.pending_movies FOR DELETE USING (auth.uid() = user_id);
  END IF;
END $$;

-- 6. User Backups Policies (Strict owner isolation)
DO $$
BEGIN
  IF to_regclass('public.user_backups') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Users can view own backup" ON public.user_backups;
    CREATE POLICY "Users can view own backup" ON public.user_backups FOR SELECT USING (auth.uid() = user_id);

    DROP POLICY IF EXISTS "Users can insert own backup" ON public.user_backups;
    CREATE POLICY "Users can insert own backup" ON public.user_backups FOR INSERT WITH CHECK (auth.uid() = user_id);

    DROP POLICY IF EXISTS "Users can update own backup" ON public.user_backups;
    CREATE POLICY "Users can update own backup" ON public.user_backups FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

    DROP POLICY IF EXISTS "Users can delete own backup" ON public.user_backups;
    CREATE POLICY "Users can delete own backup" ON public.user_backups FOR DELETE USING (auth.uid() = user_id);
  END IF;
END $$;

-- ============================================================
-- 7. Hardened RPC Permissions
-- Remove public/anonymous email lookup RPC completely to stop
-- email harvesting & username enumeration; keep boolean-only
-- username availability check cleanly scoped.
-- ============================================================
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

-- 8. Email Policy, Anti-Fake-Account & Account Reuse Controls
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
  IF position('+' IN local_part) > 0 THEN
    RETURN false;
  END IF;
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
  RETURN domain_part = ANY (ARRAY[
    'gmail.com', 'googlemail.com',
    'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
    'yahoo.com', 'yahoo.co.in', 'yahoo.co.uk', 'ymail.com',
    'icloud.com', 'me.com', 'mac.com',
    'proton.me', 'protonmail.com', 'pm.me'
  ]);
END;
$$;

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
