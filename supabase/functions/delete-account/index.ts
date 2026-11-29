import { createClient } from 'npm:@supabase/supabase-js@2';

const allowedOrigins = new Set([
  'https://showerready.jordengx1.workers.dev',
  'https://showerready-yarden.curiousfoxglove5.chatgpt.site',
  ...(Deno.env.get('APP_ORIGIN')?.split(',').map(value => value.trim()).filter(Boolean) ?? []),
]);
function reply(body: object, status: number, requestOrigin: string | null) {
  const allowed = Boolean(requestOrigin && allowedOrigins.has(requestOrigin));
  return new Response(JSON.stringify(body), { status, headers: {
    'content-type': 'application/json',
    ...(allowed ? { 'access-control-allow-origin': requestOrigin!, 'vary': 'Origin' } : {}),
    'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
    'access-control-allow-methods': 'POST, OPTIONS',
  } });
}

Deno.serve(async request => {
  const requestOrigin = request.headers.get('origin');
  if (!requestOrigin || !allowedOrigins.has(requestOrigin)) return reply({ error: 'Origin not allowed' }, 403, requestOrigin);
  if (request.method === 'OPTIONS') return reply({}, 200, requestOrigin);
  if (request.method !== 'POST') return reply({ error: 'Method not allowed' }, 405, requestOrigin);
  const token = request.headers.get('authorization')?.match(/^Bearer (.+)$/i)?.[1];
  if (!token) return reply({ error: 'Unauthorized' }, 401, requestOrigin);
  const url = Deno.env.get('SUPABASE_URL');
  const publishable = Deno.env.get('SUPABASE_ANON_KEY');
  const secret = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !publishable || !secret) return reply({ error: 'Server not configured' }, 503, requestOrigin);
  let body: unknown;
  try { body = await request.json(); } catch { return reply({ error: 'Invalid request' }, 400, requestOrigin); }
  if (!body || typeof body !== 'object' || !('confirmation' in body) || body.confirmation !== 'DELETE')
    return reply({ error: 'Confirmation required' }, 400, requestOrigin);
  const publicClient = createClient(url, publishable, { auth: { persistSession: false } });
  const { data, error: authError } = await publicClient.auth.getUser(token);
  if (authError || !data.user) return reply({ error: 'Unauthorized' }, 401, requestOrigin);
  const adminClient = createClient(url, secret, { auth: { persistSession: false } });
  const { error } = await adminClient.auth.admin.deleteUser(data.user.id);
  if (error) return reply({ error: 'Deletion failed' }, 500, requestOrigin);
  // FK ON DELETE CASCADE removes user-owned heater data, including predictions and feedback.
  return reply({ deleted: true }, 200, requestOrigin);
});
