import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import ExcelJS from "exceljs";
import { openDatabase } from "./db.js";
import { decryptSessionPassword, encryptSessionPassword, hashPassword, hashToken, verifyPassword } from "./security.js";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ORDER_STATES = ["Pendiente", "En camino", "Entregado", "Cancelado"];

const ORIGENES_PERMITIDOS = new Set([
  "http://localhost:3000",
  "https://flick-vest-broadness.ngrok-free.dev",
  "https://fenix-sad6.onrender.com",
]);

function peruMonthRange(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month ?? "")) return null;
  const [year, monthNumber] = month.split("-").map(Number);
  if (year < 1900) return null;
  const nextYear = monthNumber === 12 ? year + 1 : year;
  const nextMonth = monthNumber === 12 ? 1 : monthNumber + 1;
  return {
    start: new Date(Date.UTC(year, monthNumber - 1, 1, 5)).toISOString(),
    end: new Date(Date.UTC(nextYear, nextMonth - 1, 1, 5)).toISOString(),
  };
}

function peruDayBoundary(value, nextDay = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? "")) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) return null;
  date.setUTCHours(5);
  if (nextDay) date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString();
}

function peruTodayRange() {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Lima",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  return { start: peruDayBoundary(today), end: peruDayBoundary(today, true) };
}

function currentPeruMonth(date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Lima",
    year: "numeric",
    month: "2-digit",
  }).format(date);
}

function toCents(value) {
  return Math.round(Number(value) * 100);
}

function fromCents(value) {
  return value / 100;
}

function validatePasswordConfirmation(password, confirmation) {
  if (typeof password !== "string" || password.length < 5 || password.length > 128) {
    return "La nueva contraseña debe tener entre 5 y 128 caracteres.";
  }
  if (password !== confirmation) return "Las contraseñas no coinciden.";
  return null;
}

async function countOrders(db, riderId, start, end) {
  const result = await db.get(
    "SELECT COUNT(*) AS total FROM orders WHERE rider_id = ? AND created_at >= ? AND created_at < ?",
    [riderId, start, end],
  );
  return Number(result.total);
}

async function deliveredTotals(db, riderId, start, end) {
  const rows = await db.all(`
    SELECT fee FROM orders
    WHERE rider_id = ? AND status = 'Entregado' AND delivered_at IS NOT NULL
      AND delivered_at >= ? AND delivered_at < ?
  `, [riderId, start, end]);

  const companyCents = rows.reduce(
    (sum, row) => sum + Math.round(toCents(row.fee) * 0.2), 0,
  );
  return {
    deliveredOrders: rows.length,
    companyCommission: fromCents(companyCents),
    riderEarnings: fromCents(rows.reduce(
      (sum, row) => sum + toCents(row.fee) - Math.round(toCents(row.fee) * 0.2), 0,
    )),
  };
}

function addDeliveredOrder(totals, order) {
  const fee = toCents(order.fee);
  const commission = Math.round(fee * 0.2);
  const riderShare = fee - commission;
  totals.earnings += riderShare;
  if (order.payment_method === "Efectivo") totals.accrued += commission;
  if (order.payment_method === "Yape") totals.yape += riderShare;
  return totals;
}

function settlement(totals) {
  const net = totals.yape + totals.paid - totals.accrued;
  return {
    earningsTotal: fromCents(totals.earnings),
    companyOwesRider: fromCents(totals.yape),
    accrued: fromCents(totals.accrued),
    paid: fromCents(totals.paid),
    due: fromCents(Math.max(0, -net)),
    net: fromCents(net),
  };
}

async function companyBalance(db, riderId) {
  const [delivered, paid] = await Promise.all([
    db.all(`
      SELECT fee, payment_method FROM orders
      WHERE rider_id = ? AND status = 'Entregado'
        AND delivered_at IS NOT NULL
    `, [riderId]),
    db.get(
      "SELECT COALESCE(SUM(amount), 0) AS total FROM rider_payments WHERE rider_id = ?",
      [riderId],
    ),
  ]);

  return settlement(delivered.reduce(addDeliveredOrder, {
    earnings: 0, accrued: 0, yape: 0, paid: toCents(paid.total),
  }));
}

