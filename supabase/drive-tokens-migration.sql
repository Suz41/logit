-- ============================================================
-- Log!t Google Drive Persistent OAuth Refresh Token Storage
-- Run in Supabase SQL Editor (https://supabase.com/dashboard)
-- Security: Refresh tokens are encrypted at rest by Edge Functions (AES-256-GCM)
-- and RLS denies all direct client SELECT/INSERT/UPDATE/DELETE access.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.user_drive_tokens (
  user_id UUID PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  encrypted_refresh_token TEXT NOT NULL,
  token_iv TEXT NOT NULL,
  google_email TEXT,
  google_name TEXT,
  scope TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_drive_tokens_updated ON public.user_drive_tokens (updated_at DESC);

ALTER TABLE public.user_drive_tokens ENABLE ROW LEVEL SECURITY;

-- Explicitly drop any client policies; only service_role (Edge Functions) accesses encrypted tokens
DROP POLICY IF EXISTS "Deny client access to drive tokens" ON public.user_drive_tokens;
CREATE POLICY "Deny client access to drive tokens"
  ON public.user_drive_tokens
  FOR ALL
  USING (false)
  WITH CHECK (false);
