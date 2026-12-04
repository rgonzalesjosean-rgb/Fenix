import assert from "node:assert/strict";
import { test } from "node:test";
import { createWhatsAppUrl } from "../public/whatsapp.js";

const order = {
  code: "FX-01",
  customer_name: "Restaurante Fénix",
  pickup_phone: "987654321",
  delivery_phone: "912345678",
  pickup_address: "Av. Recojo 123",
  delivery_address: "Jr. Entrega 456",
  receipt_type: "Factura",
  description: "Menú ejecutivo",
  reference: "Tocar el timbre",
  payment_method: "Efectivo",
  fee: 8.5,
  status: "En camino",
};

// Prueba existente, aislada de la suite que abre la BD y ejecuta migraciones.
test("el enlace de WhatsApp prepara todos los datos del pedido para confirmar en el chat", () => {
  const url = new URL(createWhatsAppUrl(order));
  assert.equal(url.origin, "https://web.whatsapp.com");
  assert.equal(url.pathname, "/send");
  const message = url.searchParams.get("text");
  assert.match(message, /FX-01/);
  assert.match(message, /COMPRA \/ RECOJO/);
  assert.match(message, /Contacto:\* 987654321/);
  assert.match(message, /Dirección:\* Av\. Recojo 123/);
  assert.match(message, /Comprobante:\* Factura/);
  assert.match(message, /ENTREGA/);
  assert.match(message, /Contacto:\* 912345678/);
  assert.match(message, /Dirección:\* Jr\. Entrega 456/);
  assert.match(message, /DELIVERY:\* S\/ 8\.50/);
  assert.match(message, /🟠 \*Estado:\* En camino/);
  assert.match(message, /Pago:\* Efectivo/);
  assert.match(message, /💳 \*Pago:\* Efectivo/);
  assert.match(message, /Cliente\/negocio:\* Restaurante Fénix/);
  assert.match(message, /Detalle:\* Menú ejecutivo/);
  assert.match(message, /Referencia:\* Tocar el timbre/);
});

test("la comanda conserva el orden, los separadores y un emoticono por línea", () => {
  const message = new URL(createWhatsAppUrl(order)).searchParams.get("text");
  assert.equal(message, [
    "🔥 *NUEVO SERVICIO FENIX*",
    "🆔 *Código:* FX-01",
    "👤 *Cliente/negocio:* Restaurante Fénix",
    "",
    "🛍️ *COMPRA / RECOJO*",
    "📞 *Contacto:* 987654321",
    "📍 *Dirección:* Av. Recojo 123",
    "🧾 *Comprobante:* Factura",
    "🚩 *Referencia:* Tocar el timbre",
    "",
    "📦 *ENTREGA*",
    "📱 *Contacto:* 912345678",
    "🏠 *Dirección:* Jr. Entrega 456",
    "📝 *Detalle:* Menú ejecutivo",
    "",
    "💵 *DELIVERY:* S/ 8.50",
    "💳 *Pago:* Efectivo",
    "🟠 *Estado:* En camino",
  ].join("\n"));
});

test("UTF-8 y la URL conservan tildes, símbolos, saltos y enlaces de Google Maps", () => {
  const maps = "https://www.google.com/maps/search/?api=1&query=-12.0464%2C-77.0428";
  const shortMaps = "https://maps.app.goo.gl/EjemploFicticio";
  const values = {
    customer_name: 'José & Cía. "Fénix" + Perú #1 🧡',
    pickup_address: `Av. Perú 123\n${maps}`,
    delivery_address: `Jr. Unión 456\n${shortMaps}`,
    reference: "Puerta #2 & timbre + escalera 50%",
    description: "Menú: ají, piña y café\n\n\nNo voltear <frágil>",
  };
  const input = { ...order, ...values, payment_method: "Yape", fee: "10.05" };
  const original = structuredClone(input);
  const rawUrl = createWhatsAppUrl(input);
  const url = new URL(rawUrl);
  const message = url.searchParams.get("text");
  assert.equal(url.origin, "https://web.whatsapp.com");
  assert.equal(url.pathname, "/send");
  assert.deepEqual([...url.searchParams.keys()], ["text"]);
  assert.equal(url.hash, "");
  assert.ok(rawUrl.includes("%F0%9F%94%A5"));
  assert.ok(!rawUrl.includes("\n"));
  for (const value of Object.values(values)) assert.ok(message.includes(value));
  assert.equal(new URL(maps).searchParams.get("query"), "-12.0464,-77.0428");
  assert.match(message, /💵 \*DELIVERY:\* S\/ 10\.05/);
  assert.match(message, /💳 \*Pago:\* Yape/);
  assert.deepEqual(input, original);
});

test("los datos opcionales y los teléfonos antiguos conservan sus alternativas", () => {
  const input = { ...order, customer_name: "", pickup_phone: "", delivery_phone: null,
    customer_phone: "999888777", receipt_type: "", reference: "", description: "", payment_method: null, fee: 0 };
  const message = new URL(createWhatsAppUrl(input)).searchParams.get("text");
  assert.match(message, /📞 \*Contacto:\* 999888777/);
  assert.match(message, /📱 \*Contacto:\* 999888777/);
  assert.match(message, /🧾 \*Comprobante:\* Sin especificar/);
  assert.match(message, /💵 \*DELIVERY:\* S\/ 0\.00/);
  assert.doesNotMatch(message, /Cliente\/negocio:|Referencia:|Detalle:|Pago:|undefined|null|\n{3}/);
  const missing = new URL(createWhatsAppUrl({ ...input, customer_phone: "" })).searchParams.get("text");
  assert.equal(missing.match(/Contacto:\* No indicado/g).length, 2);
});

test("los cuatro estados existentes usan su emoticono sin cambiar su nombre", () => {
  for (const [status, icon] of [["Pendiente", "🟡"], ["En camino", "🟠"], ["Entregado", "🟢"], ["Cancelado", "🔴"]]) {
    const message = new URL(createWhatsAppUrl({ ...order, status })).searchParams.get("text");
    assert.ok(message.endsWith(`${icon} *Estado:* ${status}`));
  }
});

test("móvil conserva exactamente la comanda y usa el enlace directo de la aplicación", () => {
  const desktop = new URL(createWhatsAppUrl(order));
  const mobile = new URL(createWhatsAppUrl(order, { mobile: true }));
  assert.equal(mobile.origin, "https://api.whatsapp.com");
  assert.equal(mobile.pathname, "/send");
  assert.equal(mobile.searchParams.get("text"), desktop.searchParams.get("text"));
  for (const url of [mobile, desktop]) {
    assert.ok(url.href.includes("%F0%9F%94%A5"));
    assert.ok(!url.href.includes("%EF%BF%BD"));
    assert.ok(!url.href.includes("wa.me"));
  }
});
