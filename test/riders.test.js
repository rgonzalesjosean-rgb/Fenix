import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createApp } from "../src/server.js";
import { hashPassword } from "../src/security.js";

test("administración de motorizados: datos de cuenta, permisos y eliminación con historial protegido", async (t) => {
  // Base efímera: no abre datos del proyecto.
  const connection = new DatabaseSync(":memory:");
  connection.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
    CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL
      REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, rider_id INTEGER NOT NULL REFERENCES users(id),
      fee REAL, status TEXT, payment_method TEXT, delivered_at TEXT, created_at TEXT);
    CREATE TABLE rider_payments (id INTEGER PRIMARY KEY, rider_id INTEGER NOT NULL REFERENCES users(id),
      created_by INTEGER NOT NULL REFERENCES users(id), amount REAL);
  `);
  connection.exec(readFileSync(new URL("../migrations/006_rider_session_passwords.sql", import.meta.url), "utf8"));
  const db = {
    get: (sql, params = []) => connection.prepare(sql).get(...params),
    all: (sql, params = []) => connection.prepare(sql).all(...params),
    run: (sql, params = []) => {
      const result = connection.prepare(sql).run(...params);
      return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) };
    },
  };
  const password = "Prueba-Segura-2026!";
  const hash = await hashPassword(password);
  const addUser = (username, role = "rider") => db.run(
    "INSERT INTO users (username, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)",
    [username, username, hash, role, "2026-12-04T15:00:00Z"],
  ).lastInsertRowid;
  const adminId = addUser("admin-test", "admin");
  const riderId = addUser("motorizado-test");
  const server = createApp({ db }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (url, cookie, options = {}) => fetch(base + url, {
    ...options, headers: { ...(cookie ? { Cookie: cookie } : {}), ...options.headers },
  });
  async function login(username) {
    const response = await request("/api/login", null, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    assert.equal(response.status, 200);
    return response.headers.get("set-cookie").split(";")[0];
  }
  try {
    const adminCookie = await login("admin-test");
    const riderCookie = await login("motorizado-test");
    await t.test("cada rol inicia sesión y el motorizado consulta únicamente su identidad y resumen", async () => {
      for (const [cookie, id, role] of [[adminCookie, adminId, "admin"], [riderCookie, riderId, "rider"]]) {
        const response = await request("/api/me", cookie);
        assert.equal(response.status, 200);
        const { user } = await response.json();
        assert.equal(user.id, id);
        assert.equal(user.role, role);
        assert.equal(user.created_at, "2026-12-04T15:00:00Z");
        assert.equal(user.active, true);
        assert.ok(!Object.hasOwn(user, "password_hash"));
        assert.ok(!Object.hasOwn(user, "password"));
      }
      const identity = await request(`/api/me?id=${adminId}`, riderCookie);
      assert.equal((await identity.json()).user.id, riderId);
      assert.equal((await request("/api/me", null)).status, 401);
      assert.equal((await request("/api/riders", riderCookie)).status, 403);
      const response = await request("/api/summary?month=2026-12", riderCookie);
      assert.equal(response.status, 200);
      assert.equal((await response.json()).summary.companyDue, 0);
    });
    await t.test("solo administradores pueden eliminar y nunca se elimina una cuenta admin", async () => {
      assert.equal((await request(`/api/riders/${riderId}`, null, { method: "DELETE" })).status, 401);
      assert.equal((await request(`/api/riders/${riderId}`, riderCookie, { method: "DELETE" })).status, 403);
      assert.equal((await request(`/api/riders/${adminId}`, adminCookie, { method: "DELETE" })).status, 404);
      assert.ok(db.get("SELECT id FROM users WHERE id = ?", [adminId]));
      for (const id of ["invalido", "0", "-1", "99999999999999999999999"])
        assert.equal((await request(`/api/riders/${id}`, adminCookie, { method: "DELETE" })).status, 400);
    });
    await t.test("crear y listar devuelve los detalles de cuenta sin exponer contraseñas", async () => {
      const response = await request("/api/riders", adminCookie, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "nuevo-motorizado", name: "José Fénix", password }),
      });
      assert.equal(response.status, 201);
      const created = (await response.json()).rider;
      assert.equal(created.username, "nuevo-motorizado");
      assert.equal(created.name, "José Fénix");
      assert.ok(created.created_at);
      const responseList = await request("/api/riders", adminCookie);
      assert.equal(responseList.status, 200);
      const riders = (await responseList.json()).riders;
      assert.ok(riders.some((rider) => rider.id === created.id && rider.company_due === 0));
      for (const rider of [created, ...riders]) {
        assert.ok(!Object.hasOwn(rider, "password_hash"));
        assert.ok(!Object.hasOwn(rider, "password"));
        assert.ok(!Object.hasOwn(rider, "assignedPassword"));
      }
    });
    await t.test("eliminar borra la cuenta sin historial y cierra sus sesiones por cascada", async () => {
      const response = await request(`/api/riders/${riderId}`, adminCookie, { method: "DELETE" });
      assert.equal(response.status, 200);
      assert.equal(db.get("SELECT id FROM users WHERE id = ?", [riderId]), undefined);
      assert.equal(db.get("SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?", [riderId]).count, 0);
      assert.equal((await request("/api/me", riderCookie)).status, 401);
      assert.equal((await request(`/api/riders/${riderId}`, adminCookie, { method: "DELETE" })).status, 404);
    });
    await t.test("pedidos o abonos impiden borrar tanto cuentas activas como desactivadas", async () => {
      for (const reason of ["order", "payment", "recorded-payment"]) {
        const id = addUser("historial-" + reason);
        if (reason === "order") db.run("INSERT INTO orders (rider_id, fee, status) VALUES (?, 10, 'Cancelado')", [id]);
        else if (reason === "payment") db.run("INSERT INTO rider_payments (rider_id, created_by, amount) VALUES (?, ?, 5)", [id, adminId]);
        else {
          db.run("UPDATE users SET active = 0 WHERE id = ?", [id]);
          db.run("INSERT INTO rider_payments (rider_id, created_by, amount) VALUES (?, ?, 5)", [adminId, id]);
        }
        const response = await request(`/api/riders/${id}`, adminCookie, { method: "DELETE" });
        assert.equal(response.status, 409);
        assert.match((await response.json()).error, /historial/);
        assert.ok(db.get("SELECT id FROM users WHERE id = ?", [id]));
      }
      assert.equal(db.get("SELECT COUNT(*) AS count FROM orders").count, 1);
      assert.equal(db.get("SELECT COUNT(*) AS count FROM rider_payments").count, 2);
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    connection.close();
  }
});
