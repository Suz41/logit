import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import {
  corsHeaders,
  decryptSecret,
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

  let statusOnly = false;
  try {
    const body = await req.json();
    statusOnly = Boolean(body && body.statusOnly);
  } catch {
    statusOnly = false;
  }

  const admin = getServiceAdmin();
  const { data: row, error: fetchErr } = await admin
    .from('user_drive_tokens')
    .select('encrypted_refresh_token, token_iv, google_email, google_name')
    .eq('user_id', user.id)
    .maybeSingle();

  if (fetchErr) {
    return jsonResponse({ error: fetchErr.message }, 500);
  }

  if (!row || !row.encrypted_refresh_token) {
    return jsonResponse({ connected: false });
  }

  if (statusOnly) {
    return jsonResponse({
      connected: true,
      email: row.google_email || null,
      name: row.google_name || null
    });
  }

  let refreshToken: string;
  try {
    refreshToken = await decryptSecret(row.encrypted_refresh_token, row.token_iv, encryptionKey);
  } catch {
    return jsonResponse({ error: 'Failed to decrypt stored Drive credentials' }, 500);
  }

  const refreshParams = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token'
  });

  const refreshRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: refreshParams.toString()
  });

  const refreshJson = await refreshRes.json();
  if (!refreshRes.ok || refreshJson.error) {
    if (refreshJson.error === 'invalid_grant' || refreshRes.status === 401) {
      // Token revoked or expired on Google side; clean up owned record
      await admin.from('user_drive_tokens').delete().eq('user_id', user.id);
      return jsonResponse(
        {
          connected: false,
          expired: true,
          revoked: true,
          error: 'Google Drive authorization was revoked or expired. Please reconnect.'
        },
        401
      );
    }
    return jsonResponse(
      { error: refreshJson.error_description || refreshJson.error || 'Token refresh failed' },
      502
    );
  }

  if (!refreshJson.access_token) {
    return jsonResponse(
      { error: 'Google token endpoint returned no access token' },
      502
    );
  }

  // Handle Google refresh-token rotation by encrypting & persisting the rotated refresh token
  if (refreshJson.refresh_token) {
    try {
      const { ciphertext, iv } = await encryptSecret(refreshJson.refresh_token, encryptionKey);
      const { error: rotateErr } = await admin
        .from('user_drive_tokens')
        .update({
          encrypted_refresh_token: ciphertext,
          token_iv: iv,
          updated_at: new Date().toISOString()
        })
        .eq('user_id', user.id);
      if (rotateErr) {
        return jsonResponse({ error: 'Failed to store rotated Drive refresh token' }, 500);
      }
    } catch {
      return jsonResponse({ error: 'Failed to encrypt rotated Drive refresh token' }, 500);
    }
  }

  const expiresIn = Number(refreshJson.expires_in || 3600);
  return jsonResponse({
    connected: true,
    access_token: refreshJson.access_token,
    expires_in: expiresIn,
    expires_at: Date.now() + expiresIn * 1000,
    email: row.google_email || null,
    name: row.google_name || null
  });
});