async function riderSummary(db, riderId, month) {
  const monthRange = peruMonthRange(month);
  if (!monthRange) return { error: "Selecciona un mes válido (AAAA-MM)." };

  const todayRange = peruTodayRange();
  const [ordersToday, ordersMonth, deliveredToday, deliveredMonth, balance] =
    await Promise.all([
      countOrders(db, riderId, todayRange.start, todayRange.end),
      countOrders(db, riderId, monthRange.start, monthRange.end),
      deliveredTotals(db, riderId, todayRange.start, todayRange.end),
      deliveredTotals(db, riderId, monthRange.start, monthRange.end),
      companyBalance(db, riderId),
    ]);

  return {
    month,
    ordersToday,
    ordersMonth,
    deliveredToday: deliveredToday.deliveredOrders,
    deliveredMonth: deliveredMonth.deliveredOrders,
    earningsTotal: balance.earningsTotal,
    companyOwesRider: balance.companyOwesRider,
    companyToday: deliveredToday.companyCommission,
    companyMonth: deliveredMonth.companyCommission,
    companyAccrued: balance.accrued,
    companyPaid: balance.paid,
    companyDue: balance.due,
    netCompanyBalance: balance.net,
  };
}

function peruDate(value) {
  if (!value) return "";
  return new Intl.DateTimeFormat("es-PE", {
    timeZone: "America/Lima",
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date(value));
}

function safeFilenamePart(value) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "").slice(0, 40) || "Motorizado";
}

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    name: user.name,
    role: user.role,
    active: Boolean(user.active),
    created_at: user.created_at,
  };
}

async function orderById(db, id, user) {
  const order = await db.get(`
    SELECT o.*, u.name AS rider_name, u.role AS rider_role
    FROM orders o JOIN users u ON u.id = o.rider_id
    WHERE o.id = ? ${user.role === "rider" ? "AND o.rider_id = ?" : ""}
  `, user.role === "rider" ? [id, user.id] : [id]);
  return order;
}

function findOrderAssignee(db, riderId, adminId, currentAssigneeId = null) {
  return db.get(`
    SELECT id FROM users
    WHERE id = ? AND (id = ? OR (active = TRUE AND (role = 'rider' OR id = ?)))
  `, [riderId, currentAssigneeId, adminId]);
}

function validateOrder(body, requireRider) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return "Completa los datos del pedido.";
  }
  const pickupPhone = body.pickupPhone ?? body.customerPhone;
  const deliveryPhone = body.deliveryPhone ?? body.customerPhone;
  const required = ["customerName", "pickupAddress", "deliveryAddress"];

  for (const field of required) {
    if (typeof body[field] !== "string" || !body[field].trim()) {
      return `Completa el campo ${field}.`;
    }
  }
  if (typeof pickupPhone !== "string" || !pickupPhone.trim() ||
      typeof deliveryPhone !== "string" || !deliveryPhone.trim()) {
    return "Completa los teléfonos de compra/recojo y entrega.";
  }
  if (body.customerName.length > 120 || pickupPhone.length > 30 || deliveryPhone.length > 30 ||
      body.pickupAddress.length > 300 || body.deliveryAddress.length > 300 ||
      (body.reference ?? "").length > 300 || (body.description ?? "").length > 1000) {
    return "Uno o más campos superan el límite permitido.";
  }
  if (body.receiptType !== undefined && !["", "Boleta", "Factura"].includes(body.receiptType)) {
    return "Selecciona un comprobante válido.";
  }
  if (body.reference !== undefined && typeof body.reference !== "string") {
    return "La referencia debe ser un texto válido.";
  }
  if (body.description !== undefined && typeof body.description !== "string") {
    return "La descripción debe ser un texto válido.";
  }
  if (body.fee === undefined || String(body.fee).trim() === "") return "Ingresa una tarifa válida.";
  const fee = Number(body.fee);
  if (!Number.isFinite(fee) || fee < 0 || fee > 100000) return "Ingresa una tarifa válida.";
  if (requireRider && typeof body.riderId !== "number" && typeof body.riderId !== "string") {
    return "Selecciona un motorizado responsable.";
  }
  return null;
}

