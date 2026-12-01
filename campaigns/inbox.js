import { pool } from "./db.js";
import { syncInbox } from "./mail.js";

try {
  await syncInbox();
} catch (error) {
  console.error("Campaign inbox sync failed:", error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
