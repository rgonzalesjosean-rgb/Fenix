export function createWhatsAppUrl(order) {
  const pickupPhone = order.pickup_phone || order.customer_phone || "No indicado";
  const deliveryPhone = order.delivery_phone || order.customer_phone || "No indicado";
  const statusIcon = {
    Pendiente: "⏳",
    "En camino": "🛵",
    Entregado: "✅",
    Cancelado: "❌",
  }[order.status] ?? "🔄";
  const paymentIcon = order.payment_method === "Yape"
    ? "📱"
    : order.payment_method === "Efectivo" ? "💵" : "💳";
  const purchaseDetails = [
    order.receipt_type ? `🧾 *Comprobante:* ${order.receipt_type}` : "🧾 *Comprobante:* Sin especificar",
    order.reference ? `📌 *Referencia:* ${order.reference}` : "",
  ].filter(Boolean);
  const deliveryDetails = order.description ? [`📝 *Detalle:* ${order.description}`] : [];
  const message = [
    `🔥 *NUEVO SERVICIO FENIX* · ${order.code}`,
    order.customer_name ? `👤 *Cliente/negocio:* ${order.customer_name}` : "",
    "",
    "🛍️ *COMPRA / RECOJO*",
    `📞 *Contacto:* ${pickupPhone}`,
    `📍 *Dirección:* ${order.pickup_address}`,
    ...purchaseDetails,
    "",
    "📦 *ENTREGA*",
    `📞 *Contacto:* ${deliveryPhone}`,
    `📍 *Dirección:* ${order.delivery_address}`,
    ...deliveryDetails,
    "",
    `🛵 *DELIVERY:* S/ ${Number(order.fee).toFixed(2)}`,
    ...(order.payment_method ? [`${paymentIcon} *Pago:* ${order.payment_method}`] : []),
    `${statusIcon} *Estado:* ${order.status}`,
  ].join("\n");
  return `https://wa.me/?text=${encodeURIComponent(message.replace(/\n{3,}/g, "\n\n"))}`;
}
