import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import {
  corsHeaders,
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
  if (authErr || !user?.id) {
    return jsonResponse({ error: authErr || 'Unauthorized' }, 401);
  }

  try {
    const admin = getServiceAdmin();

    // Purge user-scoped application rows before deleting auth.users record
    await admin.from('movies').delete().eq('user_id', user.id);
    await admin.from('pending_movies').delete().eq('user_id', user.id);
    await admin.from('user_backups').delete().eq('user_id', user.id);
    await admin.from('settings').delete().eq('user_id', user.id);
    await admin.from('users').delete().eq('id', user.id);

    const { error: deleteErr } = await admin.auth.admin.deleteUser(user.id);
    if (deleteErr) {
      return jsonResponse({ error: deleteErr.message || 'Failed to delete auth user' }, 500);
    }

    return jsonResponse({ success: true });
  } catch (err) {
    console.error('[delete-user-account] Unexpected error:', err);
    return jsonResponse({ error: 'Account deletion failed' }, 500);
  }
});
