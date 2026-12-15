import { verifySupabaseConnection } from '../config/supabase';
import { ensureDefaultAdminExists } from '../controllers/authController';
import { env } from '../config/env';

async function run() {
  const status = await verifySupabaseConnection();
  if (!status.connected) {
    console.error(`Supabase connection failed: ${status.error}`);
    process.exit(1);
  }
  console.log('Connected to Supabase PostgreSQL');
  await ensureDefaultAdminExists();
  console.log(`Admin account ready: ${env.adminEmail}`);
}

run().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
