import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { Client } from 'pg';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

async function runMigrations() {
  const databaseUrl = (process.env.DATABASE_URL || '').trim();

  if (!databaseUrl) {
    console.error('\n[ERROR] DATABASE_URL is missing in .env.');
    console.error('How to fix this:');
    console.error('  1. Open your Supabase Dashboard -> click "Connect" -> "Connection String".');
    console.error('  2. Choose "Session pooler" (NOT Direct connection, since many home networks lack IPv6).');
    console.error('  3. Paste that connection string into DATABASE_URL= in your .env file (with your database password).');
    console.error('  4. Re-run: npm run db:migrate\n');
    process.exit(1);
  }

  const isLocalHost = databaseUrl.includes('localhost') || databaseUrl.includes('127.0.0.1');
  const client = new Client({
    connectionString: databaseUrl,
    ssl: isLocalHost ? false : { rejectUnauthorized: false },
  });

  const migrationsDir = path.resolve(__dirname, '../../../supabase/migrations');
  if (!fs.existsSync(migrationsDir)) {
    console.error(`[ERROR] Migrations directory not found: ${migrationsDir}`);
    process.exit(1);
  }

  const sqlFiles = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  if (sqlFiles.length === 0) {
    console.log('No SQL migration files found.');
    return;
  }

  try {
    console.log('Connecting to Supabase PostgreSQL...');
    await client.connect();

    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        filename TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const appliedRes = await client.query<{ filename: string; checksum: string }>(
      'SELECT filename, checksum FROM public.schema_migrations'
    );
    const appliedMap = new Map(appliedRes.rows.map((r) => [r.filename, r.checksum]));

    let appliedCount = 0;

    for (const file of sqlFiles) {
      const fullPath = path.join(migrationsDir, file);
      const sql = fs.readFileSync(fullPath, 'utf8');
      const checksum = crypto.createHash('sha256').update(sql).digest('hex');

      if (appliedMap.has(file)) {
        console.log(`[SKIP] ${file} (already applied)`);
        continue;
      }

      console.log(`[APPLY] Running ${file}...`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO public.schema_migrations (filename, checksum) VALUES ($1, $2)',
          [file, checksum]
        );
        await client.query('COMMIT');
        console.log(`[OK] Applied ${file}`);
        appliedCount++;
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration "${file}" failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    console.log(`\nMigration complete. ${appliedCount} new migration(s) applied, ${sqlFiles.length - appliedCount} skipped.`);
    console.log('Next step: run "npm run seed" to create your initial Admin user.\n');
  } catch (err) {
    console.error('\n[ERROR] Database migration failed:');
    console.error(err instanceof Error ? err.message : String(err));
    console.error('\nTips:');
    console.error('  - Make sure you used the Supabase "Session pooler" URI (not the Direct IPv6 URI).');
    console.error('  - Verify your database password in DATABASE_URL (if it has special characters like @ or #, URL-encode them).');
    process.exit(1);
  } finally {
    await client.end().catch(() => {});
  }
}

runMigrations();
