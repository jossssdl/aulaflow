import { Pool } from "pg";

import { getServerEnv } from "@/lib/server/env";

let pool: Pool | null = null;

export function getDbPool() {
  const databaseUrl = getServerEnv("DATABASE_URL");
  if (!databaseUrl) {
    return null;
  }

  if (!pool) {
    pool = new Pool({
      connectionString: databaseUrl,
    });
  }

  return pool;
}
