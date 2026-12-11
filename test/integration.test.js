import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { createApp } from "../src/server.js";
import { openDatabase } from "../src/db.js";
import { hashPassword } from "../src/security.js";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "fenix-delivery-test-"));
const db = await openDatabase(path.join(tempDir, "test.sqlite"));
let server;
let baseUrl;
let adminCookie;
let firstRiderCookie;
let secondRiderCookie;
let firstRiderId;
let secondRiderId;
let orderId;
let month;

async function request(url, cookie, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(`${baseUrl}${url}`, { ...options, headers });
  return response;
}

async function login(username, password) {
  const response = await request("/api/login", null, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(response.status, 200);
  return response.headers.get("set-cookie").split(";")[0];
}

async function createOrder(cookie, riderId, customerName, fee) {
  const response = await request("/api/orders", cookie, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      customerName,
      pickupPhone: "987654321",
      deliveryPhone: "912345678",
      pickupAddress: "Av. Recojo 123",
      deliveryAddress: "Jr. Entrega 456",
      receiptType: "Boleta",
      reference: "",
      description: "Paquete de prueba",
      fee,
      ...(riderId ? { riderId } : {}),
    }),
  });
  assert.equal(response.status, 201);
  return (await response.json()).order;
}

before(async () => {
  const password = "Clave-Segura-2026!";
  const passwordHash = await hashPassword(password);
  await db.run("INSERT INTO users (username, name, password_hash, role, created_at) VALUES (?, ?, ?, 'admin', ?)",
    ["admin", "Administradora", passwordHash, new Date().toISOString()]);
  server = createApp({ db }).listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  adminCookie = await login("admin", password);

  const riders = await Promise.all(["Ana Motorizada", "Luis Motorizado"].map(async (name, index) => {
    const response = await request("/api/riders", adminCookie, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: `rider${index + 1}`,
        name,
        password,
      }),
    });
    assert.equal(response.status, 201);
    return (await response.json()).rider;
  }));
  [firstRiderId, secondRiderId] = riders.map((rider) => rider.id);
  firstRiderCookie = await login("rider1", password);
  secondRiderCookie = await login("rider2", password);
  month = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima", year: "numeric", month: "2-digit" })
    .format(new Date());
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await db.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("admin asigna pedidos, el motorizado actualiza estado y el Excel respeta permisos y totales", async () => {
  const assignedOrder = await createOrder(adminCookie, firstRiderId, "Cliente entregado", 12.5);
  orderId = assignedOrder.id;
  assert.equal(assignedOrder.code, "FX-01");
  assert.equal(assignedOrder.rider_id, firstRiderId);
  assert.equal(assignedOrder.status, "Pendiente");
  assert.equal(assignedOrder.pickup_phone, "987654321");
  assert.equal(assignedOrder.delivery_phone, "912345678");
  assert.equal(assignedOrder.receipt_type, "Boleta");

  const deliveryUpdate = await request(`/api/orders/${orderId}/status`, firstRiderCookie, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "Entregado" }),
  });
  assert.equal(deliveryUpdate.status, 400);
  const cashDeliveryUpdate = await request(`/api/orders/${orderId}/status`, firstRiderCookie, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "Entregado", paymentMethod: "Efectivo" }),
  });
  assert.equal(cashDeliveryUpdate.status, 200);
  const deliveredOrder = (await cashDeliveryUpdate.json()).order;
  assert.equal(deliveredOrder.status, "Entregado");
  assert.equal(deliveredOrder.payment_method, "Efectivo");
  assert.ok(deliveredOrder.delivered_at);

  const ownOrder = await createOrder(adminCookie, firstRiderId, "Cliente cancelado", 99);
  assert.equal(ownOrder.code, "FX-02");
  assert.equal(ownOrder.rider_id, firstRiderId);
  const cancelUpdate = await request(`/api/orders/${ownOrder.id}/status`, firstRiderCookie, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "Cancelado" }),
  });
  assert.equal(cancelUpdate.status, 200);

  const firstReport = await request(`/api/reports/monthly?month=${month}`, firstRiderCookie);
  assert.equal(firstReport.status, 200);
  assert.match(firstReport.headers.get("content-disposition"), /FENIX_Pedidos_AnaMotorizada_/);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(await firstReport.arrayBuffer()));
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ["Pedidos", "Resumen"]);
  const pedidos = workbook.getWorksheet("Pedidos");
  assert.equal(pedidos.rowCount, 3);
  assert.deepEqual([pedidos.getRow(2).getCell(7).value, pedidos.getRow(3).getCell(7).value], ["Entregado", "Cancelado"]);
  assert.ok([pedidos.getRow(2).getCell(6).value, pedidos.getRow(3).getCell(6).value]
    .every((name) => name === "Ana Motorizada"));

  const resumen = workbook.getWorksheet("Resumen");
  assert.equal(resumen.getRow(2).getCell(2).value, 2);
  assert.equal(resumen.getRow(5).getCell(2).value, 1);
  assert.equal(resumen.getRow(6).getCell(2).value, 1);
  assert.equal(resumen.getRow(7).getCell(3).value, 12.5);

  const generalReport = await request(`/api/reports/monthly?month=${month}`, adminCookie);
  assert.equal(generalReport.status, 200);
  const generalWorkbook = new ExcelJS.Workbook();
  await generalWorkbook.xlsx.load(Buffer.from(await generalReport.arrayBuffer()));
  assert.equal(generalWorkbook.getWorksheet("Pedidos").rowCount, 3);

  const filteredReport = await request(
    `/api/reports/monthly?month=${month}&riderId=${firstRiderId}`,
    adminCookie,
  );
  assert.equal(filteredReport.status, 200);
  const filteredWorkbook = new ExcelJS.Workbook();
  await filteredWorkbook.xlsx.load(Buffer.from(await filteredReport.arrayBuffer()));
  assert.equal(filteredWorkbook.getWorksheet("Pedidos").rowCount, 3);

  const summaryResponse = await request(`/api/summary?month=${month}`, firstRiderCookie);
  assert.equal(summaryResponse.status, 200);
  const summary = (await summaryResponse.json()).summary;
  assert.equal(summary.ordersMonth, 2);
  assert.equal(summary.deliveredMonth, 1);
  assert.equal(summary.earningsTotal, 10);
  assert.equal(summary.companyMonth, 2.5);
  assert.equal(summary.companyDue, 2.5);
  assert.equal(summary.netCompanyBalance, -2.5);

  const partialPayment = await request(`/api/riders/${firstRiderId}/payments`, adminCookie, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ amount: 1, note: "Abono de prueba" }),
  });
  assert.equal(partialPayment.status, 201);
  assert.equal((await partialPayment.json()).payment.amount, 1);

  const updatedSummaryResponse = await request(`/api/summary?month=${month}`, firstRiderCookie);
  const updatedSummary = (await updatedSummaryResponse.json()).summary;
  assert.equal(updatedSummary.companyDue, 1.5);
  assert.equal(updatedSummary.netCompanyBalance, -1.5);
  const paymentHistory = await request(`/api/riders/${firstRiderId}/payments`, firstRiderCookie);
  assert.equal(paymentHistory.status, 403);

  const inaccessibleOrder = await request(`/api/orders/${orderId}`, secondRiderCookie);
  assert.equal(inaccessibleOrder.status, 404);
  const inaccessibleList = await request("/api/orders", secondRiderCookie);
  assert.deepEqual((await inaccessibleList.json()).orders, []);
  const inaccessibleReport = await request(`/api/reports/monthly?month=${month}`, secondRiderCookie);
  assert.equal(inaccessibleReport.status, 404);

  const reassignment = await request(`/api/orders/${orderId}/assign`, adminCookie, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ riderId: secondRiderId }),
  });
  assert.equal(reassignment.status, 200);
  assert.equal((await reassignment.json()).order.rider_id, secondRiderId);
  assert.equal((await request(`/api/orders/${orderId}`, firstRiderCookie)).status, 404);
  assert.equal((await request(`/api/orders/${orderId}`, secondRiderCookie)).status, 200);
});

