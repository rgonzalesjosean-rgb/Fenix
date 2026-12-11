import { createWhatsAppUrl, orderStatusIcon } from "./whatsapp.js";

const app = document.querySelector("#app");
const state = {
  user: null,
  page: "home",
  orderTab: "list",
  riders: [],
  orders: [],
  modal: null,
  editingOrder: false,
  passwordDialog: null,
  filters: {},
  summaryMonth: null,
  paymentRiderId: null,
  paymentHistory: [],
  ownPassword: null,
  riderSummary: null,
};

const escapeHtml = (value = "") => String(value).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char]));
const statusClass = (status) => ({
  "Pendiente": "pendiente",
  "En camino": "en-camino",
  "Entregado": "entregado",
  "Cancelado": "cancelado",
}[status] ?? "pendiente");
const paymentBadge = (order) => {
  const method = order.payment_method;
  const label = method || (order.status === "Entregado" ? "Pendiente de registrar" : "Por definir");
  const color = method === "Yape" ? "yape" : method === "Efectivo" ? "cash" : "pending";
  return `<span class="payment-badge payment-${color}">${escapeHtml(label)}</span>`;
};
const peruMonth = () => new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Lima", year: "numeric", month: "2-digit",
}).format(new Date());
state.summaryMonth = peruMonth();
const dateTime = (value) => value
  ? new Intl.DateTimeFormat("es-PE", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Lima" }).format(new Date(value))
  : "—";
const soles = (value) => `S/ ${Number(value ?? 0).toFixed(2)}`;
const comandaIcon = (icon) => `<i class="comanda-icon" aria-hidden="true">${icon}</i>`;

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...options.headers },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || "No se pudo completar la solicitud.");
  }
  return response;
}

function toast(message, error = false) {
  let region = document.querySelector(".toast-region");
  if (!region) {
    region = document.createElement("div");
    region.className = "toast-region";
    region.setAttribute("aria-live", "polite");
    document.body.append(region);
  }
  const node = document.createElement("div");
  node.className = `toast${error ? " error" : ""}`;
  node.textContent = message;
  region.append(node);
  setTimeout(() => node.remove(), 4200);
}

function showLogin() {
  state.riders = [];
  app.innerHTML = `
    <main class="login-screen">
      <section class="login-art" aria-label="FENIX Delivery">
        <div class="brand-lockup"><img src="/fenix-logo.png" alt="FENIX Delivery"></div>
        <div class="login-copy"><span class="eyebrow">Logística que te mueve</span><h1>Cada entrega, bajo control.</h1><p>Organiza pedidos, coordina a tu equipo y sigue cada entrega desde un solo lugar.</p></div>
      </section>
      <section class="login-form-wrap">
        <form class="login-card" id="login-form">
          <div class="brand-lockup"><img src="/fenix-logo.png" alt="FENIX Delivery"></div>
          <h2>Bienvenido</h2><p>Ingresa con tu cuenta de administrador o motorizado.</p>
          <div class="field"><label for="username">Usuario</label><input id="username" name="username" autocomplete="username" required autofocus placeholder="Tu usuario"></div>
          <div class="field"><label for="password">Contraseña</label><input id="password" name="password" type="password" autocomplete="current-password" required placeholder="Tu contraseña"></div>
          <button class="btn btn-primary btn-block" type="submit">Iniciar sesión <span aria-hidden="true">→</span></button>
          <p class="login-note">¿Necesitas acceso? Pide al administrador que cree tu cuenta de motorizado.</p>
        </form>
      </section>
    </main>`;
  document.querySelector("#login-form").addEventListener("submit", login);
    const loginCard = document.querySelector(".login-card");
    const loginWrap = document.querySelector(".login-form-wrap");
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    if (finePointer && !reducedMotion) {
      loginWrap.addEventListener("pointermove", (event) => {
        const bounds = loginCard.getBoundingClientRect();
        const x = Math.max(-1, Math.min(1, ((event.clientX - bounds.left) / bounds.width - 0.5) * 2));
        const y = Math.max(-1, Math.min(1, ((event.clientY - bounds.top) / bounds.height - 0.5) * 2));
        loginCard.style.setProperty("--tilt-x", `${(-y * 7).toFixed(2)}deg`);
        loginCard.style.setProperty("--tilt-y", `${(x * 8).toFixed(2)}deg`);
      });
      loginWrap.addEventListener("pointerleave", () => {
        loginCard.style.setProperty("--tilt-x", "0deg");
        loginCard.style.setProperty("--tilt-y", "0deg");
      });
    }
}

async function login(event) {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button");
  button.disabled = true;
  try {
    const data = Object.fromEntries(new FormData(event.currentTarget));
    const response = await api("/api/login", { method: "POST", body: JSON.stringify(data) });
    state.user = (await response.json()).user;
    state.ownPassword = state.user.role === "rider" ? data.password : null;
    state.riders = [];
    state.orders = [];
    state.riderSummary = null;
    state.filters = {};
    state.paymentRiderId = null;
    state.paymentHistory = [];
    state.modal = null;
    state.editingOrder = false;
    state.passwordDialog = null;
    state.page = "home";
    await render();
  } catch (error) {
    toast(error.message, true);
  } finally {
    button.disabled = false;
  }
}

function navItems() {
  return [
    ["home", "Inicio"],
    ["orders", state.user.role === "rider" ? "Mis pedidos" : "Pedidos"],
    ...(state.user.role === "rider" ? [["account", "Mi cuenta"]] : []),
    ...(state.user.role === "admin" ? [["riders", "Motorizados"]] : []),
  ];
}

async function render() {
  if (!state.user) return showLogin();
  try {
    if (state.user.role === "rider" && !["home", "orders", "account"].includes(state.page)) state.page = "home";
    if (state.user.role === "admin") {
      const admin = state.user;
      const url = state.page === "riders" ? "/api/riders?includeAssignedPasswords=true" : "/api/riders";
      const { riders } = await (await api(url)).json();
      if (state.user !== admin) return;
      state.riders = riders;
    }
    if ((state.page === "home" && state.user.role === "admin") || state.page === "orders") await loadOrders();
    if (["home", "account"].includes(state.page) && state.user.role === "rider") {
      const params = new URLSearchParams({ month: state.summaryMonth });
      state.riderSummary = (await (await api(`/api/summary?${params}`)).json()).summary;
    }
    app.innerHTML = `
      <div class="app-shell">
        <header class="topbar">
          <div class="brand-lockup"><img src="/fenix-logo.png" alt="FENIX Delivery"></div>
          <div class="user-area"><div class="user-meta"><strong>${escapeHtml(state.user.name)}</strong><span>${state.user.role === "admin" ? "Administrador" : "Motorizado"}</span></div>${state.user.role === "admin" ? `<button class="btn btn-outline" data-action="change-own-password" type="button"><span class="password-action-full">Mi contraseña</span><span class="password-action-short">Clave</span></button>` : ""}<button class="btn btn-outline" data-action="logout" type="button">Salir</button></div>
        </header>
        <div class="app-layout">
          <aside class="sidebar"><span class="sidebar-label">APARTADOS</span><nav class="section-nav" aria-label="Navegación principal">${navItems().map(([page, label], index) => `<button class="nav-button${state.page === page ? " active" : ""}" data-page="${page}"><span class="nav-index">${String(index + 1).padStart(2, "0")}</span><span class="nav-text">${label}</span><span class="nav-chevron" aria-hidden="true">›</span></button>`).join("")}</nav></aside>
          <main class="workspace">
          <div id="page-content">${renderPage()}</div>
          </main>
        </div>
        ${state.modal ? renderModal() : ""}
        ${state.user.role === "admin" && state.passwordDialog ? renderPasswordModal() : ""}
      </div>`;
    attachPageEvents();
  } catch (error) {
    app.innerHTML = `<main class="workspace"><div class="panel"><h2>No se pudo cargar el sistema</h2><p>${escapeHtml(error.message)}</p><button class="btn btn-primary" data-action="retry">Intentar de nuevo</button></div></main>`;
    app.querySelector('[data-action="retry"]').addEventListener("click", render);
  }
}

