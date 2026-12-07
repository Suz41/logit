-- ============================================================
-- Log!t Cloud Backup Snapshots (Supabase)
-- Run in Supabase SQL Editor (https://supabase.com/dashboard)
-- Idempotent: Creates user_backups table with strict RLS owner isolation
-- and removes unused legacy user_drive_tokens table if empty.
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

ALTER TABLE public.user_backups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own backup" ON public.user_backups;
CREATE POLICY "Users can view own backup"
  ON public.user_backups FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert own backup" ON public.user_backups;
CREATE POLICY "Users can insert own backup"
  ON public.user_backups FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update own backup" ON public.user_backups;
CREATE POLICY "Users can update own backup"
  ON public.user_backups FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete own backup" ON public.user_backups;
CREATE POLICY "Users can delete own backup"
  ON public.user_backups FOR DELETE
  USING (auth.uid() = user_id);

-- Safely drop unused Drive token table only if it exists and is empty
DO $$
DECLARE
  row_cnt integer := 0;
BEGIN
  IF to_regclass('public.user_drive_tokens') IS NOT NULL THEN
    SELECT count(*) INTO row_cnt FROM public.user_drive_tokens;
    IF row_cnt = 0 THEN
      DROP TABLE public.user_drive_tokens;
    END IF;
  END IF;
END $$;
