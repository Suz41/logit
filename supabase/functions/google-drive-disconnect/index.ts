import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import {
  corsHeaders,
  decryptSecret,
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

  const encryptionKey = Deno.env.get('DRIVE_TOKEN_ENCRYPTION_KEY') || '';
  const admin = getServiceAdmin();

  const { data: row } = await admin
    .from('user_drive_tokens')
    .select('encrypted_refresh_token, token_iv')
    .eq('user_id', user.id)
    .maybeSingle();

  if (row && row.encrypted_refresh_token && encryptionKey) {
    try {
      const refreshToken = await decryptSecret(
        row.encrypted_refresh_token,
        row.token_iv,
        encryptionKey
      );
      await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(refreshToken)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
      });
    } catch {
      /* best-effort revocation before removing DB row */
    }
  }

  const { error: delErr } = await admin
    .from('user_drive_tokens')
    .delete()
    .eq('user_id', user.id);

  if (delErr) {
    return jsonResponse({ error: 'Failed to remove Drive token: ' + delErr.message }, 500);
  }

  return jsonResponse({ disconnected: true });
});