async function loadOrders() {
  const params = new URLSearchParams();
  if (state.page === "orders") {
    Object.entries(state.filters).forEach(([key, value]) => { if (value) params.set(key, value); });
  }
  state.orders = (await (await api(`/api/orders${params.size ? `?${params}` : ""}`)).json()).orders;
}

function pageHeading(title, description, action = "") {
  return `<div class="page-heading"><div><span class="eyebrow">FENIX DELIVERY</span><h1>${title}</h1><p>${description}</p></div>${action}</div>`;
}

function renderPage() {
  if (state.page === "account" && state.user.role === "rider") return renderOwnAccount();
  if (state.page === "riders" && state.user.role === "admin") return renderRiders();
  if (state.page === "orders") return renderOrdersPage();
  return renderHome();
}

function deliveryCommissionCents(fee) {
  const feeCents = Math.round(Number(fee) * 100);
  return Math.round(feeCents * 0.2);
}

function renderHome() {
  if (state.user.role === "rider") return renderRiderHome();
  const orders = state.orders;
  const companyCommission = orders.reduce((total, order) => {
    if (order.rider_role !== "rider") return total;
    return total + deliveryCommissionCents(order.fee);
  }, 0) / 100;
  const counts = {
    total: orders.length,
    pending: orders.filter((order) => order.status === "Pendiente").length,
    moving: orders.filter((order) => order.status === "En camino").length,
    delivered: orders.filter((order) => order.status === "Entregado").length,
  };
  return `${pageHeading("Panel de control", "La ganancia de la empresa suma el 20 % de cada pedido asignado a un motorizado.")}
    <section class="stats-grid dashboard-stats admin-stats" aria-label="Resumen de pedidos y comisiones">
      ${statCard("Pedidos", counts.total, "📦", "orange")}${statCard("Pendientes", counts.pending, "⏳", "amber")}${statCard("En camino", counts.moving, "🛵", "blue")}${statCard("Entregados", counts.delivered, "✅", "green")}
      ${statCard("Vas ganando hasta el momento", soles(companyCommission), "💰", "violet")}
    </section>
    <section class="panel dashboard-panel quick-actions"><div class="panel-heading"><div><h2>Accesos rápidos</h2><p>Lo que necesitas, a un toque</p></div></div>
      <div class="quick-action-grid">
        <button class="quick-action quick-action-primary" data-page="orders" data-open-order-form><span class="quick-action-icon" aria-hidden="true">＋</span><span class="quick-action-copy"><strong>Registrar pedido</strong><small>Crear y asignar una entrega</small></span><span class="quick-action-arrow" aria-hidden="true">↗</span></button>
        <button class="quick-action" data-page="orders"><span class="quick-action-icon" aria-hidden="true">🔎</span><span class="quick-action-copy"><strong>Consultar pedidos</strong><small>Buscar y seguir estados</small></span><span class="quick-action-arrow" aria-hidden="true">↗</span></button>
        <button class="quick-action" data-page="riders"><span class="quick-action-icon" aria-hidden="true">🛵</span><span class="quick-action-copy"><strong>Motorizados</strong><small>Gestionar cuentas y equipo</small></span><span class="quick-action-arrow" aria-hidden="true">↗</span></button>
      </div>
    </section>
    ${renderAdminRiderCard()}
    <section class="panel dashboard-panel rider-dashboard-panel">
      <div class="panel-heading"><div><h2>Cuentas de motorizados</h2><p>${state.riders.length} cuentas registradas por administración</p></div><button class="btn btn-outline btn-small" data-page="riders">Administrar cuentas</button></div>
      <div class="rider-dashboard-grid">${state.riders.length
    ? state.riders.map(renderRiderAccountCard).join("")
    : `<div class="empty-state"><strong>Aún no hay cuentas de motorizados</strong>Al crear una cuenta, sus datos aparecerán aquí.</div>`}</div>
    </section>`;
}

function renderAdminRiderCard() {
  const delivered = state.orders.filter((order) =>
    order.status === "Entregado" && String(order.rider_id) === String(state.user.id),
  );
  const totalCents = delivered.reduce((sum, order) => sum + Math.round(Number(order.fee) * 100), 0);
  const paidCommissionCents = delivered.reduce((sum, order) => {
    if (order.payment_method !== "Yape" && order.payment_method !== "Efectivo") return sum;
    return sum + deliveryCommissionCents(order.fee);
  }, 0);
  return `<section class="panel dashboard-panel rider-dashboard-panel" aria-labelledby="admin-rider-title">
    <div class="panel-heading"><div><h2 id="admin-rider-title">Cuenta administrador como motorizado</h2><p>${escapeHtml(state.user.name)} · @${escapeHtml(state.user.username)}</p></div></div>
    <div class="rider-account-details">
      <div><span>Pedidos entregados</span><strong>${delivered.length}</strong></div>
      <div><span>Total de pago de delivery</span><strong>${soles(totalCents / 100)}</strong></div>
      <div><span>Comisión de pedidos pagados (20 %)</span><strong>${soles(paidCommissionCents / 100)}</strong></div>
    </div>
  </section>`;
}

function renderRiderAccountCard(rider) {
  return `<article class="rider-account-card" data-dashboard-tilt>
    <div class="rider-account-heading">
      <div class="avatar">${escapeHtml(rider.name.trim().slice(0, 1).toUpperCase())}</div>
      <div class="rider-account-name"><h3>${escapeHtml(rider.name)}</h3><span>@${escapeHtml(rider.username)}</span></div>
      <span class="rider-state ${rider.active ? "active" : "inactive"}">${rider.active ? "Activo" : "Desactivado"}</span>
    </div>
    <div class="rider-account-details">
      <div><span>Cuenta creada</span><strong>${dateTime(rider.created_at)}</strong></div>
      <div><span>${rider.net_company_balance > 0 ? "Empresa le debe" : "Debe a empresa"}</span><strong>${soles(Math.abs(rider.net_company_balance))}</strong></div>
    </div>
    ${renderRiderAccountDetails(rider)}
  </article>`;
}

