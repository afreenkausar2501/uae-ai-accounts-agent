import { describe, expect, it } from 'vitest';
import { validateEnvironment } from '../scripts/checkEnv';
import { isMissingTableError } from '../config/supabase';

describe('Beginner Setup & Compatibility Helpers', () => {
  it('flags missing Supabase values, placeholder JWT_SECRET, and default ADMIN_PASSWORD without leaking secrets', () => {
    const res = validateEnvironment(
      {
        SUPABASE_URL: '',
        JWT_SECRET: 'replace-with-a-strong-random-64-char-secret',
        ADMIN_PASSWORD: 'ChangeMe!UAE2026',
      },
      true
    );

    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes('SUPABASE_URL'))).toBe(true);
    expect(res.errors.some((e) => e.includes('JWT_SECRET'))).toBe(true);
    expect(res.errors.some((e) => e.includes('ADMIN_PASSWORD'))).toBe(true);
    expect(res.errors.join(' ')).not.toContain('replace-with-a-strong-random-64-char-secret');
  });

  it('accepts new-style Supabase keys (sb_publishable_ / sb_secret_) as well as legacy JWT keys', () => {
    const res = validateEnvironment(
      {
        SUPABASE_URL: 'https://demo-project.supabase.co',
        SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_key_12345',
        SUPABASE_SECRET_KEY: 'sb_secret_test_key_67890',
        DATABASE_URL: 'postgresql://postgres.demo:secretpass@aws-0-eu-central-1.pooler.supabase.com:5432/postgres',
        JWT_SECRET: 'a-very-strong-random-production-secret-32chars',
        ADMIN_PASSWORD: 'MyStrongAdminPassword!99',
      },
      true
    );

    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.info.some((i) => i.includes('rule-based fallback'))).toBe(true);
  });

  it('detects missing PostgreSQL / PostgREST tables for actionable startup/login errors', () => {
    expect(isMissingTableError({ code: '42P01', message: 'relation "public.admins" does not exist' })).toBe(true);
    expect(isMissingTableError({ code: 'PGRST205', message: "Could not find the table 'public.admins' in the schema cache" })).toBe(true);
    expect(isMissingTableError({ code: '23505', message: 'duplicate key' })).toBe(false);
  });
});
