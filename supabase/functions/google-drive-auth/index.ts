import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import {
  corsHeaders,
  encryptSecret,
  getAuthenticatedUser,
  getServiceAdmin,
  jsonResponse
} from '../_shared/crypto.ts';

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const { user, error: authErr } = await getAuthenticatedUser(req);
  if (authErr || !user) {
    return jsonResponse({ error: authErr || 'Unauthorized' }, 401);
  }

  const clientId = Deno.env.get('GOOGLE_CLIENT_ID') || '';
  const clientSecret = Deno.env.get('GOOGLE_CLIENT_SECRET') || '';
  const encryptionKey = Deno.env.get('DRIVE_TOKEN_ENCRYPTION_KEY') || '';

  if (!clientId || !clientSecret || !encryptionKey) {
    return jsonResponse(
      { error: 'Google Drive OAuth server secrets are not configured' },
      501
    );
  }

  let body: { code?: string; redirect_uri?: string };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON payload' }, 400);
  }

  const code = (body.code || '').trim();
  const redirectUri = (body.redirect_uri || 'postmessage').trim();
  if (!code) {
    return jsonResponse({ error: 'Missing authorization code' }, 400);
  }

  // Exchange authorization code for access + refresh tokens
  const tokenParams = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code'
  });

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: tokenParams.toString()
  });

  const tokenJson = await tokenRes.json();
  if (!tokenRes.ok || tokenJson.error) {
    return jsonResponse(
      { error: tokenJson.error_description || tokenJson.error || 'Google token exchange failed' },
      400
    );
  }

  const accessToken = tokenJson.access_token as string;
  const expiresIn = Number(tokenJson.expires_in || 3600);
  const expiresAt = Date.now() + expiresIn * 1000;
  const refreshToken = tokenJson.refresh_token as string | undefined;
  const scope = (tokenJson.scope as string) || '';

  // Fetch connected Google user profile
  let googleEmail: string | null = null;
  let googleName: string | null = null;
  try {
    const infoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (infoRes.ok) {
      const info = await infoRes.json();
      googleEmail = info.email || null;
      googleName = info.name || null;
    }
  } catch {
    /* non-fatal */
  }

  const admin = getServiceAdmin();

  if (refreshToken) {
    let ciphertext: string;
    let iv: string;
    try {
      const encrypted = await encryptSecret(refreshToken, encryptionKey);
      ciphertext = encrypted.ciphertext;
      iv = encrypted.iv;
    } catch {
      return jsonResponse({ error: 'Failed to encrypt Drive credentials' }, 500);
    }

    const { error: dbErr } = await admin.from('user_drive_tokens').upsert(
      {
        user_id: user.id,
        encrypted_refresh_token: ciphertext,
        token_iv: iv,
        google_email: googleEmail,
        google_name: googleName,
        scope,
        updated_at: new Date().toISOString()
      },
      { onConflict: 'user_id' }
    );
    if (dbErr) {
      return jsonResponse({ error: 'Failed to store Drive credentials: ' + dbErr.message }, 500);
    }
  } else {
    // Ensure a refresh token already exists for this user if Google omitted it on re-auth
    const { data: existing } = await admin
      .from('user_drive_tokens')
      .select('user_id')
      .eq('user_id', user.id)
      .maybeSingle();

    if (!existing) {
      return jsonResponse(
        { error: 'Google did not issue a refresh token. Please grant offline consent and try again.' },
        400
      );
    }

    await admin
      .from('user_drive_tokens')
      .update({
        google_email: googleEmail,
        google_name: googleName,
        updated_at: new Date().toISOString()
      })
      .eq('user_id', user.id);
  }

  // Return ONLY short-lived access token metadata; never return refresh_token or secrets
  return jsonResponse({
    connected: true,
    access_token: accessToken,
    expires_in: expiresIn,
    expires_at: expiresAt,
    email: googleEmail,
    name: googleName
  });
});
