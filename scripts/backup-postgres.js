import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const { BACKUP_DATABASE_URL: source, ...environment } = process.env;

function runPostgresTool(command, args, env = environment) {
  const result = spawnSync(command, args, { env, stdio: ["ignore", "ignore", "inherit"] });
  if (result.error?.code === "ENOENT") {
    throw new Error(`Instala el cliente PostgreSQL y agrega ${command} al PATH.`);
  }
  if (result.error || result.status !== 0) {
    throw new Error(`${command} no pudo completar el respaldo.`);
  }
}

function backupPostgres() {
  const connection = URL.canParse(source ?? "") ? new URL(source) : null;
  if (!connection || !["postgres:", "postgresql:"].includes(connection.protocol)
      || !connection.hostname || connection.pathname.length < 2) {
    throw new Error("Configura BACKUP_DATABASE_URL con la conexión PostgreSQL de la base que quieres respaldar.");
  }

  const password = connection.searchParams.get("password") ?? decodeURIComponent(connection.password);
  connection.password = "";
  if (connection.searchParams.has("password")) connection.searchParams.delete("password");

  const directory = fileURLToPath(new URL("../backups/", import.meta.url));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const archive = join(directory, `fenix-${timestamp}-${randomBytes(4).toString("hex")}.dump`);
  const pendingArchive = `${archive}.partial`;
  try {
    runPostgresTool("pg_dump", [
      "--dbname", connection.href, "--format=custom", "--no-password", "--file", pendingArchive,
    ], {
      ...environment,
      PGPASSWORD: password || environment.PGPASSWORD,
    });
    runPostgresTool("pg_restore", ["--list", pendingArchive]);
    renameSync(pendingArchive, archive);
    console.log(`Respaldo creado: ${archive}`);
  } finally {
    rmSync(pendingArchive, { force: true });
  }
}

try {
  backupPostgres();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
