import pg from "pg";
export function required(name) {
  const value = process.env[name];
  if (!value) throw Error("Missing setting " + name);
  return value;
}
export const owner = () => required("CRM_OWNER_ID");
if (
  process.env.DATABASE_URL &&
  /^postgres(?:ql)?:/.test(process.env.DATABASE_URL)
) {
  const options = new URL(process.env.DATABASE_URL).searchParams;
  if ([...options.keys()].some((k) => k.toLowerCase().startsWith("ssl")))
    throw Error("Set DB_CA_PEM for TLS; omit SSL overrides from DATABASE_URL");
}
export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 3,
  ssl: {
    rejectUnauthorized: true,
    ...(process.env.DB_CA_PEM
      ? { ca: process.env.DB_CA_PEM.replaceAll("\\n", "\n") }
      : {}),
  },
});
export async function locked(fn) {
  required("DATABASE_URL");
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      "select pg_advisory_xact_lock(hashtext('lef_journey'),hashtext($1))",
      [owner()],
    );
    const binding = await client.query(
      "select 1 from lef_journey.installation where owner_id=$1",
      [owner()],
    );
    if (!binding.rows.length) throw Error("CRM installation owner mismatch");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}
export const rows = async (db, sql, args = []) =>
  (await db.query(sql, args)).rows;
export const one = async (db, sql, args = []) => (await rows(db, sql, args))[0];
