import { env } from './config/env';
import { getSupabaseStatus, verifySupabaseConnection } from './config/supabase';
import { createApp } from './app';
import { ensureDefaultAdminExists } from './controllers/authController';
import { ensureStorageDirectories } from './middleware/upload';

async function bootstrap() {
  ensureStorageDirectories();
  const supaStatus = getSupabaseStatus();

  if (supaStatus.configured) {
    const conn = await verifySupabaseConnection();
    if (!conn.connected) {
      if (conn.missingTables) {
        console.error('\n[ACTION REQUIRED] Supabase connected, but database tables do not exist yet.');
        console.error('Run this command first: npm run db:migrate\n');
      } else {
        console.error(`\n[ACTION REQUIRED] Supabase connection check failed: ${conn.error}`);
        console.error('Check SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY) in .env.\n');
      }
    } else {
      await ensureDefaultAdminExists();
      console.log('Connected to Supabase PostgreSQL & verified default admin.');
    }
  } else {
    console.warn(`\n[ACTION REQUIRED] ${supaStatus.message}\n`);
  }

  const app = createApp();
  app.listen(env.port, () => {
    console.log(`UAE AI Accounts Department Agent API listening on http://localhost:${env.port}`);
  });
}

bootstrap().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