async function buildReport(db, user, month, requestedRiderId) {
  const range = peruMonthRange(month);
  if (!range) return { error: "Selecciona un mes válido (AAAA-MM)." };

  let riderId = null;
  let riderName = "General";
  if (user.role === "rider" || String(requestedRiderId) === String(user.id)) {
    riderId = user.id;
    riderName = user.name;
  } else if (requestedRiderId) {
    const rider = await db.get(
      "SELECT id, name FROM users WHERE id = ? AND role = 'rider'",
      [requestedRiderId],
    );
    if (!rider) return { error: "El motorizado seleccionado no existe." };
    riderId = rider.id;
    riderName = rider.name;
  }

  const rows = await db.all(`
    SELECT o.code, o.created_at, o.customer_name, o.pickup_address, o.delivery_address,
           u.name AS rider_name, o.status, o.fee
    FROM orders o JOIN users u ON u.id = o.rider_id
    WHERE o.created_at >= ? AND o.created_at < ?
      ${riderId === null ? "" : "AND o.rider_id = ?"}
    ORDER BY o.created_at ASC, o.id ASC
  `, riderId === null ? [range.start, range.end] : [range.start, range.end, riderId]);
  if (!rows.length) return { empty: true };

  const counts = Object.fromEntries(ORDER_STATES.map((state) => [
    state,
    rows.filter((row) => row.status === state).length,
  ]));

  const workbook = new ExcelJS.Workbook();
  const pedidos = workbook.addWorksheet("Pedidos");
  pedidos.columns = [
    { header: "Código", key: "code", width: 22 },
    { header: "Fecha", key: "date", width: 21 },
    { header: "Cliente", key: "customer", width: 26 },
    { header: "Recojo", key: "pickup", width: 38 },
    { header: "Entrega", key: "delivery", width: 38 },
    { header: "Motorizado", key: "rider", width: 24 },
    { header: "Estado", key: "status", width: 16 },
    { header: "Tarifa (S/)", key: "fee", width: 15 },
  ];
  pedidos.addRows(rows.map((row) => ({
    code: row.code,
    date: peruDate(row.created_at),
    customer: row.customer_name,
    pickup: row.pickup_address,
    delivery: row.delivery_address,
    rider: row.rider_name,
    status: row.status,
    fee: row.fee,
  })));

  const resumenSheet = workbook.addWorksheet("Resumen");
  resumenSheet.columns = [
    { header: "Concepto", key: "concept", width: 42 },
    { header: "Cantidad", key: "count", width: 16 },
    { header: "Tarifa entregada (S/)", key: "deliveredFee", width: 25 },
  ];
  resumenSheet.addRows([
    { concept: "Total de pedidos registrados", count: rows.length },
    ...ORDER_STATES.map((status) => ({ concept: status, count: counts[status] })),
    {
      concept: "Suma de tarifas de pedidos entregados",
      deliveredFee: rows
        .filter((row) => row.status === "Entregado")
        .reduce((sum, row) => sum + row.fee, 0),
    },
  ]);
  for (const sheet of [pedidos, resumenSheet]) {
    sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF17181A" } };
    sheet.views = [{ state: "frozen", ySplit: 1 }];
  }

  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  return { buffer, filename: `FENIX_Pedidos_${safeFilenamePart(riderName)}_${month}.xlsx` };
}

