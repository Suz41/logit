# Setup Guide

## Prerequisites

- A modern web browser (Chrome, Firefox, Safari, Edge)
- A Supabase account (for cloud storage)
- A Google account (for Drive backup, optional)

## Quick Start

1. Visit [suz41.github.io/logit](https://suz41.github.io/logit)
2. Create an account or sign in
3. Set your TMDB API key in Settings
4. Start logging movies

## Services Used

| Service | Purpose | Required? |
|---------|---------|-----------|
| Supabase | Cloud database & auth | Yes |
| Google Drive | Auto-backup & restore | Optional |
| TMDB | Movie search & metadata | Yes |
| GitHub Pages | Hosting | No (auto) |

## TMDB API Key (Required)

1. Go to [themoviedb.org](https://www.themoviedb.org/)
2. Create a free account
3. Go to **Settings → API**
4. Request an API key (choose "Personal" use)
5. Copy your API key
6. In Log!t, click **Settings** and paste your key

## Google Drive Backup (Optional)

1. Go to [Google Cloud Console](https://console.cloud.google.com/) -> **APIs & Services** -> **Library** and enable **Google Drive API**.
2. Go to **OAuth consent screen** and configure the `https://www.googleapis.com/auth/drive.file`, `userinfo.email`, and `userinfo.profile` scopes.
3. Go to **Credentials** -> **OAuth 2.0 Client IDs** (Web application):
   - Add `https://suz41.github.io` (and `http://127.0.0.1:3000` / `http://localhost:3000` for local dev) under **Authorized JavaScript origins**.
   - Add `postmessage` (or your GIS popup origin) under **Authorized redirect URIs** for the OAuth Authorization Code popup flow.
   - Copy your **Client ID** and **Client Secret**.
4. For persistent automatic reconnection, server-side token refresh, and server-side username login:
   - Run `supabase/username-uniqueness-migration.sql` and `supabase/drive-tokens-migration.sql` in the Supabase SQL Editor (see `docs/DATABASE_MIGRATION_GUIDE.md` for full order).
   - Set Supabase Edge Function secrets (link your project once with `supabase link --project-ref <your-project-ref>` or pass `--remote=<your-project-ref>`):
     ```bash
     ENC_KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
     supabase secrets set --remote=<your-project-ref> \
       GOOGLE_CLIENT_ID="526761149863-6hd6eg1mqjnj41ajtesr2k8g7ch70ail.apps.googleusercontent.com" \
       GOOGLE_CLIENT_SECRET="<your-google-oauth-client-secret>" \
       DRIVE_TOKEN_ENCRYPTION_KEY="$ENC_KEY"
     ```
   - Deploy all Edge Functions:
     ```bash
     supabase functions deploy username-signin --remote=<your-project-ref>
     supabase functions deploy google-drive-auth --remote=<your-project-ref>
     supabase functions deploy google-drive-token --remote=<your-project-ref>
     supabase functions deploy google-drive-disconnect --remote=<your-project-ref>
     ```
   - **How Drive Sync Works:**
     - Google access tokens are kept **strictly in JS memory** (never written to `localStorage` or `sessionStorage`), while Google OAuth refresh tokens are stored exclusively server-side encrypted with AES-256-GCM.
     - Automatic backups trigger after library additions, edits, deletions, imports, and profile/settings updates **while Log!t is open**. When you reopen Log!t, server-side Edge Function authorization is restored automatically without re-prompting. Browser-based syncing cannot run continuously when the browser/app is completely closed.
     - Without Edge Functions deployed, Drive falls back safely to in-memory browser OAuth tokens for the active tab/session and prompts to reconnect when expired or reloaded; similarly, `username-signin` requires the deployed Edge Function (users can always sign in directly with email).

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