test("un motorizado no puede usar el endpoint administrativo de asignación", async () => {
  const response = await request(`/api/orders/${orderId}/assign`, firstRiderCookie, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ riderId: secondRiderId }),
  });
  assert.equal(response.status, 403);
  const orderCreation = await request("/api/orders", firstRiderCookie, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ customerName: "No autorizado" }),
  });
  assert.equal(orderCreation.status, 403);
  const paymentCreation = await request(`/api/riders/${firstRiderId}/payments`, firstRiderCookie, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ amount: 1 }),
  });
  assert.equal(paymentCreation.status, 403);
});

test("solo el administrador puede ver detalles de cuentas de motorizados", async () => {
  const adminResponse = await request("/api/riders", adminCookie);
  assert.equal(adminResponse.status, 200);
  const riders = (await adminResponse.json()).riders;
  assert.equal(riders.length, 2);
  assert.ok(riders.every((rider) => rider.username && rider.name && rider.created_at));
  assert.ok(riders.every((rider) => !Object.hasOwn(rider, "password_hash")));

  const riderResponse = await request("/api/riders", firstRiderCookie);
  assert.equal(riderResponse.status, 403);
});

test("el administrador puede registrar pedidos sin referencia ni descripción", async () => {
  const response = await request("/api/orders", adminCookie, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      customerName: "Pedido sin datos opcionales",
      customerPhone: "987654321",
      pickupAddress: "Av. Recojo 123",
      deliveryAddress: "Jr. Entrega 456",
      fee: 10,
      riderId: firstRiderId,
    }),
  });
  assert.equal(response.status, 201);
  const { order } = await response.json();
  assert.equal(order.reference, "");
  assert.equal(order.description, "");
});

