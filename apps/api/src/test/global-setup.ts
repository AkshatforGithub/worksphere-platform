import { runMigrations } from "../db/migrate.js";

/** Brings the test database schema up to date once before the suite. */
export default async function setup() {
  const url = process.env.DATABASE_URL_TEST ?? "postgres://worksphere:worksphere@127.0.0.1:5433/worksphere_test";
  await runMigrations(url);
}
