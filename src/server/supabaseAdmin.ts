import { createClient, type SupabaseClient } from '@supabase/supabase-js';

let cachedServiceClient: SupabaseClient | null = null;
let cachedKeySignature: string | null = null;

function isUsableUrl(val: string): boolean {
  return (
    /^https?:\/\//i.test(val) &&
    !val.includes('your-project') &&
    !val.includes('example.com') &&
    !val.includes('unconfigured')
  );
}

function isUsableKey(val: string): boolean {
  return val.length > 30 && !val.includes('your-supabase');
}

export function getServerSupabaseConfig(): {
  url: string | null;
  serviceRoleKey: string | null;
} {
  const rawUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const rawService = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  return {
    url: isUsableUrl(rawUrl) ? rawUrl : null,
    serviceRoleKey: isUsableKey(rawService) ? rawService : null,
  };
}

export function getSupabaseServiceClient(): SupabaseClient | null {
  const { url, serviceRoleKey } = getServerSupabaseConfig();
  if (!url || !serviceRoleKey) return null;

  const sig = `${url}::${serviceRoleKey.slice(0, 12)}`;
  if (cachedServiceClient && cachedKeySignature === sig) {
    return cachedServiceClient;
  }

  cachedServiceClient = createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  cachedKeySignature = sig;
  return cachedServiceClient;
}
