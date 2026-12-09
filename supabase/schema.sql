-- ============================================================
-- Log!t Complete Database Schema & Authoritative Setup
-- Target Database: PostgreSQL / Supabase
-- Idempotent: Safe for fresh installations (and pre-checks duplicates if run on an existing users table).
-- ============================================================

-- Enable pgcrypto for UUID generation if needed
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ------------------------------------------------------------
-- 1. Table: users
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.users (
  id UUID PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  email TEXT,
  username TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  deleted_at TIMESTAMPTZ DEFAULT NULL
);

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;

-- Safe pre-flight duplicate & length check if table already has data
DO $$
DECLARE
  dup_report text;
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
    RAISE EXCEPTION 'Schema setup aborted: existing case-insensitive duplicate usernames found (%). Resolve conflicts manually before creating unique index.', dup_report;
  END IF;
END $$;

UPDATE public.users
SET username = lower(trim(username))
WHERE username IS NOT NULL
  AND username <> lower(trim(username));

-- Create CI unique index BEFORE dropping any legacy case-sensitive index
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_ci_unique
  ON public.users (lower(trim(username)))
  WHERE username IS NOT NULL AND trim(username) <> '';

DROP INDEX IF EXISTS idx_users_username;
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_username_key;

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

-- ------------------------------------------------------------
-- 2. Table: movies
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.movies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  t TEXT NOT NULL,                     -- Title
  yr TEXT,                             -- Release Year
  rt INTEGER,                          -- Runtime in minutes
  g TEXT,                              -- Genres
  dr TEXT,                             -- Director
  c TEXT,                              -- Cast
  lg TEXT,                             -- Original Language
  ct TEXT,                             -- Country
  r TEXT,                              -- User Rating (e.g. "4.5", or NULL if unrated)
  d TEXT,                              -- Watch Date ("YYYY-MM-DD")
  w TEXT,                              -- Watch Status ("1st Watch", "Rewatch")
  sp TEXT,                             -- Selected Poster Path
  sc TEXT,                             -- Poster Dominant Color
  pc TEXT,                             -- Poster Palette
  tmdb_id TEXT,                        -- TMDB ID
  imdb_id TEXT,                        -- IMDb ID
  overview TEXT,                       -- Plot Overview
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- Movies Indexes
CREATE INDEX IF NOT EXISTS idx_movies_user_id ON public.movies (user_id);
CREATE INDEX IF NOT EXISTS idx_movies_user_updated ON public.movies (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_movies_id_user ON public.movies (id, user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_movies_user_tmdb_unique
  ON public.movies (user_id, tmdb_id)
  WHERE tmdb_id IS NOT NULL AND tmdb_id != '' AND (w IS NULL OR w NOT LIKE 'Rewatch%');

-- Movies Constraints
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_rating_range') THEN
    ALTER TABLE public.movies
      ADD CONSTRAINT chk_rating_range
      CHECK (r IS NULL OR (CAST(r AS text) ~ '^[0-9]+(\.[0-9]+)?$' AND CAST(r AS numeric) >= 0.5 AND CAST(r AS numeric) <= 5.0));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_runtime_positive') THEN
    ALTER TABLE public.movies
      ADD CONSTRAINT chk_runtime_positive
      CHECK (rt IS NULL OR rt >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_year_range') THEN
    ALTER TABLE public.movies
      ADD CONSTRAINT chk_year_range
      CHECK (yr IS NULL OR (CAST(yr AS text) ~ '^[0-9]{4}$' AND CAST(yr AS integer) >= 1880 AND CAST(yr AS integer) <= 2100));
  END IF;
END $$;

-- ------------------------------------------------------------
-- 3. Table: settings
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.settings (
  user_id UUID PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  favorites JSONB DEFAULT '[]'::jsonb,
  avatar TEXT DEFAULT NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_settings_user_id ON public.settings (user_id);

-- ------------------------------------------------------------
-- 4. Table: pending_movies (Log!t Companion Queue)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pending_movies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  raw_input TEXT,
  movie_title TEXT NOT NULL,
  tmdb_id TEXT,
  rating TEXT,
  watch_date TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  CONSTRAINT chk_pending_status CHECK (status IN ('pending', 'matched', 'completed', 'removed'))
);

CREATE INDEX IF NOT EXISTS idx_pending_movies_user_status ON public.pending_movies (user_id, status);
CREATE INDEX IF NOT EXISTS idx_pending_movies_user_created ON public.pending_movies (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pending_movies_user_tmdb ON public.pending_movies (user_id, tmdb_id);

-- ------------------------------------------------------------
-- 5. Table: user_backups (Supabase Cloud Backup Snapshots)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_backups (
  user_id UUID PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  backup_version INTEGER NOT NULL DEFAULT 2,
  movies_count INTEGER NOT NULL DEFAULT 0,
  backup_data JSONB NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_backups_updated ON public.user_backups (updated_at DESC);

-- ------------------------------------------------------------
-- 6. Row Level Security (RLS)
-- ------------------------------------------------------------
ALTER TABLE public.movies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pending_movies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_backups ENABLE ROW LEVEL SECURITY;

-- Movies
DROP POLICY IF EXISTS "Users can view own movies" ON public.movies;
CREATE POLICY "Users can view own movies" ON public.movies FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can insert own movies" ON public.movies;
CREATE POLICY "Users can insert own movies" ON public.movies FOR INSERT WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can update own movies" ON public.movies;
CREATE POLICY "Users can update own movies" ON public.movies FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can delete own movies" ON public.movies;
CREATE POLICY "Users can delete own movies" ON public.movies FOR DELETE USING (auth.uid() = user_id);

-- Settings
DROP POLICY IF EXISTS "Users can view own settings" ON public.settings;
CREATE POLICY "Users can view own settings" ON public.settings FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can insert own settings" ON public.settings;
CREATE POLICY "Users can insert own settings" ON public.settings FOR INSERT WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can update own settings" ON public.settings;
CREATE POLICY "Users can update own settings" ON public.settings FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can delete own settings" ON public.settings;
CREATE POLICY "Users can delete own settings" ON public.settings FOR DELETE USING (auth.uid() = user_id);

-- Users (Hardened)
DROP POLICY IF EXISTS "Users can view profiles" ON public.users;
DROP POLICY IF EXISTS "Users can view own profile" ON public.users;
CREATE POLICY "Users can view own profile" ON public.users FOR SELECT USING (auth.uid() = id);
DROP POLICY IF EXISTS "Users can insert own profile" ON public.users;
CREATE POLICY "Users can insert own profile" ON public.users FOR INSERT WITH CHECK (auth.uid() = id);
DROP POLICY IF EXISTS "Users can update own profile" ON public.users;
CREATE POLICY "Users can update own profile" ON public.users FOR UPDATE USING (auth.uid() = id) WITH CHECK (auth.uid() = id);
DROP POLICY IF EXISTS "Users can delete own profile" ON public.users;
CREATE POLICY "Users can delete own profile" ON public.users FOR DELETE USING (auth.uid() = id);

-- Pending Movies
DROP POLICY IF EXISTS "Users can view own pending movies" ON public.pending_movies;
CREATE POLICY "Users can view own pending movies" ON public.pending_movies FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can insert own pending movies" ON public.pending_movies;
CREATE POLICY "Users can insert own pending movies" ON public.pending_movies FOR INSERT WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can update own pending movies" ON public.pending_movies;
CREATE POLICY "Users can update own pending movies" ON public.pending_movies FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can delete own pending movies" ON public.pending_movies;
CREATE POLICY "Users can delete own pending movies" ON public.pending_movies FOR DELETE USING (auth.uid() = user_id);

-- User Backups (Strict owner-only access)
DROP POLICY IF EXISTS "Users can view own backup" ON public.user_backups;
CREATE POLICY "Users can view own backup" ON public.user_backups FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can insert own backup" ON public.user_backups;
CREATE POLICY "Users can insert own backup" ON public.user_backups FOR INSERT WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can update own backup" ON public.user_backups;
CREATE POLICY "Users can update own backup" ON public.user_backups FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can delete own backup" ON public.user_backups;
CREATE POLICY "Users can delete own backup" ON public.user_backups FOR DELETE USING (auth.uid() = user_id);

-- ------------------------------------------------------------
-- 7. Helper RPC Functions (No email lookup RPC exposed publicly)
-- ------------------------------------------------------------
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
  IF check_username IS NULL THEN RETURN false; END IF;
  clean_username := lower(trim(check_username));
  IF length(clean_username) < 2 OR length(clean_username) > 60 OR position('@' IN clean_username) > 0 THEN RETURN false; END IF;

  RETURN NOT EXISTS (
    SELECT 1 FROM public.users WHERE lower(trim(username)) = clean_username
  );
END;
$$;

REVOKE ALL ON FUNCTION public.check_username_available(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_username_available(text) TO anon, authenticated, service_role;

-- ------------------------------------------------------------
-- 8. Email Policy, Anti-Fake-Account & Account Reuse Controls
-- ------------------------------------------------------------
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
  IF raw_email IS NULL THEN RETURN NULL; END IF;
  clean := lower(trim(raw_email));
  at_pos := position('@' IN clean);
  IF at_pos <= 1 THEN RETURN clean; END IF;
  local_part := substring(clean FROM 1 FOR at_pos - 1);
  domain_part := substring(clean FROM at_pos + 1);
  IF domain_part IN ('gmail.com', 'googlemail.com') THEN
    plus_pos := position('+' IN local_part);
    IF plus_pos > 0 THEN local_part := substring(local_part FROM 1 FOR plus_pos - 1); END IF;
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
  IF raw_email IS NULL THEN RETURN false; END IF;
  clean := lower(trim(raw_email));
  IF clean !~ '^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$' THEN RETURN false; END IF;
  at_pos := position('@' IN clean);
  local_part := substring(clean FROM 1 FOR at_pos - 1);
  domain_part := substring(clean FROM at_pos + 1);
  IF length(local_part) < 1 OR length(local_part) > 64 THEN RETURN false; END IF;
  IF left(local_part, 1) = '.' OR right(local_part, 1) = '.' THEN RETURN false; END IF;
  IF position('..' IN local_part) > 0 OR position('..' IN domain_part) > 0 THEN RETURN false; END IF;
  IF position('+' IN local_part) > 0 THEN RETURN false; END IF;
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
  ]) THEN RETURN false; END IF;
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
  IF NOT public.is_allowed_signup_email(check_email) THEN RETURN false; END IF;
  canon := public.canonicalize_email(check_email);
  RETURN NOT EXISTS (
    SELECT 1 FROM public.users
    WHERE deleted_at IS NULL AND email IS NOT NULL AND public.canonicalize_email(email) = canon
  ) AND NOT EXISTS (
    SELECT 1 FROM auth.users
    WHERE deleted_at IS NULL AND email IS NOT NULL AND public.canonicalize_email(email) = canon
  );
END;
$$;

REVOKE ALL ON FUNCTION public.check_email_available(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_email_available(text) TO anon, authenticated, service_role;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_canonical_unique
  ON public.users (public.canonicalize_email(email))
  WHERE email IS NOT NULL AND trim(email) <> '' AND deleted_at IS NULL;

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
    WHERE id <> NEW.id AND deleted_at IS NULL AND email IS NOT NULL AND public.canonicalize_email(email) = canon
  ) OR EXISTS (
    SELECT 1 FROM public.users
    WHERE id <> NEW.id AND deleted_at IS NULL AND email IS NOT NULL AND public.canonicalize_email(email) = canon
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
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  DELETE FROM public.movies WHERE user_id = v_uid;
  DELETE FROM public.pending_movies WHERE user_id = v_uid;
  DELETE FROM public.user_backups WHERE user_id = v_uid;
  DELETE FROM public.settings WHERE user_id = v_uid;
  DELETE FROM public.users WHERE id = v_uid;
  DELETE FROM auth.users WHERE id = v_uid;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_own_account() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_own_account() TO authenticated;
