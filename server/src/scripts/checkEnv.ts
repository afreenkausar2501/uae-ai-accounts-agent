import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';

export interface EnvCheckResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  info: string[];
}

export function validateEnvironment(envMap: Record<string, string | undefined>, envFileExists: boolean): EnvCheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const info: string[] = [];

  if (!envFileExists) {
    errors.push('No .env file was found in the project root. Copy ".env.example" to ".env" first.');
  }

  const supaUrl = (envMap.SUPABASE_URL || '').trim();
  if (!supaUrl || supaUrl.includes('xxxx')) {
    errors.push(
      'SUPABASE_URL is missing. Find it in Supabase Dashboard -> Project Settings -> Data API (Project URL, e.g. https://yourproject.supabase.co).'
    );
  } else if (!supaUrl.startsWith('https://') && !supaUrl.startsWith('http://')) {
    errors.push('SUPABASE_URL must start with https:// (copied from Supabase Project Settings -> Data API).');
  }

  const anonKey = (envMap.SUPABASE_ANON_KEY || envMap.SUPABASE_PUBLISHABLE_KEY || '').trim();
  if (!anonKey) {
    errors.push(
      'SUPABASE_ANON_KEY (or SUPABASE_PUBLISHABLE_KEY) is missing. Copy your legacy anon key (eyJ...) or publishable key (sb_publishable_...) from Supabase -> Project Settings -> API Keys.'
    );
  }

  const serviceKey = (envMap.SUPABASE_SERVICE_ROLE_KEY || envMap.SUPABASE_SECRET_KEY || '').trim();
  if (!serviceKey) {
    errors.push(
      'SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY) is missing. Copy your service_role key (eyJ...) or secret key (sb_secret_...) from Supabase -> Project Settings -> API Keys.'
    );
  }

  const databaseUrl = (envMap.DATABASE_URL || '').trim();
  if (!databaseUrl) {
    warnings.push(
      'DATABASE_URL is empty. You will need the Supabase "Session pooler" Postgres URI here before running "npm run db:migrate".'
    );
  } else if (databaseUrl.includes('[YOUR-PASSWORD]') || databaseUrl.includes('[PASSWORD]')) {
    errors.push('DATABASE_URL still contains a [PASSWORD] placeholder. Replace it with your actual Supabase database password.');
  }

  const jwtSecret = (envMap.JWT_SECRET || '').trim();
  if (!jwtSecret || jwtSecret === 'replace-with-a-strong-random-64-char-secret' || jwtSecret.startsWith('dev-only-')) {
    errors.push('JWT_SECRET is still using the placeholder value. Replace JWT_SECRET in .env with a random string (at least 32 characters).');
  } else if (jwtSecret.length < 16) {
    errors.push('JWT_SECRET is too short. Use at least 16-32 random characters in .env.');
  }

  const adminPass = (envMap.ADMIN_PASSWORD || '').trim();
  if (!adminPass || adminPass === 'ChangeMe!UAE2026') {
    errors.push('ADMIN_PASSWORD is still set to the default ("ChangeMe!UAE2026"). Set a personal password in .env before starting.');
  } else if (adminPass.length < 8) {
    errors.push('ADMIN_PASSWORD must be at least 8 characters long.');
  }

  const aiKeyPresent = Boolean(
    (envMap.OPENAI_API_KEY || '').trim() ||
      (envMap.GEMINI_API_KEY || '').trim() ||
      (envMap.ANTHROPIC_API_KEY || '').trim() ||
      (envMap.AI_PROVIDER === 'ollama' && (envMap.OLLAMA_BASE_URL || '').trim())
  );

  if (!aiKeyPresent) {
    info.push('No external AI API key is set. That is OK — the app will run cleanly in rule-based fallback mode.');
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    info,
  };
}

function runCli() {
  const rootEnvPath = path.resolve(__dirname, '../../../.env');
  const envExists = fs.existsSync(rootEnvPath);
  if (envExists) {
    dotenv.config({ path: rootEnvPath });
  }

  const result = validateEnvironment(process.env, envExists);

  console.log('\n=== UAE AI Accounts Agent — Environment Check ===');
  for (const note of result.info) {
    console.log(`[INFO] ${note}`);
  }
  for (const warn of result.warnings) {
    console.log(`[WARN] ${warn}`);
  }
  for (const err of result.errors) {
    console.error(`[FIX REQUIRED] ${err}`);
  }

  if (!result.ok) {
    console.error('\nPlease update your .env file and run "npm run check:env" again.\n');
    process.exit(1);
  }

  console.log('[OK] All required environment variables look good!\n');
}

if (require.main === module) {
  runCli();
}
