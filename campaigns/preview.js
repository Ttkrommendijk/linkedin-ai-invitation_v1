import { pool } from "./db.js";
import { previewDecision } from "./journey.js";

const [journey,person] = process.argv.slice(2);
const db = await pool.connect();
try {
  await db.query("begin transaction read only");
  console.log(JSON.stringify(await previewDecision(db,journey,person) ?? {action:"wait"}));
} finally {
  await db.query("rollback");
  db.release();
  await pool.end();
}