function renderRiderAccountDetails(rider) {
  const admin = state.user.role === "admin";
  const ownAccount = state.user.role === "rider" && String(rider.id) === String(state.user.id);
  if (!admin && !ownAccount) return "";
  const password = ownAccount ? state.ownPassword : rider.assignedPassword;
  return `<details class="rider-account-access"${ownAccount ? " open" : ""}><summary>${ownAccount ? "Detalles de mi cuenta" : "Ver datos de la cuenta"}</summary>
    <dl class="rider-account-data">
      <div><dt>Nombre</dt><dd>${escapeHtml(rider.name)}</dd></div>
      <div><dt>Usuario</dt><dd>${escapeHtml(rider.username)}</dd></div>
      <div><dt>Rol</dt><dd>Motorizado</dd></div>
      <div><dt>Estado</dt><dd>${rider.active ? "Activo" : "Desactivado"}</dd></div>
      <div><dt>Cuenta creada</dt><dd>${dateTime(rider.created_at)}</dd></div>
      ${ownAccount ? `<div><dt>Pendiente a empresa</dt><dd>${soles(rider.company_due)}</dd></div>` : ""}
      <div><dt>Contraseña</dt><dd>${password
        ? `<code>${escapeHtml(password)}</code><small>${ownAccount ? "Disponible hasta recargar o cerrar esta sesión." : "Disponible mientras esta sesión esté activa."}</small>`
        : `<strong>Protegida</strong><small>${ownAccount ? "Vuelve a iniciar sesión para visualizarla." : "Consulta la contraseña asignada en Motorizados."}</small>`}</dd></div>
    </dl>
    ${admin ? `<button class="btn btn-outline btn-small" data-action="change-rider-password" data-id="${rider.id}" data-name="${escapeHtml(rider.name)}">Cambiar contraseña</button>` : ""}
  </details>`;
}

function renderOwnAccount() {
  const rider = { ...state.user, company_due: state.riderSummary.companyDue };
  return `${pageHeading("Mi cuenta", "Consulta los datos de tu cuenta de motorizado.")}
    <section class="panel" aria-label="Datos de mi cuenta">${renderRiderAccountDetails(rider)}</section>`;
}

function riderBalanceLabel(netBalance) {
  if (netBalance > 0) return "Empresa te debe";
  return netBalance < 0 ? "Debes a la empresa" : "Saldos al día";
}

function renderRiderHome() {
  const summary = state.riderSummary;
  const netBalance = Number(summary.netCompanyBalance);
  const balanceIcon = netBalance > 0 ? "🏢" : netBalance < 0 ? "⚠️" : "🤝";
  const balanceTheme = netBalance > 0 ? "violet" : netBalance < 0 ? "red" : "green";
  return `${pageHeading(`Hola, ${escapeHtml(state.user.name.split(" ")[0])}`, "Resumen de pedidos e ingresos por entregas completadas.")}
    <section class="summary-period dashboard-summary-strip">
      <label for="summary-month"><span aria-hidden="true">📅</span> Mes de pedidos e ingresos</label>
      <input class="filter-control" id="summary-month" type="month" value="${escapeHtml(state.summaryMonth)}">
      <p>Los pedidos se cuentan por fecha de registro. Ganancias y comisión se calculan al entregar el pedido.</p>
    </section>
    <section class="stats-grid rider-stats dashboard-stats" aria-label="Resumen de pedidos, ingresos y pagos">
      ${statCard("Pedidos entregados hoy", summary.deliveredToday, "📦", "orange")}
      ${statCard("Pedidos entregados en el mes", summary.deliveredMonth, "📆", "blue")}
      ${statCard("Ganancia hasta el momento", soles(summary.earningsTotal), "💰", "green")}
      ${statCard(riderBalanceLabel(netBalance), soles(Math.abs(netBalance)), balanceIcon, balanceTheme)}
    </section>
    <p class="summary-note">El saldo neto resta tu deuda pendiente por pedidos en <strong>Efectivo</strong> al 80% acumulado de pedidos pagados por <strong>Yape</strong>. Si es positivo, la empresa te debe; si es negativo, debes a la empresa.</p>`;
}

function statCard(label, value, icon, theme) {
  return `<article class="stat-card stat-${theme}" data-dashboard-tilt>
    <span class="stat-icon" aria-hidden="true">${icon}</span>
    <div class="stat-content"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>
  </article>`;
}

function renderOrdersPage() {
  if (state.user.role === "rider") {
    return `${pageHeading("Mis pedidos", "Consulta tus entregas, actualiza su estado y descarga tu reporte.")}${renderOrdersList(false)}`;
  }
  const isList = state.orderTab === "list";
  return `${pageHeading("Pedidos", "Busca, asigna y da seguimiento a todos los pedidos.")}
    <div class="order-tabs" role="tablist" aria-label="Pedidos">
      <button type="button" class="btn btn-outline" role="tab" id="orders-tab-list" data-order-tab="list" aria-selected="${isList}" aria-controls="orders-panel-list" tabindex="${isList ? 0 : -1}">Listado</button>
      <button type="button" class="btn btn-outline" role="tab" id="orders-tab-new" data-order-tab="new" aria-selected="${!isList}" aria-controls="orders-panel-new" tabindex="${isList ? -1 : 0}"><span aria-hidden="true">＋</span> Nuevo pedido</button>
    </div>
    <div role="tabpanel" id="orders-panel-list" aria-labelledby="orders-tab-list" ${isList ? "" : "hidden"}>
      ${renderOrdersList(true)}
    </div>
    <div role="tabpanel" id="orders-panel-new" aria-labelledby="orders-tab-new" ${isList ? "hidden" : ""}>
      ${renderOrderForm()}
    </div>`;
}

function orderAssignees() {
  return [...state.riders, { id: state.user.id, name: "Administrador", active: true }];
}

function renderOrdersList(admin) {
  const assignees = admin ? orderAssignees() : [];
  return `<section class="report-bar"><div><strong>Reporte mensual en Excel</strong><span>${admin ? "Descarga el reporte general o de un motorizado." : "El archivo incluye únicamente tus pedidos."}</span></div>
      <div class="report-controls">
        <div class="field"><label for="report-month">Mes del registro</label><input class="filter-control" id="report-month" type="month" value="${peruMonth()}" required></div>
        ${admin ? `<div class="field"><label for="report-rider">Motorizado</label><select class="filter-control" id="report-rider"><option value="">Reporte general</option>${assignees.map((rider) => `<option value="${rider.id}">${escapeHtml(rider.name)}</option>`).join("")}</select></div>` : ""}
        <button class="btn btn-dark" data-action="download-report">↓ Descargar Excel</button>
      </div>
    </section>
    <section class="panel"><div class="filters">
      <input class="filter-control" id="filter-q" placeholder="Buscar código o cliente" value="${escapeHtml(state.filters.q ?? "")}">
      <input class="filter-control" id="filter-from" type="date" aria-label="Desde" value="${escapeHtml(state.filters.from ?? "")}">
      <input class="filter-control" id="filter-to" type="date" aria-label="Hasta" value="${escapeHtml(state.filters.to ?? "")}">
      <select class="filter-control" id="filter-status" aria-label="Filtrar por estado"><option value="">Todos los estados</option>${["Pendiente", "En camino", "Entregado", "Cancelado"].map((item) => `<option${state.filters.status === item ? " selected" : ""}>${item}</option>`).join("")}</select>
      ${admin ? `<select class="filter-control" id="filter-rider" aria-label="Filtrar por motorizado"><option value="">Todos los motorizados</option>${assignees.map((rider) => `<option value="${rider.id}"${String(state.filters.riderId ?? "") === String(rider.id) ? " selected" : ""}>${escapeHtml(rider.name)}</option>`).join("")}</select>` : ""}
      <button class="btn btn-outline btn-small" data-action="clear-filters">Limpiar filtros</button>
    </div>
    <div class="order-list">${state.orders.length ? state.orders.map(renderOrderCard).join("") : `<div class="empty-state"><strong>No encontramos pedidos</strong>Prueba con otros filtros o registra un nuevo pedido.</div>`}</div></section>`;
}

