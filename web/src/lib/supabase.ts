import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// Accept both naming styles: our own VITE_ vars and the ones the Vercel Supabase
// integration creates (NEXT_PUBLIC_ prefix by default, anon or publishable key).
const env = import.meta.env;
const url = (env.VITE_SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL)?.trim();
const key = (
  env.VITE_SUPABASE_ANON_KEY ||
  env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
)?.trim();

/** Demo mode: no Supabase URL configured, the app runs on bundled mock data. */
export const DEMO_MODE = !url;

export const supabase: SupabaseClient | null = DEMO_MODE
  ? null
  : createClient(url as string, key ?? '', {
      // PKCE keeps the magic link as ?code=... (before the #), which plays well with HashRouter.
      auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });
