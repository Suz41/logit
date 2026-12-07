-- ============================================================
-- Log!t Database Migrations & Constraints
-- Run AFTER supabase/username-uniqueness-migration.sql on existing databases.
-- (For fresh installs, run supabase/schema.sql instead.)
-- Idempotent: Can be safely executed repeatedly with explicit table/column guards.
-- ============================================================

-- ============================================================
-- 1. Movies Indexes & Constraints (with table/column checks)
-- ============================================================
DO $$
BEGIN
  IF to_regclass('public.movies') IS NULL THEN
    RAISE EXCEPTION 'Migration aborted: public.movies table does not exist. Run supabase/schema.sql for fresh installations.';
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_movies_user_id ON public.movies (user_id);
CREATE INDEX IF NOT EXISTS idx_movies_user_updated ON public.movies (user_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_movies_id_user ON public.movies (id, user_id);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'movies' AND column_name = 'id' AND is_nullable = 'YES') THEN
    ALTER TABLE public.movies ALTER COLUMN id SET NOT NULL;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'movies' AND column_name = 'user_id' AND is_nullable = 'YES') THEN
    ALTER TABLE public.movies ALTER COLUMN user_id SET NOT NULL;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'movies' AND column_name = 't' AND is_nullable = 'YES') THEN
    ALTER TABLE public.movies ALTER COLUMN t SET NOT NULL;
  END IF;
END $$;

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

-- Prevent duplicate movies for the same user by tmdb_id (unless rewatch), handling text or integer tmdb_id
DO $$
DECLARE
  tmdb_type text;
BEGIN
  SELECT data_type INTO tmdb_type
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'movies' AND column_name = 'tmdb_id';

  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'idx_movies_user_tmdb_unique') THEN
    IF tmdb_type IN ('text', 'character varying', 'character') THEN
      EXECUTE 'CREATE UNIQUE INDEX idx_movies_user_tmdb_unique ON public.movies (user_id, tmdb_id) WHERE tmdb_id IS NOT NULL AND tmdb_id <> '''' AND (w IS NULL OR w NOT LIKE ''Rewatch%'')';
    ELSIF tmdb_type IS NOT NULL THEN
      EXECUTE 'CREATE UNIQUE INDEX idx_movies_user_tmdb_unique ON public.movies (user_id, tmdb_id) WHERE tmdb_id IS NOT NULL AND (w IS NULL OR w NOT LIKE ''Rewatch%'')';
    END IF;
  END IF;
END $$;

-- ============================================================
-- 2. Settings Indexes & Constraints
-- ============================================================
DO $$
BEGIN
  IF to_regclass('public.settings') IS NOT NULL THEN
    CREATE UNIQUE INDEX IF NOT EXISTS idx_settings_user_id ON public.settings (user_id);

    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'settings' AND column_name = 'user_id' AND is_nullable = 'YES') THEN
      ALTER TABLE public.settings ALTER COLUMN user_id SET NOT NULL;
    END IF;
  END IF;
END $$;

-- ============================================================
-- 3. Pending Movies (Log!t Companion)
-- ============================================================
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

-- ============================================================
-- 4. User Backups (Local + Supabase Cloud Snapshots)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.user_backups (
  user_id UUID PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  backup_version INTEGER NOT NULL DEFAULT 2,
  movies_count INTEGER NOT NULL DEFAULT 0,
  backup_data JSONB NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_backups_updated ON public.user_backups (updated_at DESC);

-- NOTE: Username case-insensitive uniqueness is enforced separately in
-- supabase/username-uniqueness-migration.sql after pre-flight duplicate checks.
