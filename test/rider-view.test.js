import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { createWhatsAppUrl, orderStatusIcon } from "../public/whatsapp.js";

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8")
  .replace(/^import .* from "\.\/whatsapp\.js";\r?\n/, "")
  .replace(/\bboot\(\);\s*$/, "");
const rider = {
  id: 7, name: "José <Fénix>", username: "jose.fenix", active: true,
  created_at: "2026-12-04T15:00:00Z", company_due: 4.5,
};

function context(overrides = {}) {
  const result = vm.createContext({
    document: { querySelector: () => null }, createWhatsAppUrl, orderStatusIcon,
    navigator: { userAgent: "Brave Desktop", platform: "Win32", maxTouchPoints: 0 },
    ...overrides,
  });
  vm.runInContext(source, result);
  result.rider = rider;
  vm.runInContext("state.user = { role: 'admin' }; state.riders = [rider];", result);
  return result;
}

test("el administrador ve los detalles de la cuenta y Eliminar en lugar de Desactivar", () => {
  const ctx = context();
  const html = vm.runInContext("renderRiders()", ctx);
  for (const text of ["Ver datos de la cuenta", "José &lt;Fénix&gt;", "jose.fenix", "Cuenta creada", "S/ 4.50", "Contraseña", "No recuperable", "Cambiar clave"])
    assert.ok(html.includes(text), text);
  assert.match(html, /data-action="delete-rider"/);
  assert.doesNotMatch(html, /data-action="toggle-rider"|>Desactivar</);
  vm.runInContext("state.user.role = 'rider'", ctx);
  assert.equal(vm.runInContext("renderRiderAccountDetails(rider)", ctx), "");
});

test("la contraseña recién establecida se muestra escapada y se borra al cerrar sesión", async () => {
  const ctx = context({
    fetch: async () => ({ ok: true }),
  });
  vm.runInContext("state.riderPasswords['7'] = 'Prueba<clave>&123'; showLogin = () => {};", ctx);
  const html = vm.runInContext("renderRiderAccountDetails(rider)", ctx);
  assert.ok(html.includes("Prueba&lt;clave&gt;&amp;123"));
  assert.ok(html.includes("hasta recargar o cerrar esta sesión"));
  assert.ok(!html.includes("Prueba<clave>"));
  await vm.runInContext("logout()", ctx);
  assert.equal(vm.runInContext("Object.keys(state.riderPasswords).length", ctx), 0);
});

test("cancelar Eliminar no llama al servidor ni modifica cuentas", async () => {
  const ctx = context({ window: { confirm: () => false } });
  await vm.runInContext("deleteRider({ dataset: { id: '7', name: 'José' } })", ctx);
  assert.equal(vm.runInContext("state.riders.length", ctx), 1);
});

test("crear cuenta recuerda la contraseña inicial solo si el servidor confirma la creación", async () => {
  for (const success of [true, false]) {
    const button = { disabled: false };
    const ctx = context({
      FormData: class { constructor(form) { return new Map(Object.entries(form.values)); } },
      fetch: async () => ({ ok: success, json: async () => success ? { rider: { id: 8 } } : { error: "Usuario existente" } }),
    });
    ctx.event = { preventDefault() {}, currentTarget: {
      values: { name: "Nuevo", username: "nuevo", password: "Inicial-123456" },
      querySelector: () => button,
    } };
    vm.runInContext("toast = () => {}; render = async () => {};", ctx);
    await vm.runInContext("createRider(event)", ctx);
    assert.equal(vm.runInContext("state.riderPasswords['8']", ctx), success ? "Inicial-123456" : undefined);
  }
});

test("restablecer clave permite verla durante la sesión solo cuando se guarda correctamente", async () => {
  for (const success of [true, false]) {
    const button = { disabled: false };
    const ctx = context({
      FormData: class { constructor(form) { return new Map(Object.entries(form.values)); } },
      fetch: async () => ({ ok: success, json: async () => success ? { message: "Actualizada" } : { error: "No se pudo guardar" } }),
    });
    ctx.event = { preventDefault() {}, currentTarget: {
      values: { newPassword: "Nueva-12345", confirmPassword: "Nueva-12345" },
      querySelector: () => button,
    } };
    vm.runInContext("state.passwordDialog = { type: 'rider', id: 7 }; toast = () => {}; render = async () => {};", ctx);
    await vm.runInContext("submitPasswordChange(event)", ctx);
    assert.equal(vm.runInContext("state.riderPasswords['7']", ctx), success ? "Nueva-12345" : undefined);
  }
});

