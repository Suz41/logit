# Setup Guide

## Prerequisites

- A modern web browser (Chrome, Firefox, Safari, Edge)
- A Supabase account (for cloud storage, auth, and cloud backup snapshots)

## Quick Start

1. Visit [suz41.github.io/logit](https://suz41.github.io/logit)
2. Create an account or sign in
3. Set your TMDB API key in Settings
4. Start logging movies

## Services Used

| Service | Purpose | Required? |
|---------|---------|-----------|
| Supabase | Cloud database, auth & backup snapshots | Yes |
| TMDB | Movie search & metadata | Yes |
| GitHub Pages | Hosting | No (auto) |

## TMDB API Key (Required)

1. Go to [themoviedb.org](https://www.themoviedb.org/)
2. Create a free account
3. Go to **Settings → API**
4. Request an API key (choose "Personal" use)
5. Copy your API key
6. In Log!t, click **Settings** and paste your key

## Local & Supabase Backups + Username Login

1. Run the SQL migrations in Supabase SQL Editor (`docs/DATABASE_MIGRATION_GUIDE.md` for exact order), including `supabase/user-backups-migration.sql` to enable `public.user_backups` snapshots with strict owner-only RLS.
2. Deploy the `username-signin` Edge Function for server-side username login:
   ```bash
   supabase functions deploy username-signin --remote=<your-project-ref>
   ```
   *(If not deployed, users can always sign in directly with email.)*
3. **How Backups Work:**
   - Every addition, edit, deletion, import, and settings update automatically updates your per-account local backup snapshot and syncs a full v2 snapshot (`movies` + `settings`) to `public.user_backups` in Supabase **while Log!t is open** (retaining `null` for unrated films and refusing to overwrite populated backups with an empty library).
   - You can also manually download or restore a portable `.json` backup file directly from **Profile → Backup & Data** anytime.

## Note for Indian Users

TMDB API is blocked in India. You need a VPN to search and add movies. Once added, movies work without VPN.

## Project Structure

```
logit/
├── index.html          # Library (home)
├── profile.html        # User profile & settings
├── stats.html          # Stats dashboard
├── about.html          # About page
├── welcome.html        # Auth page
├── reset.html          # Password reset
├── supabase/           # Database setup SQL scripts
├── css/                # Stylesheets (10 files)
├── js/                 # JavaScript modules (21 files)
└── docs/               # Documentation
```

## Development

No build tools required. Edit files directly and refresh the browser.

### Tips

- Use Chrome DevTools for debugging
- Check Supabase dashboard for data
- Test on mobile using device emulation
