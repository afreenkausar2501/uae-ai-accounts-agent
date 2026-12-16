import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config();

export type AIProviderName = 'openai' | 'gemini' | 'anthropic' | 'ollama';

function firstNonEmpty(...values: Array<string | undefined>): string {
  for (const v of values) {
    if (v && v.trim()) return v.trim();
  }
  return '';
}

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT || 5000),
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',

  // Supabase PostgreSQL & Storage (supports both legacy JWT keys and new sb_publishable_/sb_secret_ keys)
  supabaseUrl: firstNonEmpty(process.env.SUPABASE_URL),
  supabaseAnonKey: firstNonEmpty(process.env.SUPABASE_ANON_KEY, process.env.SUPABASE_PUBLISHABLE_KEY),
  supabaseServiceRoleKey: firstNonEmpty(process.env.SUPABASE_SERVICE_ROLE_KEY, process.env.SUPABASE_SECRET_KEY),
  databaseUrl: firstNonEmpty(process.env.DATABASE_URL),

  jwtSecret: process.env.JWT_SECRET || 'dev-only-change-in-production-uae-accounts-secret',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '8h',
  bcryptSaltRounds: Number(process.env.BCRYPT_SALT_ROUNDS || 12),

  adminEmail: process.env.ADMIN_EMAIL || 'admin@uaeaccounts.ae',
  adminPassword: process.env.ADMIN_PASSWORD || 'ChangeMe!UAE2026',
  adminName: process.env.ADMIN_NAME || 'Chief Tax Administrator',

  storageDriver: (process.env.STORAGE_DRIVER || 'local') as 'supabase' | 'local',
  supabaseBuckets: {
    documents: process.env.SUPABASE_BUCKET_DOCUMENTS || 'company-documents',
    generated: process.env.SUPABASE_BUCKET_GENERATED || 'generated-documents',
    stamps: process.env.SUPABASE_BUCKET_STAMPS || 'authorized-stamps',
    backups: process.env.SUPABASE_BUCKET_BACKUPS || 'database-backups',
  },
  supabaseSignedUrlTtlSeconds: Number(process.env.SUPABASE_SIGNED_URL_TTL_SECONDS || 300),
  uploadDir: path.resolve(process.cwd(), process.env.UPLOAD_DIR || './storage/uploads'),
  generatedDir: path.resolve(process.cwd(), './storage/generated'),
  stampsDir: path.resolve(process.cwd(), './storage/stamps'),
  backupsDir: path.resolve(process.cwd(), './storage/backups'),
  maxFileSizeMb: Number(process.env.MAX_FILE_SIZE_MB || 15),

  ai: {
    provider: (process.env.AI_PROVIDER || 'openai') as AIProviderName,
    temperature: Number(process.env.AI_TEMPERATURE || 0.1),
    openaiApiKey: process.env.OPENAI_API_KEY || '',
    openaiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
    openaiBaseUrl: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    anthropicApiKey: process.env.ANTHROPIC_API_KEY || '',
    anthropicModel: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
    ollamaBaseUrl: process.env.OLLAMA_BASE_URL || 'http://localhost:11434',
    ollamaModel: process.env.OLLAMA_MODEL || 'llama3.1',
  },

  rateLimitWindowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 15 * 60 * 1000),
  rateLimitMaxRequests: Number(process.env.RATE_LIMIT_MAX_REQUESTS || 300),
  aiRateLimitMax: Number(process.env.AI_RATE_LIMIT_MAX || 40),
};
