import { openDatabase } from "../src/db.js";
import { hashPassword } from "../src/security.js";

const username = process.env.ADMIN_USERNAME?.trim();
const name = process.env.ADMIN_NAME?.trim() || "Administrador";
const password = process.env.ADMIN_PASSWORD;

if (!username || !/^[a-zA-Z0-9._-]{3,40}$/.test(username) ||
    !password || password.length < 12 || password.length > 128 || name.length > 120) {
  console.error("Configura ADMIN_USERNAME (3-40 caracteres), ADMIN_NAME (opcional) y ADMIN_PASSWORD (mínimo 12 caracteres).");
  process.exit(1);
}

const db = await openDatabase(process.env.DATABASE_PATH);
try {
  const existing = Number((await db.get("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'")).count);
  if (existing > 0) {
    console.error("Ya existe una cuenta de administrador. No se creó otra.");
    process.exitCode = 1;
  } else {
    await db.run(`
      INSERT INTO users (username, name, password_hash, role, created_at)
      VALUES (?, ?, ?, 'admin', ?) RETURNING id
    `, [username, name, await hashPassword(password), new Date().toISOString()]);
    console.log(`Cuenta de administrador "${username}" creada.`);
  }
} catch (error) {
  if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
    console.error("Ese nombre de usuario ya está registrado.");
    process.exitCode = 1;
  } else {
    throw error;
  }
} finally {
  await db.close();
}
