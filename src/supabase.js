import { createClient } from '@supabase/supabase-js';

// Publishable values only. Safe to ship in the browser; row level security guards the data.
const url = import.meta.env.VITE_SUPABASE_URL || 'https://gjbqdiyverxyvjpffova.supabase.co';
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_HFHqqxgufoT1zL9qUivamQ_4AoK22bm';

export const sb = createClient(url, key, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' },
});
export const BUCKET = 'shots';
