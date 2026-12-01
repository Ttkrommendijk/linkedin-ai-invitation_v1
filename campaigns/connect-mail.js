import { connectMailbox } from "./mail-auth.js";
import { pool } from "./db.js";
try {
  await connectMailbox();
  console.log("Reply mailbox connected.");
} finally {
  await pool.end();
}