test("el 80% de Yape compensa la comisión de los pedidos en efectivo", async () => {
  const order = await createOrder(adminCookie, secondRiderId, "Cliente Yape", 10);
  const delivery = await request(`/api/orders/${order.id}/status`, secondRiderCookie, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "Entregado", paymentMethod: "Yape" }),
  });
  assert.equal(delivery.status, 200);
  assert.equal((await delivery.json()).order.payment_method, "Yape");
  const changedMethod = await request(`/api/orders/${order.id}/status`, secondRiderCookie, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "Entregado", paymentMethod: "Efectivo" }),
  });
  assert.equal(changedMethod.status, 400);

  const summaryResponse = await request(`/api/summary?month=${month}`, secondRiderCookie);
  const summary = (await summaryResponse.json()).summary;
  assert.equal(summary.earningsTotal, 18);
  assert.equal(summary.companyDue, 0);
  assert.equal(summary.companyOwesRider, 8);
  assert.equal(summary.netCompanyBalance, 5.5);
  const { riders } = await (await request("/api/riders", adminCookie)).json();
  const rider = riders.find(({ id }) => id === secondRiderId);
  assert.equal(rider.company_due, 0);
  assert.equal(rider.net_company_balance, 5.5);

  const payment = await request(`/api/riders/${secondRiderId}/payments`, adminCookie, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ amount: 1 }),
  });
  assert.equal(payment.status, 400);
});

