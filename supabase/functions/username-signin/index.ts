import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { corsHeaders, getServiceAdmin, jsonResponse } from '../_shared/crypto.ts';

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  let body: { username?: string; password?: string };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON payload' }, 400);
  }

  const cleanUsername = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '');

  // Uniform 401 prevents user enumeration or timing leaks for invalid input format
  if (!cleanUsername || cleanUsername.length < 2 || cleanUsername.length > 60 || cleanUsername.includes('@') || !password) {
    return jsonResponse({ error: 'Invalid login credentials' }, 401);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
  if (!supabaseUrl || !supabaseAnonKey) {
    return jsonResponse({ error: 'Authentication service is not configured' }, 500);
  }

  try {
    const admin = getServiceAdmin();

    // Escape SQL LIKE wildcards so exact case-insensitive lookup never matches unintended accounts
    const escapedUsername = cleanUsername.replace(/[\\%_]/g, (ch) => '\\' + ch);

    // Look up the user's email strictly server-side using service_role; never return email in a public lookup
    const { data: userRow, error: lookupErr } = await admin
      .from('users')
      .select('id, email')
      .ilike('username', escapedUsername)
      .is('deleted_at', null)
      .maybeSingle();

    if (lookupErr || !userRow || !userRow.email) {
      return jsonResponse({ error: 'Invalid login credentials' }, 401);
    }

    // Validate password server-side via Supabase Auth without exposing email before credential verification
    const anonClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false }
    });

    const { data: authData, error: signInErr } = await anonClient.auth.signInWithPassword({
      email: userRow.email,
      password
    });

    if (signInErr || !authData?.session || !authData?.user) {
      return jsonResponse({ error: 'Invalid login credentials' }, 401);
    }

    return jsonResponse({
      session: {
        access_token: authData.session.access_token,
        refresh_token: authData.session.refresh_token,
        expires_in: authData.session.expires_in,
        token_type: authData.session.token_type
      },
      user: {
        id: authData.user.id,
        user_metadata: authData.user.user_metadata || {}
      }
    });
  } catch (err) {
    console.error('[username-signin] Unexpected error:', err);
    return jsonResponse({ error: 'Authentication failed' }, 500);
  }
});
