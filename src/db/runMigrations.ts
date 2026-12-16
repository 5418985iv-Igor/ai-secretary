import { pool } from './index.ts';
import { runDatabaseMigrations, syncInitialAdminFromEnv } from './migrate.ts';

async function main(): Promise<void> {
  try {
    await runDatabaseMigrations();
    await syncInitialAdminFromEnv();
  } finally {
    await pool.end().catch(() => {});
  }
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('Migration runner failed:', err);
    process.exit(1);
  });