test("solo el administrador puede editar o eliminar pedidos entregados y se recalculan sus saldos", async () => {
  const order = await createOrder(adminCookie, firstRiderId, "Pedido para editar", 20);
  const delivery = await request(`/api/orders/${order.id}/status`, firstRiderCookie, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "Entregado", paymentMethod: "Yape" }),
  });
  assert.equal(delivery.status, 200);

  const forbiddenEdit = await request(`/api/orders/${order.id}`, firstRiderCookie, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(forbiddenEdit.status, 403);
  const forbiddenDelete = await request(`/api/orders/${order.id}`, firstRiderCookie, { method: "DELETE" });
  assert.equal(forbiddenDelete.status, 403);

  const updated = await request(`/api/orders/${order.id}`, adminCookie, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      customerName: "Pedido corregido",
      customerPhone: "987654321",
      pickupAddress: "Recojo corregido",
      deliveryAddress: "Entrega corregida",
      reference: "Nueva referencia",
      description: "Descripción actualizada",
      fee: 30,
      riderId: secondRiderId,
      status: "Entregado",
      paymentMethod: "Efectivo",
    }),
  });
  assert.equal(updated.status, 200);
  const updatedOrder = (await updated.json()).order;
  assert.equal(updatedOrder.customer_name, "Pedido corregido");
  assert.equal(updatedOrder.rider_id, secondRiderId);
  assert.equal(updatedOrder.fee, 30);
  assert.equal(updatedOrder.payment_method, "Efectivo");
  assert.ok(updatedOrder.delivered_at);

  const summaryResponse = await request(`/api/summary?month=${month}`, secondRiderCookie);
  const summary = (await summaryResponse.json()).summary;
  assert.equal(summary.companyDue, 0.5);
  assert.equal(summary.companyOwesRider, 8);
  assert.equal(summary.netCompanyBalance, -0.5);
  const previousRiderSummary = await request(`/api/summary?month=${month}`, firstRiderCookie);
  assert.equal((await previousRiderSummary.json()).summary.companyOwesRider, 0);

  const deleted = await request(`/api/orders/${order.id}`, adminCookie, { method: "DELETE" });
  assert.equal(deleted.status, 200);
  assert.equal((await request(`/api/orders/${order.id}`, adminCookie)).status, 404);
  const afterDelete = await request(`/api/summary?month=${month}`, secondRiderCookie);
  const deletedSummary = (await afterDelete.json()).summary;
  assert.equal(deletedSummary.companyDue, 0);
  assert.equal(deletedSummary.netCompanyBalance, 5.5);
});

test("el Excel informa claramente cuando el mes no tiene pedidos", async () => {
  const response = await request("/api/reports/monthly?month=2001-01", firstRiderCookie);
  assert.equal(response.status, 404);
  assert.match((await response.json()).error, /No hay pedidos/);
});

test("los códigos mensuales cortos siguen siendo consecutivos al registrar pedidos simultáneamente", async () => {
  const orders = await Promise.all([
    createOrder(adminCookie, firstRiderId, "Pedido simultáneo 1", 10),
    createOrder(adminCookie, secondRiderId, "Pedido simultáneo 2", 10),
  ]);
  const numbers = orders.map((order) => Number(order.code.slice(3))).sort((a, b) => a - b);
  assert.match(orders[0].code, /^FX-\d{2,}$/);
  assert.match(orders[1].code, /^FX-\d{2,}$/);
  assert.equal(numbers[1], numbers[0] + 1);
});

