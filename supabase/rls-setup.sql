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
