import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { SecureStore } from '../platform/secureStore';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const cloudConfigured = Boolean(url && anonKey && /^https:\/\//.test(url));

let client: SupabaseClient | null = null;

/**
 * Supabase client whose session (access + refresh token) is persisted in the
 * hardware-backed secure store instead of localStorage, so a WebView storage
 * dump never yields a usable refresh token.
 */
export function getSupabase(store: SecureStore): SupabaseClient | null {
  if (!cloudConfigured) return null;
  client ??= createClient(url!, anonKey!, {
    auth: {
      storageKey: 'sb.session',
      storage: {
        getItem: (k) => store.get(k),
        setItem: (k, v) => store.set(k, v),
        removeItem: (k) => store.delete(k),
      },
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      flowType: 'pkce',
    },
    global: { headers: { 'x-client-info': 'vsm-mobile' } },
  });
  return client;
}