function renderOrderCard(order) {
  const assignedToAdmin = order.rider_role === "admin";
  const title = assignedToAdmin ? "Administrador" : escapeHtml(order.customer_name);
  const details = state.user.role === "admin"
    ? `${comandaIcon("🏍️")} Motorizado: ${escapeHtml(order.rider_name)}`
    : `${comandaIcon("📱")} ${escapeHtml(order.delivery_phone || order.customer_phone)}`;
  return `<article class="order-card">
    <div><div class="order-code">${comandaIcon("🆔")} ${escapeHtml(order.code)}</div><h3>${comandaIcon("👤")} ${title}</h3><p>${comandaIcon("📅")} ${dateTime(order.created_at)}${assignedToAdmin ? "" : `<br>${details}`}</p></div>
    <div class="order-place"><span><b>${comandaIcon("📍")} Recojo</b> · ${escapeHtml(order.pickup_address)}</span><span><b>${comandaIcon("🏠")} Entrega</b> · ${escapeHtml(order.delivery_address)}</span><span><b>${comandaIcon("💳")} Pago</b> · ${paymentBadge(order)}</span></div>
    <div><span class="status status-${statusClass(order.status)}">${comandaIcon(orderStatusIcon(order.status))} ${escapeHtml(order.status)}</span><div class="order-price" style="margin-top:8px">${comandaIcon("💵")} S/ ${Number(order.fee).toFixed(2)}</div></div>
    <div class="order-actions"><button class="btn btn-outline btn-small" data-action="details" data-id="${order.id}">Ver detalle</button></div>
  </article>`;
}

function renderOrderForm() {
  const activeRiders = orderAssignees().filter((rider) => rider.active);
  return `<section class="panel">
    <div class="panel-heading"><div><h2>Registrar pedido</h2><p>Completa los datos y elige a la persona responsable de la entrega.</p></div></div>
    <form id="order-form">
      <div class="form-grid">
        <div class="field"><label for="customer-name">Cliente, restaurante o negocio *</label><input id="customer-name" name="customerName" maxlength="120" required placeholder="Persona, restaurante, tienda u otro negocio"></div>
        <div class="field"><label for="receipt-type">Comprobante de compra</label><select id="receipt-type" name="receiptType"><option value="">Sin especificar</option><option>Boleta</option><option>Factura</option></select></div>
        <div class="form-section-title">🛍️ Compra / recojo</div>
        <div class="field"><label for="pickup-phone">Teléfono de compra/recojo *</label><input id="pickup-phone" name="pickupPhone" type="tel" maxlength="30" required placeholder="Ej. 987 654 321"></div>
        <div class="field"><label for="pickup">Dirección de recojo *</label><input id="pickup" name="pickupAddress" maxlength="300" required placeholder="Calle, número, distrito"></div>
        <div class="form-section-title">📦 Entrega</div>
        <div class="field"><label for="delivery-phone">Teléfono de entrega *</label><input id="delivery-phone" name="deliveryPhone" type="tel" maxlength="30" required placeholder="Ej. 987 654 321"></div>
        <div class="field"><label for="delivery">Dirección de entrega *</label><input id="delivery" name="deliveryAddress" maxlength="300" required placeholder="Calle, número, distrito"></div>
        <div class="field"><label for="reference">Referencia <span class="field-hint">(opcional)</span></label><input id="reference" name="reference" maxlength="300" placeholder="Piso, color de puerta, indicaciones"></div>
        <div class="field"><label for="fee">Tarifa de delivery (S/) *</label><input id="fee" name="fee" type="number" min="0" max="100000" step="0.01" required placeholder="0.00"></div>
        <div class="field span-two"><label for="description">Descripción del pedido <span class="field-hint">(opcional)</span></label><textarea id="description" name="description" maxlength="1000" placeholder="¿Qué debe transportar el motorizado?"></textarea></div>
        <div class="field span-two"><label for="order-rider">Responsable de la entrega *</label><select id="order-rider" name="riderId" required>${activeRiders.map((rider) => `<option value="${rider.id}">${escapeHtml(rider.name)}</option>`).join("")}</select></div>
      </div>
      <div class="form-footer"><button type="button" class="btn btn-outline" data-action="cancel-new-order">Cancelar</button><button type="submit" class="btn btn-primary">Guardar pedido</button></div>
    </form></section>`;
}

function renderRiders() {
  const paymentRider = state.riders.find((rider) => String(rider.id) === String(state.paymentRiderId));
  return `${pageHeading("Motorizados", "Administra las cuentas que pueden recibir pedidos.", `<button class="btn btn-primary" data-action="show-rider-form">＋ Nueva cuenta</button>`)}
    <section class="panel">
      <div id="rider-form-container"></div>
      <div class="rider-list">${state.riders.length
        ? state.riders.map(renderRiderRow).join("")
        : `<div class="empty-state"><strong>Aún no hay motorizados</strong>Crea una cuenta para empezar a asignar pedidos.</div>`}
      </div>
    </section>
    ${paymentRider ? renderPaymentPanel(paymentRider) : ""}`;
}

function renderRiderRow(rider) {
  const password = rider.assignedPassword;
  return `<article class="rider-row">
    <div class="rider-info">
      <div class="avatar" aria-hidden="true">${escapeHtml(rider.name.trim().slice(0, 1).toUpperCase())}</div>
      <dl class="rider-details">
        <div><dt>Nombre del motorizado</dt><dd>${escapeHtml(rider.name)}</dd></div>
        <div><dt>Usuario</dt><dd>${escapeHtml(rider.username)}</dd></div>
        <div>
          <dt>${password === undefined ? "Contraseña" : "Contraseña asignada en esta sesión"}</dt>
          ${password === undefined
            ? "<dd>Cámbiala para verla</dd>"
            : `<dd class="rider-password">${escapeHtml(password)}</dd>`}
        </div>
        <div><dt>Estado</dt><dd><span class="rider-state ${rider.active ? "active" : "inactive"}">${rider.active ? "Activo" : "Desactivado"}</span></dd></div>
      </dl>
    </div>
    <div class="rider-actions">
      <button type="button" class="btn btn-outline btn-small" data-action="show-payment" data-id="${rider.id}">Abonos</button>
      <button type="button" class="btn btn-outline btn-small" data-action="change-rider-password" data-id="${rider.id}" data-name="${escapeHtml(rider.name)}">Cambiar contraseña</button>
      <button type="button" class="btn btn-danger btn-small" data-action="delete-rider" data-id="${rider.id}" data-name="${escapeHtml(rider.name)}">Eliminar</button>
    </div>
  </article>`;
}

