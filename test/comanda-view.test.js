import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { createWhatsAppUrl, orderStatusIcon } from "../public/whatsapp.js";

// Ejecuta los renderizadores reales sin arrancar la aplicación ni acceder a la BD.
const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8")
  .replace(/^import .* from "\.\/whatsapp\.js";\r?\n/, "")
  .replace(/\bboot\(\);\s*$/, "");

const order = {
  id: 1, code: "FX-01", customer_name: 'José & Cía. <Fénix> "Perú"',
  pickup_phone: "987654321", delivery_phone: "912345678",
  pickup_address: "Av. Recojo 123",
  delivery_address: "Jr. Unión 456 https://www.google.com/maps/search/?api=1&query=-12.04%2C-77.03",
  receipt_type: "Factura", fee: 8.5, reference: "Tocar el timbre",
  rider_name: "Ana Motorizada", description: "Menú ejecutivo\nNo voltear <frágil>",
  payment_method: "Yape", status: "En camino",
  created_at: "2026-12-03T15:30:00Z", delivered_at: null,
};

function render(role, input = order) {
  const context = vm.createContext({
    document: { querySelector: () => null }, createWhatsAppUrl, orderStatusIcon,
  });
  vm.runInContext(source, context);
  context.input = input;
  context.role = role;
  return vm.runInContext(`
    state.user = { role };
    state.modal = input;
    ({ card: renderOrderCard(input), modal: renderModal() });
  `, context);
}

test("tarjetas y detalle conservan los datos escapados y los controles de cada rol", () => {
  for (const role of ["admin", "rider"]) {
    const { card, modal } = render(role);
    for (const html of [card, modal]) {
      assert.ok(html.includes("José &amp; Cía. &lt;Fénix&gt; &quot;Perú&quot;"));
      for (const value of ["FX-01", "Av. Recojo 123", "Jr. Unión 456", "S/ 8.50", "Yape", "En camino"])
        assert.ok(html.includes(value), value);
      assert.doesNotMatch(html, /<Fénix>|undefined|null/);
      assert.match(html, /aria-hidden="true">🟠<\/i>/);
      assert.match(html, /data-action="details"|data-action="share"/);
    }
    for (const value of ["987654321", "912345678", "Factura", "Ana Motorizada", "Tocar el timbre", "Menú ejecutivo\nNo voltear &lt;frágil&gt;"])
      assert.ok(modal.includes(value), value);
    const labels = ["Teléfono de compra/recojo", "Teléfono de entrega", "Dirección de recojo", "Dirección de entrega", "Comprobante de compra", "Tarifa", "Referencia", "Motorizado", "Descripción", "Forma de pago", "Estado actual", "Entregado"];
    let previous = -1;
    for (const label of labels) {
      const position = modal.indexOf(label, previous + 1);
      assert.ok(position > previous, label);
      previous = position;
    }
    assert.equal(modal.includes('data-action="edit-order"'), role === "admin");
    assert.equal(modal.includes('data-action="save-status"'), role === "rider");
    assert.ok(modal.includes("maps/search/?api=1&amp;query=-12.04%2C-77.03"));
    assert.ok(modal.includes('aria-labelledby="modal-title"'));
    assert.match(modal, /Registrado 3 dic\.? 2026, 10:30/);
  }
});

test("la vista mantiene alternativas de campos vacíos, fechas y los cuatro estados", () => {
  for (const [status, icon] of [["Pendiente", "🟡"], ["En camino", "🟠"], ["Entregado", "🟢"], ["Cancelado", "🔴"]]) {
    const input = { ...order, status, pickup_phone: "", delivery_phone: "", customer_phone: "999888777",
      receipt_type: "", reference: "", description: "", payment_method: null,
      delivered_at: status === "Entregado" ? "2026-12-03T16:45:00Z" : null };
    const { card, modal } = render("rider", input);
    for (const html of [card, modal]) {
      assert.ok(html.includes(`aria-hidden="true">${icon}</i>`));
      assert.ok(html.includes(status));
    }
    assert.equal(modal.match(/999888777/g).length, 2);
    for (const label of ["Sin especificar", "Sin referencia", "Sin descripción"])
      assert.ok(modal.includes(label));
    if (status === "Entregado") {
      assert.ok(modal.includes("Pendiente de registrar"));
      assert.match(modal, /3 dic\.? 2026, 11:45/);
    } else {
      assert.ok(modal.includes("Por definir"));
      assert.ok(modal.includes("<strong>—</strong>"));
    }
  }
});
