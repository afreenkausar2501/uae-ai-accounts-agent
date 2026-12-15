import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { env } from './env';
import { AppError } from '../middleware/errorHandler';

let singletonClient: SupabaseClient | null = null;
let testOverrideClient: SupabaseClient | null = null;

export interface SupabaseStatus {
  configured: boolean;
  urlSet: boolean;
  anonKeySet: boolean;
  serviceRoleKeySet: boolean;
  keyFormat: 'sb_new_style' | 'legacy_jwt' | 'mixed_or_unknown' | 'unset';
  storageDriver: 'supabase' | 'local';
  message: string;
}

function detectKeyFormat(key: string): 'sb_new_style' | 'legacy_jwt' | 'unknown' | 'unset' {
  if (!key) return 'unset';
  if (key.startsWith('sb_secret_') || key.startsWith('sb_publishable_')) return 'sb_new_style';
  if (key.startsWith('eyJ')) return 'legacy_jwt';
  return 'unknown';
}

export function isMissingTableError(error: { message?: string; code?: string } | null | undefined): boolean {
  if (!error) return false;
  const msg = (error.message || '').toLowerCase();
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    msg.includes('could not find the table') ||
    msg.includes('does not exist')
  );
}

export function getSupabaseStatus(): SupabaseStatus {
  const urlSet = Boolean(env.supabaseUrl);
  const anonKeySet = Boolean(env.supabaseAnonKey);
  const serviceRoleKeySet = Boolean(env.supabaseServiceRoleKey);
  const configured = urlSet && serviceRoleKeySet;
  const detected = detectKeyFormat(env.supabaseServiceRoleKey);
  const keyFormat = detected === 'unknown' ? 'mixed_or_unknown' : detected;

  return {
    configured,
    urlSet,
    anonKeySet,
    serviceRoleKeySet,
    keyFormat,
    storageDriver: env.storageDriver,
    message: configured
      ? `Supabase PostgreSQL client configured (${keyFormat === 'sb_new_style' ? 'sb_secret key' : 'service_role key'}).`
      : 'Supabase is not configured yet. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY) in .env.',
  };
}

export function setSupabaseClientForTest(client: SupabaseClient | null): void {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('Test client override is only permitted when NODE_ENV=test');
  }
  testOverrideClient = client;
}

export function getSupabaseAdmin(): SupabaseClient {
  if (testOverrideClient) {
    return testOverrideClient;
  }

  if (!env.supabaseUrl || !env.supabaseServiceRoleKey) {
    throw new AppError(
      'Supabase is not configured. Copy .env.example to .env, add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY), then restart.',
      503
    );
  }

  if (!singletonClient) {
    singletonClient = createClient(env.supabaseUrl, env.supabaseServiceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
      db: {
        schema: 'public',
      },
    });
  }

  return singletonClient;
}

export async function verifySupabaseConnection(): Promise<{
  connected: boolean;
  missingTables?: boolean;
  error?: string;
}> {
  try {
    const client = getSupabaseAdmin();
    const { error } = await client.from('admins').select('id').limit(1);
    if (error) {
      if (isMissingTableError(error)) {
        return {
          connected: false,
          missingTables: true,
          error: 'Database tables do not exist yet. Run: npm run db:migrate',
        };
      }
      return { connected: false, error: error.message };
    }
    return { connected: true };
  } catch (err) {
    return {
      connected: false,
      error: err instanceof Error ? err.message : 'Unable to connect to Supabase PostgreSQL',
    };
  }
}
