#!/bin/sh
set -eu

if [ "${RUN_DB_PUSH:-true}" = "true" ]; then
  echo "Waiting for PostgreSQL..."
  node -e '
    import("pg").then(async ({ default: pg }) => {
      const useSsl = process.env.SQL_SSL === "true";
      const ssl = useSsl ? { rejectUnauthorized: false } : false;
      const config = process.env.DATABASE_URL
        ? { connectionString: process.env.DATABASE_URL, ssl, connectionTimeoutMillis: 3000 }
        : {
            host: process.env.SQL_HOST,
            port: Number(process.env.SQL_PORT || 5432),
            user: process.env.SQL_USER,
            password: process.env.SQL_PASSWORD,
            database: process.env.SQL_DB_NAME,
            ssl,
            connectionTimeoutMillis: 3000,
          };

      const maxAttempts = 30;
      for (let i = 1; i <= maxAttempts; i++) {
        const client = new pg.Client(config);
        try {
          await client.connect();
          await client.query("SELECT 1");
          await client.end();
          console.log("PostgreSQL is ready.");
          process.exit(0);
        } catch (err) {
          try { await client.end(); } catch {}
          if (i === maxAttempts) {
            console.error("Failed to connect to PostgreSQL:", err.message || err);
            process.exit(1);
          }
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
    });
  '

  echo "Running database migrations and initial admin sync..."
  node migrate.mjs

  echo "Syncing database schema with drizzle-kit..."
  ./node_modules/.bin/drizzle-kit push --force --config=src/db/drizzle.config.ts
fi

echo "Starting server..."
exec node server.mjs
