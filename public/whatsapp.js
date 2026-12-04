export function orderStatusIcon(status) {
  return {
    Pendiente: "🟡",
    "En camino": "🟠",
    Entregado: "🟢",
    Cancelado: "🔴",
  }[status] ?? "⚠️";
}

export function createWhatsAppUrl(order, { mobile = false } = {}) {
  const pickupPhone = order.pickup_phone || order.customer_phone || "No indicado";
  const deliveryPhone = order.delivery_phone || order.customer_phone || "No indicado";
  const purchaseDetails = [
    order.receipt_type ? `🧾 *Comprobante:* ${order.receipt_type}` : "🧾 *Comprobante:* Sin especificar",
    order.reference ? `🚩 *Referencia:* ${order.reference}` : "",
  ].filter(Boolean);
  const deliveryDetails = order.description ? [`📝 *Detalle:* ${order.description}`] : [];
  const message = [
    "🔥 *NUEVO SERVICIO FENIX*",
    `🆔 *Código:* ${order.code}`,
    ...(order.customer_name ? [`👤 *Cliente/negocio:* ${order.customer_name}`] : []),
    "",
    "🛍️ *COMPRA / RECOJO*",
    `📞 *Contacto:* ${pickupPhone}`,
    `📍 *Dirección:* ${order.pickup_address}`,
    ...purchaseDetails,
    "",
    "📦 *ENTREGA*",
    `📱 *Contacto:* ${deliveryPhone}`,
    `🏠 *Dirección:* ${order.delivery_address}`,
    ...deliveryDetails,
    "",
    `💵 *DELIVERY:* S/ ${Number(order.fee).toFixed(2)}`,
    ...(order.payment_method ? [`💳 *Pago:* ${order.payment_method}`] : []),
    `${orderStatusIcon(order.status)} *Estado:* ${order.status}`,
  ].join("\n");
  // Evitar wa.me y su vista previa, que sustituyen emoticonos por U+FFFD.
  const destination = mobile ? "https://api.whatsapp.com/send" : "https://web.whatsapp.com/send";
  return `${destination}?text=${encodeURIComponent(message)}`;
}