function renderPaymentPanel(rider) {
  return `<section class="panel payment-panel">
    <div class="panel-heading"><div><h2>Abonos de ${escapeHtml(rider.name)}</h2><p>Saldo pendiente: <strong>${soles(rider.company_due)}</strong> · Comisión generada: ${soles(rider.company_accrued)}</p></div><button class="btn btn-outline btn-small" data-action="hide-payment">Cerrar</button></div>
    <form id="payment-form">
      <div class="form-grid">
        <div class="field"><label for="payment-amount">Abono (S/) *</label><input id="payment-amount" name="amount" type="number" min="0.01" max="${Number(rider.company_due).toFixed(2)}" step="0.01" required ${Number(rider.company_due) <= 0 ? "disabled" : ""}></div>
        <div class="field"><label for="payment-note">Nota <span class="field-hint">(opcional)</span></label><input id="payment-note" name="note" maxlength="300" placeholder="Referencia o comentario"></div>
      </div>
      <div class="form-footer"><button class="btn btn-primary" type="submit" ${Number(rider.company_due) <= 0 ? "disabled" : ""}>Registrar abono</button></div>
    </form>
    <hr class="divider"><div class="panel-heading"><div><h2>Últimos abonos</h2><p>Registro de pagos a la empresa</p></div></div>
    ${state.paymentHistory.length ? `<div class="activity-list">${state.paymentHistory.map((payment) => `<div class="activity-row"><div><strong>${soles(payment.amount)}${payment.note ? ` · ${escapeHtml(payment.note)}` : ""}</strong><span>${dateTime(payment.paid_at)} · Registrado por ${escapeHtml(payment.recorded_by)}</span></div></div>`).join("")}</div>` : `<div class="empty-state"><strong>Sin abonos registrados</strong>Los pagos aparecerán aquí.</div>`}
  </section>`;
}

function renderRiderForm() {
  return `<form id="rider-form"><hr class="divider"><div class="panel-heading"><div><h2>Nueva cuenta de motorizado</h2><p>La contraseña debe tener al menos 12 caracteres.</p></div></div>
    <div class="form-grid"><div class="field"><label for="rider-name">Nombre completo *</label><input id="rider-name" name="name" maxlength="120" required></div><div class="field"><label for="rider-username">Usuario *</label><input id="rider-username" name="username" minlength="3" maxlength="40" pattern="[A-Za-z0-9._-]+" required></div><div class="field span-two"><label for="rider-password">Contraseña inicial *</label><input id="rider-password" name="password" type="password" minlength="12" autocomplete="new-password" required></div></div>
    <div class="form-footer"><button type="button" class="btn btn-outline" data-action="hide-rider-form">Cancelar</button><button class="btn btn-primary" type="submit">Crear cuenta</button></div><hr class="divider"></form>`;
}

function renderPasswordModal() {
  if (state.passwordDialog.type === "credentials") {
    const { rider, password } = state.passwordDialog;
    return `<div class="modal-backdrop password-modal-backdrop"><section class="modal password-modal" role="dialog" aria-modal="true" aria-labelledby="password-modal-title">
      <div class="modal-header"><div><h2 id="password-modal-title">Datos de acceso</h2><p>La contraseña sigue visible en la ficha mientras esta sesión esté activa.</p></div><button class="icon-button" data-action="close-password" aria-label="Cerrar">×</button></div>
      <dl>
        <dt>Nombre</dt><dd>${escapeHtml(rider.name)}</dd>
        <dt>Usuario</dt><dd>${escapeHtml(rider.username)}</dd>
        <dt>Estado</dt><dd>${rider.active ? "Activo" : "Desactivado"}</dd>
      </dl>
      <div class="field"><label for="saved-rider-password">Contraseña</label><input id="saved-rider-password" type="text" value="${escapeHtml(password)}" readonly></div>
      <div class="modal-actions"><button type="button" class="btn btn-primary" data-action="close-password">Cerrar</button></div>
    </section></div>`;
  }
  const isSelf = state.passwordDialog.type === "self";
  const title = isSelf ? "Cambiar mi contraseña" : `Cambiar contraseña de ${escapeHtml(state.passwordDialog.name)}`;
  const note = isSelf
    ? "Por seguridad, confirma tu contraseña actual. La nueva debe tener al menos 5 caracteres."
    : "La nueva contraseña debe tener al menos 5 caracteres. Podrás verla al guardar y se cerrarán las sesiones del motorizado.";
  return `<div class="modal-backdrop password-modal-backdrop" data-action="password-backdrop"><section class="modal password-modal" role="dialog" aria-modal="true" aria-labelledby="password-modal-title">
    <div class="modal-header"><div><h2 id="password-modal-title">${title}</h2><p>${note}</p></div><button class="icon-button" data-action="close-password" aria-label="Cerrar">×</button></div>
    <form id="password-change-form">
      ${isSelf ? `<div class="field"><label for="current-password">Contraseña actual *</label><input id="current-password" name="currentPassword" type="password" autocomplete="current-password" required></div>` : ""}
      <div class="field"><label for="new-password">Nueva contraseña *</label><input id="new-password" name="newPassword" type="password" minlength="5" maxlength="128" autocomplete="new-password" required></div>
      <div class="field"><label for="confirm-password">Confirmar nueva contraseña *</label><input id="confirm-password" name="confirmPassword" type="password" minlength="5" maxlength="128" autocomplete="new-password" required></div>
      <div class="modal-actions"><button type="button" class="btn btn-outline" data-action="close-password">Cancelar</button><button type="submit" class="btn btn-primary">Guardar contraseña</button></div>
    </form>
  </section></div>`;
}

