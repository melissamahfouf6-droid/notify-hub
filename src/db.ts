import pg from "pg";
import { schemaSql } from "./schema.js";

export function createPool(databaseUrl: string): pg.Pool {
  return new pg.Pool({ connectionString: databaseUrl, max: 10 });
}

export async function migrate(pool: pg.Pool): Promise<void> {
  await pool.query(schemaSql);
}
