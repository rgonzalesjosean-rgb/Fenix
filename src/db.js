import Database from "better-sqlite3";
import pg from "pg";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { Pool } = pg;
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function migrationFiles(directory) {
  return fs.readdirSync(directory)
    .filter((name) => /^\d+_.+\.sql$/.test(name))
    .sort()
    .map((name) => ({ name, version: Number(name.match(/^(\d+)/)[1]) }));
}

class SqliteDatabase {
  constructor(filename) {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    this.connection = new Database(filename);
    this.connection.pragma("foreign_keys = ON");
    this.connection.pragma("journal_mode = WAL");
  }

  async migrate() {
    const directory = path.join(root, "migrations");
    this.connection.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    )`);
    for (const migration of migrationFiles(directory)) {
      const applied = this.connection.prepare(
        "SELECT 1 FROM schema_migrations WHERE version = ?",
      ).get(migration.version);
      if (!applied) {
        const sql = fs.readFileSync(path.join(directory, migration.name), "utf8");
        this.connection.transaction(() => {
          this.connection.exec(sql);
          this.connection.prepare(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
          ).run(migration.version, new Date().toISOString());
        })();
      }
    }
  }

  async get(sql, params = []) {
    return this.connection.prepare(sql).get(...params);
  }

  async all(sql, params = []) {
    return this.connection.prepare(sql).all(...params);
  }

  async run(sql, params = []) {
    const result = this.connection.prepare(sql).run(...params);
    return { changes: result.changes, lastInsertRowid: result.lastInsertRowid };
  }

  async close() {
    this.connection.close();
  }
}

function postgresPlaceholders(sql) {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
}

class PostgresDatabase {
  constructor(connectionString) {
    this.pool = new Pool({ connectionString });
    this.pool.on("error", (error) => console.error("Error inesperado en el pool de PostgreSQL:", error));
  }

  async migrate() {
    await this.pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL
    )`);
    const directory = path.join(root, "migrations", "postgres");
    for (const migration of migrationFiles(directory)) {
      const client = await this.pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(73821465)");
        const applied = await client.query(
          "SELECT 1 FROM schema_migrations WHERE version = $1",
          [migration.version],
        );
        if (!applied.rowCount) {
          await client.query(fs.readFileSync(path.join(directory, migration.name), "utf8"));
          await client.query(
            "INSERT INTO schema_migrations (version, applied_at) VALUES ($1, NOW())",
            [migration.version],
          );
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }
  }

  async get(sql, params = []) {
    const result = await this.pool.query(postgresPlaceholders(sql), params);
    return result.rows[0];
  }

  async all(sql, params = []) {
    const result = await this.pool.query(postgresPlaceholders(sql), params);
    return result.rows;
  }

  async run(sql, params = []) {
    const result = await this.pool.query(postgresPlaceholders(sql), params);
    return {
      changes: result.rowCount,
      lastInsertRowid: result.rows[0]?.id,
    };
  }

  async close() {
    await this.pool.end();
  }
}

export async function openDatabase(filename = process.env.DATABASE_PATH) {
  const db = process.env.DATABASE_URL
    ? new PostgresDatabase(process.env.DATABASE_URL)
    : new SqliteDatabase(filename || path.join(root, "data", "fenix.sqlite"));
  try {
    await db.migrate();
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}