function renderModal() {
  const order = state.modal;
  const admin = state.user.role === "admin";
  const assignedToAdmin = order.rider_role === "admin";
  if (admin && state.editingOrder) return renderOrderEditModal(order);
  return `<div class="modal-backdrop" data-action="backdrop"><section class="modal comanda-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
    <div class="modal-header"><div><div class="order-code">${comandaIcon("🆔")} ${escapeHtml(order.code)}</div><h2 id="modal-title">${comandaIcon("👤")} ${assignedToAdmin ? "Administrador" : escapeHtml(order.customer_name)}</h2><p>${comandaIcon("📅")} Registrado ${dateTime(order.created_at)}</p></div><button class="icon-button" data-action="close-modal" aria-label="Cerrar">×</button></div>
    <div class="detail-grid">
      <div class="detail-item"><span>${comandaIcon("📞")} Teléfono de compra/recojo</span><strong>${escapeHtml(order.pickup_phone || order.customer_phone)}</strong></div><div class="detail-item"><span>${comandaIcon("📱")} Teléfono de entrega</span><strong>${escapeHtml(order.delivery_phone || order.customer_phone)}</strong></div>
      <div class="detail-item"><span>${comandaIcon("📍")} Dirección de recojo</span><strong>${escapeHtml(order.pickup_address)}</strong></div><div class="detail-item"><span>${comandaIcon("🏠")} Dirección de entrega</span><strong>${escapeHtml(order.delivery_address)}</strong></div>
      <div class="detail-item"><span>${comandaIcon("🧾")} Comprobante de compra</span><strong>${escapeHtml(order.receipt_type || "Sin especificar")}</strong></div><div class="detail-item"><span>${comandaIcon("💵")} Tarifa</span><strong>S/ ${Number(order.fee).toFixed(2)}</strong></div>
      <div class="detail-item"><span>${comandaIcon("🚩")} Referencia</span><strong>${escapeHtml(order.reference || "Sin referencia")}</strong></div><div class="detail-item"><span>${assignedToAdmin ? `${comandaIcon("👤")} Cliente` : `${comandaIcon("🏍️")} Motorizado`}</span><strong>${escapeHtml(assignedToAdmin ? order.customer_name : order.rider_name)}</strong></div>
      <div class="detail-item full"><span>${comandaIcon("📝")} Descripción</span><strong>${escapeHtml(order.description || "Sin descripción")}</strong></div>
      <div class="detail-item"><span>${comandaIcon("💳")} Forma de pago</span><strong>${paymentBadge(order)}</strong></div>
      <div class="detail-item"><span>Estado actual</span><strong><span class="status status-${statusClass(order.status)}">${comandaIcon(orderStatusIcon(order.status))} ${escapeHtml(order.status)}</span></strong></div>
      <div class="detail-item"><span>${comandaIcon("🕐")} Entregado</span><strong>${dateTime(order.delivered_at)}</strong></div>
    </div>
    ${admin ? `<div class="modal-actions"><button class="btn btn-outline" data-action="close-modal">Cerrar</button><div class="modal-actions-right"><button class="btn btn-primary" data-action="edit-order">Editar pedido</button><button class="btn btn-danger" data-action="delete-order">Eliminar pedido</button><button class="btn btn-dark" data-action="share">Compartir por WhatsApp</button></div></div>` : `
      <div class="field"><label for="detail-status">Estado del pedido</label><select id="detail-status">${["Pendiente", "En camino", "Entregado", "Cancelado"].map((status) => `<option${order.status === status ? " selected" : ""}>${status}</option>`).join("")}</select></div>
      <div class="field${order.status === "Entregado" ? "" : " hidden"}" id="delivery-payment-field"><label for="delivery-payment-method">Forma de pago *</label><select id="delivery-payment-method" ${order.payment_method ? "disabled" : ""}><option value="">Selecciona Yape o Efectivo</option>${["Yape", "Efectivo"].map((method) => `<option value="${method}"${order.payment_method === method ? " selected" : ""}>${method}</option>`).join("")}</select>${order.payment_method ? `<span class="field-hint">La forma de pago ya registrada no se puede cambiar.</span>` : ""}</div>
      <div class="modal-actions"><button class="btn btn-outline" data-action="close-modal">Cerrar</button><div class="modal-actions-right"><button class="btn btn-primary" data-action="save-status">Actualizar estado</button><button class="btn btn-dark" data-action="share">Compartir por WhatsApp</button></div></div>`}
  </section></div>`;
}

function renderOrderEditModal(order) {
  const isAssigned = (rider) => String(rider.id) === String(order.rider_id);
  const assignedRiders = orderAssignees().filter((rider) => rider.active || isAssigned(rider));
  if (!assignedRiders.some(isAssigned)) {
    assignedRiders.push({ id: order.rider_id, name: order.rider_role === "admin" ? "Administrador" : order.rider_name, active: true });
  }
  return `<div class="modal-backdrop" data-action="backdrop"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="edit-order-title">
    <div class="modal-header"><div><div class="order-code">${escapeHtml(order.code)}</div><h2 id="edit-order-title">Editar pedido</h2><p>Los cambios en tarifa, motorizado y forma de pago se reflejarán en los saldos.</p></div><button class="icon-button" data-action="close-modal" aria-label="Cerrar">×</button></div>
    <form id="edit-order-form">
      <div class="form-grid">
        <div class="field"><label for="edit-customer-name">Cliente, restaurante o negocio *</label><input id="edit-customer-name" name="customerName" maxlength="120" required value="${escapeHtml(order.customer_name)}"></div>
        <div class="field"><label for="edit-receipt-type">Comprobante de compra</label><select id="edit-receipt-type" name="receiptType"><option value=""${order.receipt_type ? "" : " selected"}>Sin especificar</option>${["Boleta", "Factura"].map((item) => `<option${order.receipt_type === item ? " selected" : ""}>${item}</option>`).join("")}</select></div>
        <div class="form-section-title">🛍️ Compra / recojo</div>
        <div class="field"><label for="edit-pickup-phone">Teléfono de compra/recojo *</label><input id="edit-pickup-phone" name="pickupPhone" type="tel" maxlength="30" required value="${escapeHtml(order.pickup_phone || order.customer_phone)}"></div>
        <div class="field"><label for="edit-pickup">Dirección de recojo *</label><input id="edit-pickup" name="pickupAddress" maxlength="300" required value="${escapeHtml(order.pickup_address)}"></div>
        <div class="form-section-title">📦 Entrega</div>
        <div class="field"><label for="edit-delivery-phone">Teléfono de entrega *</label><input id="edit-delivery-phone" name="deliveryPhone" type="tel" maxlength="30" required value="${escapeHtml(order.delivery_phone || order.customer_phone)}"></div>
        <div class="field"><label for="edit-delivery">Dirección de entrega *</label><input id="edit-delivery" name="deliveryAddress" maxlength="300" required value="${escapeHtml(order.delivery_address)}"></div>
        <div class="field"><label for="edit-reference">Referencia</label><input id="edit-reference" name="reference" maxlength="300" value="${escapeHtml(order.reference || "")}"></div>
        <div class="field"><label for="edit-fee">Tarifa de delivery (S/) *</label><input id="edit-fee" name="fee" type="number" min="0" max="100000" step="0.01" required value="${Number(order.fee).toFixed(2)}"></div>
        <div class="field"><label for="edit-rider">Responsable de la entrega *</label><select id="edit-rider" name="riderId" required>${assignedRiders.map((rider) => `<option value="${rider.id}"${isAssigned(rider) ? " selected" : ""}>${escapeHtml(rider.name)}${rider.active ? "" : " (desactivado)"}</option>`).join("")}</select></div>
        <div class="field"><label for="edit-status">Estado *</label><select id="edit-status" name="status" required>${["Pendiente", "En camino", "Entregado", "Cancelado"].map((status) => `<option${order.status === status ? " selected" : ""}>${status}</option>`).join("")}</select></div>
        <div class="field${order.status === "Entregado" ? "" : " hidden"}" id="edit-payment-field"><label for="edit-payment-method">Forma de pago *</label><select id="edit-payment-method" name="paymentMethod" ${order.status === "Entregado" ? "required" : ""}><option value="">Selecciona Yape o Efectivo</option>${["Yape", "Efectivo"].map((method) => `<option value="${method}"${order.payment_method === method ? " selected" : ""}>${method}</option>`).join("")}</select></div>
        <div class="field span-two"><label for="edit-description">Descripción del pedido <span class="field-hint">(opcional)</span></label><textarea id="edit-description" name="description" maxlength="1000">${escapeHtml(order.description || "")}</textarea></div>
      </div>
      <div class="form-footer"><button type="button" class="btn btn-outline" data-action="cancel-edit">Cancelar</button><button type="submit" class="btn btn-primary">Guardar cambios</button></div>
    </form>
  </section></div>`;
}

function selectOrderTab(tab) {
  state.orderTab = tab;
  app.querySelectorAll("[data-order-tab]").forEach((button) => {
    const selected = button.dataset.orderTab === tab;
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
    app.querySelector(`#${button.getAttribute("aria-controls")}`).hidden = !selected;
  });
  app.querySelector(`#orders-tab-${tab}`).focus();
}