export function createApp({ db } = {}) {
  if (!db) throw new Error("Se requiere una conexión de base de datos inicializada.");
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "32kb" }));

  app.use((req, res, next) => {
    const origin = req.get("origin");
    if (
      ["POST", "PATCH", "DELETE"].includes(req.method) &&
      origin &&
      !ORIGENES_PERMITIDOS.has(origin)
    ) {
      return res.status(403).json({ error: "Origen de solicitud no permitido." });
    }
    next();
  });

  app.use(async (req, res, next) => {
    const token = req.cookies?.fenix_session ??
      req.headers.cookie?.match(/(?:^|;\s*)fenix_session=([^;]+)/)?.[1];
    if (!token) return next();

    const sessionToken = decodeURIComponent(token);
    const tokenHash = hashToken(sessionToken);
    const session = await db.get(`
      SELECT s.expires_at, u.id, u.username, u.name, u.role, u.active, u.created_at
      FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
    `, [tokenHash]);

    if (!session || session.expires_at <= Date.now() || !session.active) {
      await db.run("DELETE FROM sessions WHERE token_hash = ?", [tokenHash]);
      return next();
    }
    req.user = session;
    req.sessionTokenHash = tokenHash;
    req.sessionToken = sessionToken;
    next();
  });

  const requireAuth = (req, res, next) => req.user
    ? next()
    : res.status(401).json({ error: "Inicia sesión para continuar." });

  const requireAdmin = (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: "Inicia sesión para continuar." });
    if (req.user.role !== "admin") {
      return res.status(403).json({ error: "No tienes permiso para esta acción." });
    }
    next();
  };

  app.post("/api/login", async (req, res, next) => {
    try {
      const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
      const password = typeof req.body?.password === "string" ? req.body.password : "";
      const user = await db.get("SELECT * FROM users WHERE LOWER(username) = LOWER(?)", [username]);

      if (!user || !user.active || !(await verifyPassword(password, user.password_hash))) {
        return res.status(401).json({ error: "Usuario o contraseña incorrectos." });
      }

      const token = randomBytes(32).toString("base64url");
      const expiry = Date.now() + SESSION_TTL_MS;
      await db.run(
        "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
        [hashToken(token), user.id, expiry],
      );
      res.cookie("fenix_session", token, {
        httpOnly: true,
        sameSite: "strict",
        secure: process.env.COOKIE_SECURE === undefined
          ? process.env.NODE_ENV === "production"
          : process.env.COOKIE_SECURE === "true",
        maxAge: SESSION_TTL_MS,
        path: "/",
      });
      res.json({ user: publicUser(user) });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/logout", async (req, res) => {
    const token = req.headers.cookie?.match(/(?:^|;\s*)fenix_session=([^;]+)/)?.[1];
    if (token) {
      await db.run("DELETE FROM sessions WHERE token_hash = ?", [hashToken(decodeURIComponent(token))]);
    }
    res.clearCookie("fenix_session", { httpOnly: true, sameSite: "strict", path: "/" });
    res.json({ ok: true });
  });

  app.get("/api/me", requireAuth, (req, res) => res.json({ user: publicUser(req.user) }));

  app.patch("/api/account/password", requireAdmin, async (req, res, next) => {
    try {
      const currentPassword = req.body?.currentPassword;
      if (typeof currentPassword !== "string" || !currentPassword) {
        return res.status(400).json({ error: "Ingresa tu contraseña actual." });
      }
      const issue = validatePasswordConfirmation(req.body?.newPassword, req.body?.confirmPassword);
      if (issue) return res.status(400).json({ error: issue });

      const admin = await db.get(
        "SELECT password_hash FROM users WHERE id = ? AND role = 'admin'", [req.user.id],
      );
      if (!admin || !(await verifyPassword(currentPassword, admin.password_hash))) {
        return res.status(400).json({ error: "La contraseña actual es incorrecta." });
      }
      await db.run("UPDATE users SET password_hash = ? WHERE id = ? AND role = 'admin'",
        [await hashPassword(req.body.newPassword), req.user.id]);
      await db.run("DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?",
        [req.user.id, req.sessionTokenHash]);
      res.json({ message: "Tu contraseña se actualizó correctamente." });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/riders", requireAdmin, async (req, res) => {
    const passwordSession = req.query.includeAssignedPasswords === "true" ? req.sessionTokenHash : null;
    if (passwordSession) res.set("Cache-Control", "no-store");
    const riders = await db.all(`
      SELECT id, username, name, active, created_at,
        CASE WHEN password_session_hash = ? THEN session_password END AS session_password
      FROM users WHERE role = 'rider' ORDER BY name
    `, [passwordSession]);
    const payments = await db.all("SELECT rider_id, amount FROM rider_payments");
    const commissionOrders = await db.all(`
      SELECT rider_id, fee, payment_method FROM orders
      WHERE status = 'Entregado' AND delivered_at IS NOT NULL
    `);
    const balances = new Map(riders.map((rider) => [
      String(rider.id), { earnings: 0, accrued: 0, yape: 0, paid: 0 },
    ]));
    for (const order of commissionOrders) {
      const balance = balances.get(String(order.rider_id));
      if (balance) addDeliveredOrder(balance, order);
    }
    for (const payment of payments) {
      const balance = balances.get(String(payment.rider_id));
      if (balance) balance.paid += toCents(payment.amount);
    }
    const result = riders.map(({ session_password, ...rider }) => {
      const balance = settlement(balances.get(String(rider.id)));
      return {
        ...rider,
        active: Boolean(rider.active),
        company_accrued: balance.accrued,
        company_paid: balance.paid,
        company_due: balance.due,
        net_company_balance: balance.net,
        ...(session_password ? { assignedPassword: decryptSessionPassword(session_password, req.sessionToken) } : {}),
      };
    });
    res.json({ riders: result });
  });

  app.get("/api/summary", requireAuth, async (req, res) => {
    const summary = await riderSummary(db, req.user.id, req.query.month);
    if (summary.error) return res.status(400).json({ error: summary.error });
    res.json({ summary });
  });

  app.get("/api/riders/:id/payments", requireAdmin, async (req, res) => {
    const rider = await db.get("SELECT id FROM users WHERE id = ? AND role = 'rider'", [req.params.id]);
    if (!rider) return res.status(404).json({ error: "No se encontró el motorizado." });
    const payments = await db.all(`
      SELECT p.id, p.amount, p.note, p.paid_at, u.name AS recorded_by
      FROM rider_payments p JOIN users u ON u.id = p.created_by
      WHERE p.rider_id = ?
      ORDER BY p.paid_at DESC, p.id DESC
      LIMIT 30
    `, [rider.id]);
    res.json({ payments });
  });

  app.post("/api/riders/:id/payments", requireAdmin, async (req, res) => {
    const rider = await db.get("SELECT id FROM users WHERE id = ? AND role = 'rider'", [req.params.id]);
    if (!rider) return res.status(404).json({ error: "No se encontró el motorizado." });

    const amount = Number(req.body?.amount);
    const amountCents = toCents(amount);
    if (!Number.isFinite(amount) || amountCents <= 0 || Math.abs(amount * 100 - amountCents) > 1e-8) {
      return res.status(400).json({ error: "Ingresa un abono válido en soles con hasta dos decimales." });
    }
    const note = req.body?.note ?? "";
    if (typeof note !== "string" || note.length > 300) {
      return res.status(400).json({ error: "La nota debe tener como máximo 300 caracteres." });
    }
    const balance = await companyBalance(db, rider.id);
    if (amountCents > toCents(balance.due)) {
      return res.status(400).json({ error: `El abono supera el saldo pendiente de S/ ${balance.due.toFixed(2)}.` });
    }
    const paidAt = new Date().toISOString();
    const result = await db.run(`
      INSERT INTO rider_payments (rider_id, amount, note, paid_at, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?) RETURNING id
    `, [rider.id, fromCents(amountCents), note.trim(), paidAt, req.user.id, paidAt]);
    const payment = await db.get(`
      SELECT p.id, p.amount, p.note, p.paid_at, u.name AS recorded_by
      FROM rider_payments p JOIN users u ON u.id = p.created_by
      WHERE p.id = ?
    `, [result.lastInsertRowid]);
    res.status(201).json({ payment });
  });

  app.post("/api/riders", requireAdmin, async (req, res, next) => {
    try {
      if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
        return res.status(400).json({ error: "Completa los datos de la cuenta." });
      }
      const { username, name, password } = req.body;
      if (typeof username !== "string" || !/^[a-zA-Z0-9._-]{3,40}$/.test(username.trim())) {
        return res.status(400).json({ error: "El usuario debe tener entre 3 y 40 caracteres (letras, números, punto, guion o guion bajo)." });
      }
      if (typeof name !== "string" || !name.trim() || name.trim().length > 120) {
        return res.status(400).json({ error: "Ingresa un nombre válido." });
      }
      if (typeof password !== "string" || password.length < 12 || password.length > 128) {
        return res.status(400).json({ error: "La contraseña debe tener entre 12 y 128 caracteres." });
      }
      const result = await db.run(`
        INSERT INTO users (username, name, password_hash, role, created_at, session_password, password_session_hash)
        VALUES (?, ?, ?, 'rider', ?, ?, ?) RETURNING id
      `, [
        username.trim(), name.trim(), await hashPassword(password), new Date().toISOString(),
        encryptSessionPassword(password, req.sessionToken), req.sessionTokenHash,
      ]);
      const rider = await db.get(
        "SELECT id, username, name, active, created_at FROM users WHERE id = ?",
        [result.lastInsertRowid],
      );
      res.status(201).json({ rider });
    } catch (error) {
      if (["SQLITE_CONSTRAINT_UNIQUE", "23505"].includes(error.code)) {
        return res.status(409).json({ error: "Ese nombre de usuario ya está registrado." });
      }
      next(error);
    }
  });

  app.patch("/api/riders/:id/password", requireAdmin, async (req, res, next) => {
    try {
      const issue = validatePasswordConfirmation(req.body?.newPassword, req.body?.confirmPassword);
      if (issue) return res.status(400).json({ error: issue });
      const rider = await db.get(
        "SELECT id FROM users WHERE id = ? AND role = 'rider'", [req.params.id],
      );
      if (!rider) return res.status(404).json({ error: "No se encontró el motorizado." });
      const password = req.body.newPassword;
      await db.run(`
        UPDATE users SET password_hash = ?, session_password = ?, password_session_hash = ?
        WHERE id = ? AND role = 'rider'
      `, [await hashPassword(password), encryptSessionPassword(password, req.sessionToken), req.sessionTokenHash, rider.id]);
      await db.run("DELETE FROM sessions WHERE user_id = ?", [req.params.id]);
      res.json({ message: "La contraseña del motorizado se actualizó y sus sesiones se cerraron." });
    } catch (error) {
      next(error);
    }
  });

  app.delete("/api/riders/:id", requireAdmin, async (req, res, next) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647) {
      return res.status(400).json({ error: "El identificador del motorizado no es válido." });
    }
    const historyError = "No se puede eliminar esta cuenta porque tiene pedidos o abonos asociados. Su historial debe conservarse.";
    try {
      const rider = await db.get("SELECT id FROM users WHERE id = ? AND role = 'rider'", [id]);
      if (!rider) return res.status(404).json({ error: "No se encontró el motorizado." });
      const result = await db.run(`
        DELETE FROM users WHERE id = ? AND role = 'rider'
          AND NOT EXISTS (SELECT 1 FROM orders WHERE rider_id = users.id)
          AND NOT EXISTS (SELECT 1 FROM rider_payments WHERE rider_id = users.id OR created_by = users.id)
      `, [id]);
      if (!result.changes) return res.status(409).json({ error: historyError });
      res.json({ message: "Cuenta de motorizado eliminada." });
    } catch (error) {
      if (["SQLITE_CONSTRAINT_FOREIGNKEY", "23503"].includes(error.code)) {
        return res.status(409).json({ error: historyError });
      }
      next(error);
    }
  });

  app.patch("/api/riders/:id/active", requireAdmin, async (req, res) => {
    const active = req.body?.active;
    if (typeof active !== "boolean") {
      return res.status(400).json({ error: "Indica si la cuenta debe estar activa." });
    }
    const result = await db.run(
      "UPDATE users SET active = ? WHERE id = ? AND role = 'rider'", [active, req.params.id],
    );
    if (!result.changes) return res.status(404).json({ error: "No se encontró el motorizado." });
    if (!active) await db.run("DELETE FROM sessions WHERE user_id = ?", [req.params.id]);
    res.json({ ok: true });
  });

  app.get("/api/orders", requireAuth, async (req, res) => {
    const clauses = [];
    const params = [];
    if (req.user.role === "rider") {
      clauses.push("o.rider_id = ?");
      params.push(req.user.id);
    }
    if (req.query.q) {
      clauses.push("(o.code LIKE ? OR o.customer_name LIKE ?)");
      params.push(`%${req.query.q}%`, `%${req.query.q}%`);
    }
    if (ORDER_STATES.includes(req.query.status)) {
      clauses.push("o.status = ?");
      params.push(req.query.status);
    }
    if (req.query.from) {
      const start = peruDayBoundary(req.query.from);
      if (!start) return res.status(400).json({ error: "La fecha inicial no es válida." });
      clauses.push("o.created_at >= ?");
      params.push(start);
    }
    if (req.query.to) {
      const end = peruDayBoundary(req.query.to, true);
      if (!end) return res.status(400).json({ error: "La fecha final no es válida." });
      clauses.push("o.created_at < ?");
      params.push(end);
    }
    if (req.user.role === "admin" && req.query.riderId) {
      clauses.push("o.rider_id = ?");
      params.push(req.query.riderId);
    }
    const orders = await db.all(`
      SELECT o.*, u.name AS rider_name, u.role AS rider_role
      FROM orders o JOIN users u ON u.id = o.rider_id
      ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
      ORDER BY o.created_at DESC, o.id DESC
    `, params);
    res.json({ orders });
  });

  app.post("/api/orders", requireAdmin, async (req, res) => {
    const issue = validateOrder(req.body, true);
    if (issue) return res.status(400).json({ error: issue });
    const riderId = Number(req.body.riderId);
    const rider = await findOrderAssignee(db, riderId, req.user.id);
    if (!rider) {
      return res.status(400).json({ error: "El motorizado seleccionado no existe o está desactivado." });
    }
    const createdAt = new Date();
    const now = createdAt.toISOString();
    const monthKey = currentPeruMonth(createdAt);
    const sequence = await db.get(`
      INSERT INTO order_code_sequences (month_key, last_sequence) VALUES (?, 1)
      ON CONFLICT(month_key) DO UPDATE SET last_sequence = order_code_sequences.last_sequence + 1
      RETURNING last_sequence
    `, [monthKey]);
    const code = `FX-${String(sequence.last_sequence).padStart(2, "0")}`;
    const result = await db.run(`
      INSERT INTO orders (code, customer_name, customer_phone, pickup_address, delivery_address,
        reference, description, fee, rider_id, created_at, pickup_phone, delivery_phone, receipt_type)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING id
    `, [
      code, req.body.customerName.trim(), (req.body.deliveryPhone ?? req.body.customerPhone).trim(),
      req.body.pickupAddress.trim(), req.body.deliveryAddress.trim(),
      (req.body.reference ?? "").trim(), (req.body.description ?? "").trim(),
      Number(req.body.fee), riderId, now, (req.body.pickupPhone ?? req.body.customerPhone).trim(),
      (req.body.deliveryPhone ?? req.body.customerPhone).trim(), req.body.receiptType ?? "",
    ]);
    res.status(201).json({ order: await orderById(db, result.lastInsertRowid, req.user) });
  });

  app.get("/api/orders/:id", requireAuth, async (req, res) => {
    const order = await orderById(db, req.params.id, req.user);
    if (!order) return res.status(404).json({ error: "No se encontró el pedido." });
    res.json({ order });
  });

  app.patch("/api/orders/:id", requireAdmin, async (req, res) => {
    const existing = await orderById(db, req.params.id, req.user);
    if (!existing) return res.status(404).json({ error: "No se encontró el pedido." });
    const issue = validateOrder(req.body, true);
    if (issue) return res.status(400).json({ error: issue });
    if (!ORDER_STATES.includes(req.body.status)) {
      return res.status(400).json({ error: "Selecciona un estado válido." });
    }
    if (req.body.status === "Entregado" && !["Yape", "Efectivo"].includes(req.body.paymentMethod)) {
      return res.status(400).json({ error: "Selecciona si el cliente pagó por Yape o en Efectivo." });
    }
    const riderId = Number(req.body.riderId);
    if (!Number.isSafeInteger(riderId) || riderId < 1) {
      return res.status(400).json({ error: "Selecciona un motorizado responsable válido." });
    }
    const rider = await findOrderAssignee(db, riderId, req.user.id, existing.rider_id);
    if (!rider) {
      return res.status(400).json({ error: "El motorizado seleccionado no existe o está desactivado." });
    }

    const status = req.body.status;
    const paymentMethod = status === "Entregado" ? req.body.paymentMethod : null;
    const deliveredAt = status === "Entregado"
      ? existing.status === "Entregado" && existing.delivered_at
        ? existing.delivered_at
        : new Date().toISOString()
      : null;

    await db.run(`
      UPDATE orders SET customer_name = ?, customer_phone = ?, pickup_address = ?,
        delivery_address = ?, reference = ?, description = ?, fee = ?, rider_id = ?,
        status = ?, delivered_at = ?, payment_method = ?, pickup_phone = ?,
        delivery_phone = ?, receipt_type = ?
      WHERE id = ?
    `, [
      req.body.customerName.trim(), (req.body.deliveryPhone ?? req.body.customerPhone).trim(),
      req.body.pickupAddress.trim(), req.body.deliveryAddress.trim(),
      (req.body.reference ?? "").trim(), (req.body.description ?? "").trim(),
      Number(req.body.fee), riderId, status, deliveredAt, paymentMethod,
      (req.body.pickupPhone ?? req.body.customerPhone).trim(),
      (req.body.deliveryPhone ?? req.body.customerPhone).trim(),
      req.body.receiptType ?? "", req.params.id,
    ]);
    res.json({ order: await orderById(db, req.params.id, req.user) });
  });

  app.delete("/api/orders/:id", requireAdmin, async (req, res) => {
    const result = await db.run("DELETE FROM orders WHERE id = ?", [req.params.id]);
    if (!result.changes) return res.status(404).json({ error: "No se encontró el pedido." });
    res.json({ ok: true });
  });

  app.patch("/api/orders/:id/assign", requireAdmin, async (req, res) => {
    const riderId = Number(req.body?.riderId);
    const rider = await findOrderAssignee(db, riderId, req.user.id);
    if (!rider) {
      return res.status(400).json({ error: "El motorizado seleccionado no existe o está desactivado." });
    }
    const result = await db.run("UPDATE orders SET rider_id = ? WHERE id = ?", [riderId, req.params.id]);
    if (!result.changes) return res.status(404).json({ error: "No se encontró el pedido." });
    res.json({ order: await orderById(db, req.params.id, req.user) });
  });

  app.patch("/api/orders/:id/status", requireAuth, async (req, res) => {
    if (!ORDER_STATES.includes(req.body?.status)) {
      return res.status(400).json({ error: "Selecciona un estado válido." });
    }
    const existing = await orderById(db, req.params.id, req.user);
    if (!existing) return res.status(404).json({ error: "No se encontró el pedido." });

    let paymentMethod = existing.payment_method;
    if (req.body.status === "Entregado") {
      if (!paymentMethod && !["Yape", "Efectivo"].includes(req.body.paymentMethod)) {
        return res.status(400).json({ error: "Selecciona si el cliente pagó por Yape o en Efectivo." });
      }
      if (paymentMethod && req.body.paymentMethod && req.body.paymentMethod !== paymentMethod) {
        return res.status(400).json({ error: "La forma de pago ya fue registrada y no se puede cambiar." });
      }
      paymentMethod ??= req.body.paymentMethod;
    }
    const deliveredAt = req.body.status === "Entregado" && existing.status !== "Entregado"
      ? new Date().toISOString()
      : existing.delivered_at;
    await db.run("UPDATE orders SET status = ?, delivered_at = ?, payment_method = ? WHERE id = ?",
      [req.body.status, deliveredAt, paymentMethod, req.params.id]);
    res.json({ order: await orderById(db, req.params.id, req.user) });
  });

  app.get("/api/reports/monthly", requireAuth, async (req, res) => {
    const report = await buildReport(db, req.user, req.query.month, req.query.riderId);
    if (report.error) return res.status(400).json({ error: report.error });
    if (report.empty) {
      return res.status(404).json({ error: "No hay pedidos registrados para el mes seleccionado." });
    }
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${report.filename}"`);
    res.send(report.buffer);
  });

  app.use(express.static(path.join(root, "public")));
  app.use((error, req, res, next) => {
    console.error(error);
    if (res.headersSent) return next(error);
    res.status(500).json({ error: "Ocurrió un error interno. Inténtalo nuevamente." });
  });

  return app;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 3000);
  openDatabase().then((db) => {
    const app = createApp({ db });
    const server = app.listen(port, () => {
      console.log(`FENIX Delivery disponible en http://localhost:${port}`);
    });
    const shutdown = () => server.close(async () => {
      await db.close();
      process.exit(0);
    });
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  }).catch((error) => {
    console.error("No se pudo iniciar FENIX Delivery:", error);
    process.exitCode = 1;
  });
}
