/// <reference types="vite/client" />
import { createClient, SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || '';
const supabaseAnonKey =
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  '';

/**
 * Frontend public Supabase client (supports both legacy anon JWT and sb_publishable_... keys).
 * Never place SUPABASE_SERVICE_ROLE_KEY or SUPABASE_SECRET_KEY in frontend environment variables.
 */
export const supabasePublicClient: SupabaseClient | null =
  supabaseUrl && supabaseAnonKey ? createClient(supabaseUrl, supabaseAnonKey) : null;