function attachPageEvents() {
  app.querySelectorAll("[data-page]").forEach((button) => button.addEventListener("click", async () => {
    state.page = button.dataset.page;
    const openOrderForm = button.hasAttribute("data-open-order-form");
    state.orderTab = openOrderForm ? "new" : "list";
    state.modal = null;
    state.editingOrder = false;
    await render();
    if (openOrderForm) app.querySelector("#orders-tab-new")?.focus();
  }));
  app.querySelectorAll("[data-order-tab]").forEach((button) => {
    button.addEventListener("click", () => selectOrderTab(button.dataset.orderTab));
    button.addEventListener("keydown", (event) => {
      const otherTab = button.dataset.orderTab === "list" ? "new" : "list";
      const targetTab = { ArrowLeft: otherTab, ArrowRight: otherTab, Home: "list", End: "new" }[event.key];
      if (!targetTab) return;
      event.preventDefault();
      selectOrderTab(targetTab);
    });
  });
  app.querySelector('[data-action="logout"]')?.addEventListener("click", logout);
  app.querySelector('[data-action="change-own-password"]')?.addEventListener("click", async () => {
    state.passwordDialog = { type: "self" };
    await render();
  });
  const orderForm = app.querySelector("#order-form");
  orderForm?.addEventListener("submit", createOrder);
  orderForm?.querySelector('[data-action="cancel-new-order"]').addEventListener("click", () => {
    orderForm.reset();
    selectOrderTab("list");
  });
  app.querySelector("#rider-form")?.addEventListener("submit", createRider);
  app.querySelector("#payment-form")?.addEventListener("submit", createPayment);
  app.querySelectorAll('[data-action="change-rider-password"]').forEach((button) => {
    button.addEventListener("click", async () => {
      if (!window.confirm(`¿Cambiar la contraseña de ${button.dataset.name}? Se cerrarán sus sesiones activas.`)) return;
      state.passwordDialog = {
        type: "rider",
        id: button.dataset.id,
        name: button.dataset.name,
      };
      await render();
    });
  });
  app.querySelector('[data-action="show-rider-form"]')?.addEventListener("click", () => {
    document.querySelector("#rider-form-container").innerHTML = renderRiderForm();
    document.querySelector("#rider-form").addEventListener("submit", createRider);
    document.querySelector('[data-action="hide-rider-form"]').addEventListener("click", () => {
      document.querySelector("#rider-form-container").innerHTML = "";
    });
  });
  app.querySelectorAll('[data-action="delete-rider"]').forEach((button) => button.addEventListener("click", () => deleteRider(button)));
  app.querySelectorAll('[data-action="show-payment"]').forEach((button) => button.addEventListener("click", () => showPayments(button.dataset.id)));
  app.querySelector('[data-action="hide-payment"]')?.addEventListener("click", async () => {
    state.paymentRiderId = null;
    state.paymentHistory = [];
    await render();
  });
  app.querySelectorAll('[data-action="details"]').forEach((button) => button.addEventListener("click", () => openOrder(button.dataset.id)));
  app.querySelector('[data-action="download-report"]')?.addEventListener("click", downloadReport);
  app.querySelector('[data-action="clear-filters"]')?.addEventListener("click", clearFilters);
  app.querySelector("#summary-month")?.addEventListener("change", async (event) => {
    state.summaryMonth = event.currentTarget.value;
    await render();
  });
  ["q", "from", "to", "status", "riderId"].forEach((key) => {
    const input = document.querySelector(`#filter-${key}`);
    if (key === "q") {
      input?.addEventListener("input", debounce(async () => {
        state.filters.q = input.value;
        try {
          await loadOrders();
          const list = document.querySelector(".order-list");
          if (list) list.innerHTML = state.orders.length
            ? state.orders.map(renderOrderCard).join("")
            : `<div class="empty-state"><strong>No encontramos pedidos</strong>Prueba con otros filtros o registra un nuevo pedido.</div>`;
          list?.querySelectorAll('[data-action="details"]').forEach((button) => {
            button.addEventListener("click", () => openOrder(button.dataset.id));
          });
        } catch (error) {
          toast(error.message, true);
        }
      }, 280));
      return;
    }
    input?.addEventListener("change", async () => {
      state.filters[key] = input.value;
      await render();
    });
  });
  attachModalEvents();
  attachPasswordModalEvents();
  attachDashboardTilt();
}

function attachDashboardTilt() {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
  app.querySelectorAll("[data-dashboard-tilt]").forEach((card) => {
    card.addEventListener("pointermove", (event) => {
      const bounds = card.getBoundingClientRect();
      const x = Math.max(-1, Math.min(1, ((event.clientX - bounds.left) / bounds.width - 0.5) * 2));
      const y = Math.max(-1, Math.min(1, ((event.clientY - bounds.top) / bounds.height - 0.5) * 2));
      card.style.setProperty("--dashboard-tilt-x", `${(-y * 5).toFixed(2)}deg`);
      card.style.setProperty("--dashboard-tilt-y", `${(x * 6).toFixed(2)}deg`);
    });
    card.addEventListener("pointerleave", () => {
      card.style.setProperty("--dashboard-tilt-x", "0deg");
      card.style.setProperty("--dashboard-tilt-y", "0deg");
    });
  });
}

function debounce(callback, delay) {
  let timer;
  return (...args) => { clearTimeout(timer); timer = setTimeout(() => callback(...args), delay); };
}

async function createOrder(event) {
  event.preventDefault();
  const button = event.currentTarget.querySelector('[type="submit"]');
  button.disabled = true;
  try {
    const data = Object.fromEntries(new FormData(event.currentTarget));
    if (data.riderId) data.riderId = Number(data.riderId);
    data.fee = Number(data.fee);
    const response = await api("/api/orders", { method: "POST", body: JSON.stringify(data) });
    const { order } = await response.json();
    toast(`Pedido ${order.code} guardado correctamente.`);
    state.modal = order;
    state.page = "orders";
    state.orderTab = "list";
    await render();
  } catch (error) {
    toast(error.message, true);
    button.disabled = false;
  }
}

async function createRider(event) {
  event.preventDefault();
  const admin = state.user;
  const button = event.currentTarget.querySelector('[type="submit"]');
  button.disabled = true;
  try {
    const data = Object.fromEntries(new FormData(event.currentTarget));
    const { rider } = await (await api("/api/riders", { method: "POST", body: JSON.stringify(data) })).json();
    if (state.user !== admin) return;
    state.passwordDialog = { type: "credentials", rider, password: data.password };
    toast("Cuenta de motorizado creada correctamente.");
    await render();
  } catch (error) {
    toast(error.message, true);
    button.disabled = false;
  }
}

async function showPayments(riderId) {
  try {
    const data = await (await api(`/api/riders/${riderId}/payments`)).json();
    state.paymentRiderId = riderId;
    state.paymentHistory = data.payments;
    await render();
  } catch (error) {
    toast(error.message, true);
  }
}

