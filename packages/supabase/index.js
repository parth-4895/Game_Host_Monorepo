import { createClient } from '@supabase/supabase-js';

// Determine the Supabase URL and Key across environments (Vite/Browser & Node)
const supabaseUrl = typeof process !== 'undefined' && process.env?.SUPABASE_URL
  ? process.env.SUPABASE_URL
  : (typeof process !== 'undefined' && process.env?.VITE_SUPABASE_URL
    ? process.env.VITE_SUPABASE_URL
    : (import.meta.env?.VITE_SUPABASE_URL || ''));

const supabaseAnonKey = typeof process !== 'undefined' && process.env?.SUPABASE_ANON_KEY
  ? process.env.SUPABASE_ANON_KEY
  : (typeof process !== 'undefined' && process.env?.VITE_SUPABASE_ANON_KEY
    ? process.env.VITE_SUPABASE_ANON_KEY
    : (import.meta.env?.VITE_SUPABASE_ANON_KEY || ''));

let client = null;
if (!supabaseUrl || !supabaseAnonKey) {
  console.warn('Supabase URL or Anon Key is missing. Ensure SUPABASE_URL and SUPABASE_ANON_KEY (or VITE_ equivalents) are defined.');
} else {
  client = createClient(supabaseUrl, supabaseAnonKey);
}

export const supabase = client;
export default supabase;
