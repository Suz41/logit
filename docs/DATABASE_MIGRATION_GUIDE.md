# Log!t Database Migration & Hardening Guide

This guide provides authoritative instructions for applying PostgreSQL schema migrations and Row Level Security (RLS) policies to a Supabase project hosting Log!t.

---

## 1. Migration Overview & Exact Execution Order

All database scripts in `supabase/` are idempotent and pre-check preconditions before altering constraints or indexes.

### Fresh Supabase Project (New Deployment)
1. Run [`supabase/schema.sql`](../supabase/schema.sql) in the Supabase SQL Editor.
   This creates all 5 tables (`users`, `movies`, `settings`, `pending_movies`, `user_drive_tokens`), constraints, unique indexes, hardened RLS policies, and the boolean-only `check_username_available()` RPC.

### Existing Production Database Upgrade (Strict Execution Order)

> [!IMPORTANT]
> Run [`supabase/username-uniqueness-migration.sql`](../supabase/username-uniqueness-migration.sql) **BEFORE** [`supabase/migrations.sql`](../supabase/migrations.sql) so duplicate usernames are detected cleanly before any username constraint/index changes occur. `migrations.sql` intentionally does NOT touch `public.users` username indexes.

| Step | Script File | Purpose |
|---|---|---|
| **Step 1** | [`supabase/username-uniqueness-migration.sql`](../supabase/username-uniqueness-migration.sql) | Pre-flight duplicate & length check -> normalize usernames -> create `idx_users_username_ci_unique` BEFORE dropping `idx_users_username` -> revoke & drop `get_email_for_username()` -> harden `check_username_available()` |
| **Step 2** | [`supabase/migrations.sql`](../supabase/migrations.sql) | Movies/settings constraints, table/column guards, performance indexes, and `pending_movies` table |
| **Step 3** | [`supabase/rls-setup.sql`](../supabase/rls-setup.sql) | Hardened RLS policies across all tables (`auth.uid()` ownership + client denial on `user_drive_tokens`), revoke/drop `get_email_for_username()`, boolean-only `check_username_available()` |
| **Step 4** | [`supabase/drive-tokens-migration.sql`](../supabase/drive-tokens-migration.sql) | Server-only `user_drive_tokens` table for AES-256-GCM encrypted Google OAuth refresh tokens |

---

## 2. Handling Duplicate Usernames Safely (Existing Databases)

If `supabase/username-uniqueness-migration.sql` aborts with:
> `Migration aborted: existing case-insensitive duplicate usernames detected: ...`

1. **Inspect conflicting accounts without modifying user data:**
   ```sql
   SELECT id, email, username, created_at
   FROM public.users
   WHERE lower(trim(username)) IN (
     SELECT lower(trim(username))
     FROM public.users
     WHERE username IS NOT NULL AND trim(username) <> ''
     GROUP BY lower(trim(username))
     HAVING count(*) > 1
   )
   ORDER BY lower(trim(username)), created_at ASC;
   ```
2. **Resolve conflicts non-destructively:** Keep the oldest/primary account's username and rename only the conflicting secondary account(s) to a distinct lowercase trimmed value in both `public.users` and Supabase Auth `user_metadata` (never delete user accounts or movies):
   ```sql
   UPDATE public.users
   SET username = '<new-unique-lowercase-username>'
   WHERE id = '<conflicting-user-uuid>';
   ```
3. **Re-run `supabase/username-uniqueness-migration.sql`** once zero conflicts remain.

---

## 3. SQL Verification Queries

Run these in the Supabase SQL Editor after completing the migration steps:

```sql
-- 1. Verify RLS is enabled on all 5 tables (all must show rowsecurity = true)
SELECT tablename, rowsecurity
FROM pg_tables
WHERE schemaname = 'public'
  AND tablename IN ('movies', 'settings', 'users', 'pending_movies', 'user_drive_tokens');

-- 2. Verify case-insensitive username unique index replaced legacy index
SELECT indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public' AND tablename = 'users';
-- Expected: idx_users_username_ci_unique ON public.users (lower(trim(username)))

-- 3. Verify check constraints exist
SELECT conname, contype
FROM pg_constraint
WHERE conname IN (
  'chk_rating_range',
  'chk_runtime_positive',
  'chk_year_range',
  'chk_pending_status',
  'chk_users_username_length'
);

-- 4. Verify get_email_for_username is REMOVED (must return 0 rows)
SELECT proname
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND proname = 'get_email_for_username';

-- 5. Verify check_username_available returns boolean with safe search_path & SECURITY DEFINER
SELECT p.proname, p.prosecdef, pg_get_function_result(p.oid) AS return_type, p.proconfig
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'check_username_available';
```

---

## 4. Safe Rollback Guidance

Only roll back individual constraints or indexes if needed during maintenance — **never** re-enable `USING (true)` on `public.users` or recreate a public email-returning RPC:

```sql
-- Roll back username length constraint or CI unique index (non-destructive to rows)
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS chk_users_username_length;
DROP INDEX IF EXISTS idx_users_username_ci_unique;

-- Re-create legacy exact-match index if temporarily required
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username
  ON public.users (username)
  WHERE username IS NOT NULL AND trim(username) <> '';
```