async function createPayment(event) {
  event.preventDefault();
  const button = event.currentTarget.querySelector('[type="submit"]');
  button.disabled = true;
  try {
    const data = Object.fromEntries(new FormData(event.currentTarget));
    data.amount = Number(data.amount);
    await api(`/api/riders/${state.paymentRiderId}/payments`, {
      method: "POST",
      body: JSON.stringify(data),
    });
    const history = await (await api(`/api/riders/${state.paymentRiderId}/payments`)).json();
    state.paymentHistory = history.payments;
    toast(`Abono de ${soles(data.amount)} registrado correctamente.`);
    await render();
  } catch (error) {
    toast(error.message, true);
    button.disabled = false;
  }
}

async function deleteRider(button) {
  if (!window.confirm(`¿Eliminar definitivamente la cuenta de ${button.dataset.name}? Solo se puede eliminar si no tiene pedidos ni abonos asociados.`)) return;
  button.disabled = true;
  try {
    const result = await (await api(`/api/riders/${button.dataset.id}`, { method: "DELETE" })).json();
    if (String(state.paymentRiderId) === String(button.dataset.id)) {
      state.paymentRiderId = null;
      state.paymentHistory = [];
    }
    toast(result.message);
    await render();
  } catch (error) {
    toast(error.message, true);
    button.disabled = false;
  }
}

async function openOrder(id) {
  try {
    state.modal = (await (await api(`/api/orders/${id}`)).json()).order;
    state.editingOrder = false;
    await render();
  } catch (error) { toast(error.message, true); }
}

function attachModalEvents() {
  const backdrop = app.querySelector(".modal-backdrop");
  if (!backdrop) return;
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop || event.target.closest('[data-action="close-modal"]')) {
      state.modal = null;
      state.editingOrder = false;
      render();
    }
  });
  app.querySelector("#edit-order-form")?.addEventListener("submit", saveOrderEdits);
  app.querySelector('[data-action="edit-order"]')?.addEventListener("click", async () => {
    state.editingOrder = true;
    await render();
  });
  app.querySelector('[data-action="cancel-edit"]')?.addEventListener("click", async () => {
    state.editingOrder = false;
    await render();
  });
  app.querySelector('[data-action="delete-order"]')?.addEventListener("click", deleteOrder);
  app.querySelector('[data-action="save-status"]')?.addEventListener("click", saveStatus);
  app.querySelector("#detail-status")?.addEventListener("change", (event) => {
    document.querySelector("#delivery-payment-field")
      ?.classList.toggle("hidden", event.currentTarget.value !== "Entregado");
  });
  app.querySelector("#edit-status")?.addEventListener("change", (event) => {
    const delivered = event.currentTarget.value === "Entregado";
    document.querySelector("#edit-payment-field")?.classList.toggle("hidden", !delivered);
    const paymentMethod = document.querySelector("#edit-payment-method");
    if (paymentMethod) paymentMethod.required = delivered;
  });
  app.querySelector('[data-action="share"]')?.addEventListener("click", shareOrder);
}

function attachPasswordModalEvents() {
  const backdrop = app.querySelector(".password-modal-backdrop");
  if (!backdrop) return;
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop || event.target.closest('[data-action="close-password"]')) {
      state.passwordDialog = null;
      render();
    }
  });
  app.querySelector("#password-change-form")?.addEventListener("submit", submitPasswordChange);
}

async function submitPasswordChange(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('[type="submit"]');
  const data = Object.fromEntries(new FormData(form));
  if (data.newPassword.length < 5) {
    toast("La nueva contraseña debe tener al menos 5 caracteres.", true);
    return;
  }
  if (data.newPassword !== data.confirmPassword) {
    toast("Las contraseñas no coinciden.", true);
    return;
  }
  button.disabled = true;
  const admin = state.user;
  const { type, id } = state.passwordDialog;
  const isSelf = type === "self";
  const body = {
    newPassword: data.newPassword,
    confirmPassword: data.confirmPassword,
    ...(isSelf ? { currentPassword: data.currentPassword } : {}),
  };
  const url = isSelf ? "/api/account/password" : `/api/riders/${id}/password`;
  try {
    const result = await (await api(url, { method: "PATCH", body: JSON.stringify(body) })).json();
    if (state.user !== admin) return;
    const rider = isSelf ? null : state.riders.find((account) => String(account.id) === String(id));
    state.passwordDialog = !isSelf && rider
      ? { type: "credentials", rider, password: data.newPassword }
      : null;
    toast(result.message);
    await render();
  } catch (error) {
    toast(error.message, true);
    button.disabled = false;
  }
}

async function saveStatus() {
  try {
    const status = document.querySelector("#detail-status").value;
    const body = { status };
    if (status === "Entregado") body.paymentMethod = document.querySelector("#delivery-payment-method").value;
    state.modal = (await (await api(`/api/orders/${state.modal.id}/status`, {
      method: "PATCH", body: JSON.stringify(body),
    })).json()).order;
    toast("Estado del pedido actualizado.");
    await render();
  } catch (error) { toast(error.message, true); }
}

async function saveOrderEdits(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('[type="submit"]');
  button.disabled = true;
  try {
    const data = Object.fromEntries(new FormData(form));
    data.fee = Number(data.fee);
    data.riderId = Number(data.riderId);
    state.modal = (await (await api(`/api/orders/${state.modal.id}`, {
      method: "PATCH", body: JSON.stringify(data),
    })).json()).order;
    state.editingOrder = false;
    toast("Pedido actualizado correctamente. Los saldos se recalcularon.");
    await render();
  } catch (error) {
    toast(error.message, true);
    button.disabled = false;
  }
}

async function deleteOrder() {
  const order = state.modal;
  if (!window.confirm(`¿Eliminar permanentemente el pedido ${order.code}? Esta acción también actualizará los saldos.`)) return;
  try {
    await api(`/api/orders/${order.id}`, { method: "DELETE" });
    state.modal = null;
    state.editingOrder = false;
    toast(`Pedido ${order.code} eliminado.`);
    await render();
  } catch (error) { toast(error.message, true); }
}

function shareOrder() {
  const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  window.open(createWhatsAppUrl(state.modal, { mobile }), "_blank", "noopener,noreferrer");
}

async function downloadReport() {
  const month = document.querySelector("#report-month").value;
  if (!month) return toast("Selecciona el mes del reporte.", true);
  const params = new URLSearchParams({ month });
  const riderId = document.querySelector("#report-rider")?.value;
  if (riderId) params.set("riderId", riderId);
  try {
    const response = await api(`/api/reports/monthly?${params}`);
    const blob = await response.blob();
    const disposition = response.headers.get("Content-Disposition") || "";
    const filename = disposition.match(/filename="([^"]+)"/)?.[1] || `FENIX_Pedidos_${month}.xlsx`;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    toast("Reporte Excel descargado.");
  } catch (error) { toast(error.message, true); }
}

async function clearFilters() {
  state.filters = {};
  await render();
}

async function logout() {
  try {
    await api("/api/logout", { method: "POST" });
    state.user = null;
    state.page = "home";
    state.orderTab = "list";
    state.filters = {};
    state.modal = null;
    state.editingOrder = false;
    state.passwordDialog = null;
    state.ownPassword = null;
    state.riders = [];
    state.orders = [];
    state.riderSummary = null;
    state.paymentRiderId = null;
    state.paymentHistory = [];
    showLogin();
  } catch (error) { toast(error.message, true); }
}

async function boot() {
  try {
    state.user = (await (await api("/api/me")).json()).user;
    await render();
  } catch {
    state.user = null;
    showLogin();
  }
}

boot();