test("el administrador puede asignarse pedidos y su resumen aplica el mismo reparto y saldo", async () => {
  const { user } = await (await request("/api/me", adminCookie)).json();
  assert.equal(user.role, "admin");

  const cash = await createOrder(adminCookie, user.id, "Entrega propia en efectivo", 8);
  const yape = await createOrder(adminCookie, firstRiderId, "Entrega propia por Yape", 6);
  const assigned = await request(`/api/orders/${yape.id}/assign`, adminCookie, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ riderId: user.id }),
  });
  assert.equal(assigned.status, 200);

  for (const [order, paymentMethod] of [[cash, "Efectivo"], [yape, "Yape"]]) {
    const delivered = await request(`/api/orders/${order.id}`, adminCookie, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customerName: order.customer_name,
        pickupPhone: order.pickup_phone,
        deliveryPhone: order.delivery_phone,
        pickupAddress: order.pickup_address,
        deliveryAddress: order.delivery_address,
        fee: order.fee,
        riderId: user.id,
        status: "Entregado",
        paymentMethod,
      }),
    });
    assert.equal(delivered.status, 200);
    const deliveredOrder = (await delivered.json()).order;
    assert.equal(deliveredOrder.rider_id, user.id);
    assert.equal(deliveredOrder.rider_role, "admin");
    assert.equal((await request(`/api/orders/${order.id}`, firstRiderCookie)).status, 404);
  }

  const { orders } = await (await request("/api/orders", adminCookie)).json();
  assert.equal(orders.find(({ id }) => id === cash.id).rider_role, "admin");
  assert.equal(orders.find(({ id }) => id === orderId).rider_role, "rider");

  const response = await request(`/api/summary?month=${month}`, adminCookie);
  assert.equal(response.status, 200);
  const { summary } = await response.json();
  assert.equal(summary.deliveredMonth, 2);
  assert.equal(summary.earningsTotal, 11.2);
  assert.equal(summary.companyMonth, 2.8);
  assert.equal(summary.companyDue, 0);
  assert.equal(summary.netCompanyBalance, 3.2);

  const { riders } = await (await request("/api/riders", adminCookie)).json();
  assert.ok(riders.every((rider) => rider.id !== user.id));
  assert.equal((await request(`/api/reports/monthly?month=${month}&riderId=${user.id}`, adminCookie)).status, 200);
});

test("admin valida y cambia su contraseña y puede restablecer la de un motorizado desde cinco caracteres", async () => {
  const passwordListing = "/api/riders?includeAssignedPasswords=true";
  const initialPasswords = await request(passwordListing, adminCookie);
  assert.equal(initialPasswords.headers.get("cache-control"), "no-store");
  assert.equal((await initialPasswords.json()).riders.find(({ id }) => id === firstRiderId).assignedPassword, "Clave-Segura-2026!");
  assert.equal((await request(passwordListing, firstRiderCookie)).status, 403);

  const selfChange = (currentPassword, newPassword, confirmPassword) => request("/api/account/password", adminCookie, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ currentPassword, newPassword, confirmPassword }),
  });
  assert.equal((await selfChange("bad", "admin5", "admin5")).status, 400);
  assert.equal((await selfChange("Clave-Segura-2026!", "four", "four")).status, 400);
  assert.equal((await selfChange("Clave-Segura-2026!", "admin5", "other5")).status, 400);

  const forbiddenReset = await request(`/api/riders/${secondRiderId}/password`, firstRiderCookie, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ newPassword: "rider5", confirmPassword: "rider5" }),
  });
  assert.equal(forbiddenReset.status, 403);

  const reset = await request(`/api/riders/${firstRiderId}/password`, adminCookie, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ newPassword: "rider", confirmPassword: "rider" }),
  });
  assert.equal(reset.status, 200);
  const afterReload = await request(passwordListing, adminCookie);
  assert.equal((await afterReload.json()).riders.find(({ id }) => id === firstRiderId).assignedPassword, "rider");
  const otherSession = await login("admin", "Clave-Segura-2026!");
  const otherListing = await request(passwordListing, otherSession);
  assert.ok((await otherListing.json()).riders.every((rider) => !Object.hasOwn(rider, "assignedPassword")));
  const regularListing = await request("/api/riders", adminCookie);
  assert.ok((await regularListing.json()).riders.every((rider) => !Object.hasOwn(rider, "assignedPassword")));
  assert.equal((await request("/api/me", firstRiderCookie)).status, 401);
  const riderLogin = await request("/api/login", null, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "rider1", password: "rider" }),
  });
  assert.equal(riderLogin.status, 200);

  const changed = await selfChange("Clave-Segura-2026!", "admin5", "admin5");
  assert.equal(changed.status, 200);
  assert.equal((await request("/api/me", adminCookie)).status, 200);
  const adminLogin = await request("/api/login", null, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "admin5" }),
  });
  assert.equal(adminLogin.status, 200);
  assert.equal((await request("/api/logout", adminCookie, { method: "POST" })).status, 200);
  assert.equal((await request(passwordListing, adminCookie)).status, 401);
});
