import fs from "fs";
import path from "path";
import bcrypt from "bcryptjs";
import mysql, { type ResultSetHeader, type RowDataPacket } from "mysql2/promise";

// Read .env manually if present (without overriding explicit env vars)
const envPath = path.resolve(process.cwd(), ".env");
if (fs.existsSync(envPath)) {
  const envContent = fs.readFileSync(envPath, "utf-8");
  for (const line of envContent.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx > 0) {
      const k = trimmed.substring(0, eqIdx).trim();
      const v = trimmed.substring(eqIdx + 1).trim();
      if (!process.env[k]) {
        process.env[k] = v;
      }
    }
  }
}

async function main() {
  if (
    process.env.ALLOW_ADMIN_RESET !== "1" ||
    !process.argv.includes("--confirm-demote-all-admins")
  ) {
    console.error(
      "Refusing to run destructive admin reset. Set ALLOW_ADMIN_RESET=1 and pass --confirm-demote-all-admins.",
    );
    process.exit(1);
  }

  const adminPhone = (process.env.ADMIN_PHONE || "").trim();
  const adminName = (process.env.ADMIN_NAME || "").trim();
  const rawPassword = process.env.ADMIN_PASSWORD || "";

  if (!adminPhone || !adminName || rawPassword.length < 12) {
    console.error(
      "Required env vars: ADMIN_PHONE, ADMIN_NAME, and ADMIN_PASSWORD (minimum 12 characters).",
    );
    process.exit(1);
  }

  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) {
    console.error("DATABASE_URL is not set in environment or .env file.");
    process.exit(1);
  }

  const connection = await mysql.createConnection(dbUrl);
  try {
    // 1. Demote all existing admin users in `users` (Google OAuth) table to 'user'
    const [resUsers] = await connection.execute<ResultSetHeader>(
      "UPDATE `users` SET `role` = 'user' WHERE `role` = 'admin'",
    );
    console.log(`OAuth users demoted: ${resUsers.affectedRows}`);

    // 2. Demote all existing admin users in `local_users` table to 'user'
    const [resLocal] = await connection.execute<ResultSetHeader>(
      "UPDATE `local_users` SET `role` = 'user' WHERE `role` = 'admin'",
    );
    console.log(`Local users demoted: ${resLocal.affectedRows}`);

    // 3. Hash admin password
    const hashedPassword = await bcrypt.hash(rawPassword, 12);

    // 4. Upsert sole admin by phone
    const [existing] = await connection.execute<RowDataPacket[]>(
      "SELECT `id` FROM `local_users` WHERE `phone` = ? LIMIT 1",
      [adminPhone],
    );

    if (existing.length > 0) {
      const userId = existing[0].id as number;
      await connection.execute(
        "UPDATE `local_users` SET `name` = ?, `password` = ?, `role` = 'admin', `plan` = 'ultra' WHERE `id` = ?",
        [adminName, hashedPassword, userId],
      );
      console.log(`Updated existing user ID ${userId} to sole admin.`);
    } else {
      const [insertRes] = await connection.execute<ResultSetHeader>(
        "INSERT INTO `local_users` (`name`, `phone`, `password`, `role`, `plan`) VALUES (?, ?, ?, 'admin', 'ultra')",
        [adminName, adminPhone, hashedPassword],
      );
      console.log(`Created new sole admin user ID ${insertRes.insertId}.`);
    }

    // 5. Verify counts only (never log phone/email PII)
    const [allAdminsOAuth] = await connection.execute<RowDataPacket[]>(
      "SELECT `id` FROM `users` WHERE `role` = 'admin'",
    );
    const [allAdminsLocal] = await connection.execute<RowDataPacket[]>(
      "SELECT `id` FROM `local_users` WHERE `role` = 'admin'",
    );

    console.log("OAuth Admins Count:", allAdminsOAuth.length);
    console.log("Local Admins Count:", allAdminsLocal.length);
  } finally {
    await connection.end();
  }
}

main().catch((err: unknown) => {
  console.error("Admin reset failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
