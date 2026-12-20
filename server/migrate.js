if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required to run migrations.");
  process.exit(1);
}
const { Pool } = await import("pg");
const { PostgresStore } = await import("./data-store.js");
const { initializePlatformSchema } = await import("./platform-schema.js");
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
try {
  await new PostgresStore(pool).initialize();
  await initializePlatformSchema(pool);
  console.log("GGE database schema is ready.");
} finally {
  await pool.end();
}