test("Eliminar usa DELETE y limpia datos de la cuenta solo cuando el servidor confirma", async () => {
  const requests = [];
  const button = { dataset: { id: "7", name: "José" }, disabled: false };
  const ctx = context({
    window: { confirm: () => true },
    fetch: async (url, options) => {
      requests.push({ url, method: options.method });
      return { ok: true, json: async () => ({ message: "Eliminado" }) };
    },
  });
  ctx.button = button;
  vm.runInContext("state.riderPasswords['7'] = 'Clave123'; state.paymentRiderId = 7; state.paymentHistory = [1]; toast = () => {}; render = async () => {};", ctx);
  await vm.runInContext("deleteRider(button)", ctx);
  assert.deepEqual(requests, [{ url: "/api/riders/7", method: "DELETE" }]);
  assert.equal(vm.runInContext("state.riderPasswords['7']", ctx), undefined);
  assert.equal(vm.runInContext("state.paymentRiderId", ctx), null);
  assert.equal(vm.runInContext("state.paymentHistory.length", ctx), 0);
});

test("compartir desde Brave evita la página intermedia y conserva la comanda", () => {
  const calls = [];
  const ctx = context({ window: { open: (...args) => calls.push(args) } });
  ctx.order = { code: "FX-02", pickup_address: "Av. Perú", delivery_address: "Jr. Unión", fee: 8.5, status: "Pendiente" };
  vm.runInContext("state.modal = order; shareOrder();", ctx);
  assert.equal(new URL(calls[0][0]).origin, "https://web.whatsapp.com");
  assert.match(new URL(calls[0][0]).searchParams.get("text"), /🔥.*\n🆔/);
  assert.equal(calls[0][1], "_blank");
  assert.equal(calls[0][2], "noopener,noreferrer");
  vm.runInContext("navigator.userAgent = 'Android'; shareOrder();", ctx);
  assert.equal(new URL(calls[1][0]).origin, "https://api.whatsapp.com");
  assert.equal(new URL(calls[1][0]).search, new URL(calls[0][0]).search);
});

test("Mi cuenta muestra los datos del motorizado autenticado y excluye controles administrativos", () => {
  const ctx = context();
  vm.runInContext("state.user = { ...rider, role: 'rider' }; state.page = 'account'; state.riderSummary = { companyDue: 4.5 }; state.ownPassword = 'Mi<clave>&123';", ctx);
  const html = vm.runInContext("renderPage()", ctx);
  for (const text of ["Mi cuenta", "Detalles de mi cuenta", "José &lt;Fénix&gt;", "jose.fenix", "Motorizado", "Activo", "4 dic", "S/ 4.50", "Mi&lt;clave&gt;&amp;123"])
    assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /data-action="(?:delete-rider|change-rider-password|show-rider-form)"/);
  assert.equal(vm.runInContext("renderRiderAccountDetails({ ...rider, id: 99 })", ctx), "");
  const navigation = vm.runInContext("navItems().map(([page]) => page).join(',')", ctx);
  assert.equal(navigation, "home,orders,account");
  vm.runInContext("state.ownPassword = null", ctx);
  const refreshed = vm.runInContext("renderPage()", ctx);
  assert.ok(refreshed.includes("Vuelve a iniciar sesión"));
  assert.ok(!refreshed.includes("Mi&lt;clave&gt;&amp;123"));
});

test("el login conserva el rol recibido y limpia datos de la cuenta anterior", async () => {
  for (const role of ["rider", "admin"]) {
    const button = { disabled: false };
    const ctx = context({
      FormData: class { constructor(form) { return new Map(Object.entries(form.values)); } },
      fetch: async () => ({ ok: true, json: async () => ({ user: { ...rider, role } }) }),
    });
    ctx.event = { preventDefault() {}, currentTarget: {
      values: { username: rider.username, password: "Mi-clave-12345" }, querySelector: () => button,
    } };
    vm.runInContext("state.riderPasswords['99'] = 'OtraCuenta'; state.paymentHistory = [1]; state.modal = { id: 99 }; render = async () => {};", ctx);
    await vm.runInContext("login(event)", ctx);
    assert.equal(vm.runInContext("state.user.role", ctx), role);
    assert.equal(vm.runInContext("state.ownPassword", ctx), role === "rider" ? "Mi-clave-12345" : null);
    assert.equal(vm.runInContext("state.page", ctx), "home");
    assert.equal(vm.runInContext("state.riders.length + state.orders.length + state.paymentHistory.length + Object.keys(state.riderPasswords).length", ctx), 0);
    assert.equal(vm.runInContext("state.modal", ctx), null);
    assert.equal(button.disabled, false);
    if (role === "admin") assert.ok(!vm.runInContext("navItems().some(([page]) => page === 'account')", ctx));
    vm.runInContext("showLogin = () => {};", ctx);
    await vm.runInContext("logout()", ctx);
    assert.equal(vm.runInContext("state.ownPassword", ctx), null);
  }
});
