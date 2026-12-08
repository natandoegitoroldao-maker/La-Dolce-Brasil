// ============================================================================
// LA DOLCE BRASIL — Web App de Pedidos Mobile-First (UI Estilo iFood)
// Segurança: ZERO chaves privadas neste arquivo. Apenas chaves públicas.
// ============================================================================

// ============================================================================
// 1. CONFIGURAÇÃO CENTRAL
// ============================================================================
const CONFIG = {
  SUPABASE_URL: "https://qsbqiqzrpjzkgebeiivn.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_DyaWG5Jjk_2ybuekRgkvIw_C2dHrS67",
  STORE_WHATSAPP: "5521995577207",

  // Taxa fixa padrão para entrega local (defina como 0 ou null para desativar)
  LOCAL_DELIVERY_FEE: 8.0,

  // Modalidades de entrega / retirada (espelhadas em /supabase/functions/create-order/index.ts)
  DELIVERY_OPTIONS: [
    {
      id: "retirada",
      label: "Retirada no Local",
      subtitle: "Combine o horário pelo WhatsApp após o Pix",
      fee: 0.0,
      requiresAddress: false,
      isFreightToArrange: false,
    },
    {
      id: "entrega-local",
      label: "Entrega Local (Taxa padrão)",
      subtitle: "Entrega via Delivery / Encomenda na região local",
      fee: 8.0,
      requiresAddress: true,
      isFreightToArrange: false,
    },
    {
      id: "frete-a-combinar",
      label: "Entrega em Outra Região / Encomenda de Longe",
      subtitle: "Frete a combinar via WhatsApp conforme sua região",
      fee: 0.0,
      requiresAddress: true,
      isFreightToArrange: true,
    },
  ],
};

function getDeliveryOptions() {
  const localFee = Number(CONFIG.LOCAL_DELIVERY_FEE || 0);
  return CONFIG.DELIVERY_OPTIONS.filter((opt) => {
    if (opt.id === "entrega-local") return localFee > 0;
    return true;
  }).map((opt) =>
    opt.id === "entrega-local" ? { ...opt, fee: localFee } : opt,
  );
}

// ============================================================================
// 2. CATÁLOGO OFICIAL (Espelhado em /supabase/functions/create-order/index.ts)
// ============================================================================
const PRODUCTS = [
  {
    id: "fome-de-palha",
    name: "Fome de Palha",
    badge: "Mais pedida",
    weight: "120g · Escolha 2 unidades de 60g",
    unitsRequired: 2,
    description:
      "Nossa palha italiana artesanal no tamanho ideal para matar a vontade. Escolha até 2 sabores frescos.",
    price: 14.7,
    image: "",
  },
  {
    id: "caixa-degustacao",
    name: "Caixa Degustação",
    badge: "Ideal para dividir",
    weight: "240g · Escolha 4 unidades de 60g",
    unitsRequired: 4,
    description:
      "Perfeita para experimentar nossos sabores artesanais produzidos no dia e compartilhar.",
    price: 27.9,
    image: "",
  },
  {
    id: "caixa-mimo",
    name: "Caixa Mimo",
    badge: "Presenteável",
    weight: "480g · Escolha 8 unidades de 60g",
    unitsRequired: 8,
    description:
      "Caixa sofisticada da La Dolce Brasil com 8 unidades de 60g montadas do seu jeito para presentear ou se mimar.",
    price: 47.9,
    image: "",
  },
];

// Metadados visuais dos status dos pedidos
const ORDER_STATUS_META = {
  pending: {
    label: "Aguardando Pix",
    badgeClass: "bg-amber-100 text-amber-900 border-amber-200",
    stepIndex: -1,
  },
  paid: {
    label: "Pago / Recebido",
    badgeClass: "bg-emerald-100 text-emerald-900 border-emerald-200",
    stepIndex: 0,
  },
  deposit_paid: {
    label: "Sinal 50% Pago",
    badgeClass: "bg-indigo-100 text-indigo-900 border-indigo-200",
    stepIndex: 0,
  },
  preparing: {
    label: "Em Preparo",
    badgeClass: "bg-orange-100 text-orange-900 border-orange-200",
    stepIndex: 1,
  },
  out_for_delivery: {
    label: "Saiu para Entrega",
    badgeClass: "bg-blue-100 text-blue-900 border-blue-200",
    stepIndex: 2,
  },
  delivered: {
    label: "Entregue",
    badgeClass: "bg-success text-white border-success",
    stepIndex: 3,
  },
};

const ORDER_STEPS = [
  { key: "paid", shortLabel: "Pago" },
  { key: "preparing", shortLabel: "Preparo" },
  { key: "out_for_delivery", shortLabel: "Entrega" },
  { key: "delivered", shortLabel: "Entregue" },
];

// ============================================================================
// 3. ESTADO DA APLICAÇÃO
// ============================================================================
const STORAGE_CUSTOMER_KEY = "ladolce_customer_v1";
const PIX_POLL_INTERVAL_MS = 5000;
const ORDERS_REFRESH_INTERVAL_MS = 15000;
const MIN_SCHEDULE_LEAD_DAYS = 3;
const MAX_NOTE_LENGTH = 140;
const YMD_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const state = {
  activeTab: "menu", // 'menu' | 'orders'
  activeSectionTab: "section-highlights",
  searchQuery: "",

  orderType: "delivery_now", // 'delivery_now' | 'scheduled'
  paymentPlan: "full", // 'full' | 'deposit_50'
  scheduledDate: "",
  scheduledSlot: "Tarde (13h às 17h)",
  scheduledCustomTime: "",

  flavors: [], // [{ id, name, description, is_available, stock_units, sort_order }]
  flavorsLoaded: false,
  flavorsError: false,

  // Sacola: cada entrada representa uma combinação única de caixa + sabores + obs
  // [{ key, productId, quantity, flavors: [{ id, name, units }], note: "" }]
  cartItems: [],
  selectedZoneId: getDeliveryOptions()[1]?.id || getDeliveryOptions()[0].id,
  isSubmitting: false,

  // Modal de seleção de sabores ativo
  flavorModal: {
    productId: null,
    editingCartKey: null,
    boxQuantity: 1,
    note: "",
    selection: {}, // { [flavorId]: units }
  },

  // Pedido Pix ativo no modal
  activeOrder: null,
  pollTimerId: null,
  countdownTimerId: null,

  // Meus Pedidos
  customerOrders: [],
  lastLookupWhatsapp: "",
  ordersRefreshTimerId: null,
  toastTimerId: null,
};

// ============================================================================
// 4. UTILITÁRIOS
// ============================================================================
function formatBRL(value) {
  return Number(value || 0).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

function escapeHTML(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeSearch(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function formatWhatsappMask(raw) {
  const digits = String(raw || "")
    .replace(/\D/g, "")
    .replace(/^55(?=\d{10,11}$)/, "")
    .slice(0, 11);
  if (digits.length <= 2) return digits;
  if (digits.length <= 6) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  if (digits.length <= 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
}

function formatOrderDate(isoString) {
  if (!isoString) return "";
  const date = new Date(isoString);
  const now = new Date();
  const isToday =
    date.getDate() === now.getDate() &&
    date.getMonth() === now.getMonth() &&
    date.getFullYear() === now.getFullYear();

  const time = date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  if (isToday) return `Hoje às ${time}`;
  const day = date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  return `${day} às ${time}`;
}

function getProductById(productId) {
  return PRODUCTS.find((p) => p.id === productId);
}

function getFlavorById(flavorId) {
  return state.flavors.find((f) => f.id === flavorId);
}

function getSelectedZone() {
  const options = getDeliveryOptions();
  return options.find((z) => z.id === state.selectedZoneId) || options[0];
}

function showToast(message) {
  const el = document.getElementById("toast");
  if (!el) return;

  el.textContent = message;
  el.classList.remove("opacity-0", "-translate-y-2");
  el.classList.add("opacity-100", "translate-y-0");

  clearTimeout(state.toastTimerId);
  state.toastTimerId = setTimeout(() => {
    el.classList.remove("opacity-100", "translate-y-0");
    el.classList.add("opacity-0", "-translate-y-2");
  }, 2600);
}

function isScheduledMode() {
  return state.orderType === "scheduled";
}

function getBrasiliaTodayYMD(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((p) => p.type === "year").value;
  const month = parts.find((p) => p.type === "month").value;
  const day = parts.find((p) => p.type === "day").value;
  return `${year}-${month}-${day}`;
}

function addDaysToYMD(ymd, days) {
  const [y, m, d] = ymd.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + days));
  const yy = String(utc.getUTCFullYear()).padStart(4, "0");
  const mm = String(utc.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(utc.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function getMinScheduledDateYMD() {
  return addDaysToYMD(getBrasiliaTodayYMD(), MIN_SCHEDULE_LEAD_DAYS);
}

function isValidCalendarYMD(ymd) {
  if (!YMD_REGEX.test(String(ymd || ""))) return false;
  const [y, m, d] = ymd.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  return (
    utc.getUTCFullYear() === y &&
    utc.getUTCMonth() + 1 === m &&
    utc.getUTCDate() === d
  );
}

function formatYMDToBR(ymd) {
  if (!ymd) return "";
  const [y, m, d] = String(ymd).slice(0, 10).split("-");
  if (!y || !m || !d) return String(ymd);
  return `${d}/${m}/${y}`;
}

function formatYMDToDayMonth(ymd) {
  if (!ymd) return "";
  const [, m, d] = String(ymd).slice(0, 10).split("-");
  if (!m || !d) return String(ymd);
  return `${d}/${m}`;
}

// Calcula quantas unidades de cada sabor já estão reservadas na sacola do cliente
function getReservedFlavorUnitsInCart(excludeCartKey = null) {
  const reserved = {};
  for (const item of state.cartItems) {
    if (excludeCartKey && item.key === excludeCartKey) continue;
    for (const f of item.flavors) {
      reserved[f.id] = (reserved[f.id] || 0) + f.units * item.quantity;
    }
  }
  return reserved;
}

// Estoque líquido disponível para o cliente adicionar mais unidades de um sabor
// Em modo Encomenda Agendada (3+ dias), não há bloqueio por estoque imediato de pronta entrega.
function getAvailableStockForFlavor(flavorId, excludeCartKey = null) {
  const flavor = getFlavorById(flavorId);
  if (!flavor) return 0;
  if (isScheduledMode()) return Infinity;
  if (!flavor.is_available) return 0;
  const reserved = getReservedFlavorUnitsInCart(excludeCartKey)[flavorId] || 0;
  return Math.max(0, flavor.stock_units - reserved);
}

// Verifica se a sacola atual excede o estoque imediato (usado ao trocar de Encomenda -> Pronta Entrega)
function getCartImmediateStockIssues() {
  const reserved = getReservedFlavorUnitsInCart();
  const issues = [];
  for (const [flavorId, unitsNeeded] of Object.entries(reserved)) {
    const flavor = getFlavorById(flavorId);
    if (!flavor || !flavor.is_available || flavor.stock_units < unitsNeeded) {
      const avail = flavor && flavor.is_available ? flavor.stock_units : 0;
      const name = flavor ? flavor.name : flavorId;
      issues.push(
        avail === 0
          ? `${name} (sem pronta-entrega)`
          : `${name} (disponível hoje: ${avail} un., na sacola: ${unitsNeeded} un.)`,
      );
    }
  }
  return issues;
}

// Soma total de unidades (60g) disponíveis entre todos os sabores ativos (descontando sacola)
function getTotalAvailableUnits(excludeCartKey = null) {
  if (isScheduledMode()) {
    return state.flavors.length > 0 ? Infinity : 0;
  }
  return state.flavors
    .filter((f) => f.is_available)
    .reduce((sum, f) => sum + getAvailableStockForFlavor(f.id, excludeCartKey), 0);
}

function getCartTotals() {
  let totalBoxes = 0;
  let itemsSubtotalCents = 0;

  for (const item of state.cartItems) {
    const product = getProductById(item.productId);
    if (!product) continue;
    totalBoxes += item.quantity;
    itemsSubtotalCents += Math.round(product.price * 100) * item.quantity;
  }

  const zone = getSelectedZone();
  const deliveryFeeCents = Math.round(zone.fee * 100);
  const grandTotal = Number(((itemsSubtotalCents + deliveryFeeCents) / 100).toFixed(2));
  const isDeposit50 = isScheduledMode() && state.paymentPlan === "deposit_50";
  const amountPaidNow = isDeposit50 ? Number((grandTotal / 2).toFixed(2)) : grandTotal;
  const remainingBalance = Number((grandTotal - amountPaidNow).toFixed(2));

  return {
    totalBoxes,
    itemsSubtotal: itemsSubtotalCents / 100,
    deliveryFee: deliveryFeeCents / 100,
    grandTotal,
    amountPaidNow,
    remainingBalance,
    isDeposit50,
  };
}

function buildCartItemKey(productId, flavorsList, note = "") {
  const sig = flavorsList
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((f) => `${f.id}:${f.units}`)
    .join(",");
  const cleanNote = String(note || "").trim();
  return `${productId}|${sig}|${cleanNote}`;
}

function formatFlavorsInline(flavors) {
  if (!Array.isArray(flavors) || flavors.length === 0) return "";
  return flavors.map((f) => `${f.units}x ${f.name}`).join(" · ");
}

// ============================================================================
// 5. ILUSTRAÇÕES ARTESANAIS DE PRODUTOS E MINIATURAS DE SABORES
// ============================================================================
function renderProductArtworkSVG(productId, sizeClass = "w-14 h-14") {
  if (productId === "caixa-degustacao") {
    return `
      <svg class="${sizeClass} relative z-10" viewBox="0 0 80 80" fill="none" aria-hidden="true">
        <rect x="12" y="14" width="56" height="52" rx="10" fill="#2A0F09" stroke="#9B5B40" stroke-width="1.5" />
        <rect x="18" y="20" width="20" height="18" rx="4" fill="#4D1E11" stroke="#B67658" stroke-width="1" />
        <rect x="42" y="20" width="20" height="18" rx="4" fill="#F3E7D3" stroke="#D9C5A7" stroke-width="1" />
        <rect x="18" y="42" width="20" height="18" rx="4" fill="#27201E" stroke="#6E625D" stroke-width="1" />
        <rect x="42" y="42" width="20" height="18" rx="4" fill="#5A2416" stroke="#B67658" stroke-width="1" />
        <path d="M42 42 L62 42 L42 60 Z" fill="#EFE1CB" opacity="0.92" />
        <circle cx="25" cy="28" r="1.8" fill="#EFE4D6" opacity="0.8" />
        <circle cx="31" cy="31" r="1.5" fill="#EFE4D6" opacity="0.7" />
        <circle cx="51" cy="29" r="1.7" fill="#C9A87D" opacity="0.8" />
        <circle cx="25" cy="50" r="1.7" fill="#FFFFFF" opacity="0.8" />
        <circle cx="32" cy="53" r="1.4" fill="#FFFFFF" opacity="0.65" />
      </svg>
    `;
  }

  if (productId === "caixa-mimo") {
    return `
      <svg class="${sizeClass} relative z-10" viewBox="0 0 80 80" fill="none" aria-hidden="true">
        <rect x="10" y="18" width="60" height="48" rx="10" fill="#2D1009" stroke="#C08262" stroke-width="1.5" />
        <rect x="15" y="24" width="11" height="14" rx="3" fill="#4D1E11" />
        <rect x="28" y="24" width="11" height="14" rx="3" fill="#F4E9D7" />
        <rect x="41" y="24" width="11" height="14" rx="3" fill="#241D1B" />
        <rect x="54" y="24" width="11" height="14" rx="3" fill="#632818" />
        <rect x="15" y="42" width="11" height="14" rx="3" fill="#F4E9D7" />
        <rect x="28" y="42" width="11" height="14" rx="3" fill="#4D1E11" />
        <rect x="41" y="42" width="11" height="14" rx="3" fill="#632818" />
        <rect x="54" y="42" width="11" height="14" rx="3" fill="#241D1B" />
        <rect x="37" y="18" width="6" height="48" fill="#8B261D" opacity="0.9" />
        <rect x="10" y="38" width="60" height="5" fill="#8B261D" opacity="0.9" />
        <circle cx="40" cy="40.5" r="5" fill="#A63228" stroke="#F8E7D8" stroke-width="1.2" />
      </svg>
    `;
  }

  // Default: fome-de-palha (2 unidades)
  return `
    <svg class="${sizeClass} relative z-10" viewBox="0 0 80 80" fill="none" aria-hidden="true">
      <rect x="14" y="30" width="30" height="28" rx="6" fill="#2D1009" stroke="#9B5B40" stroke-width="1.4" />
      <rect x="34" y="20" width="32" height="32" rx="6.5" fill="#4D1E11" stroke="#B67658" stroke-width="1.4" />
      <rect x="41" y="28" width="7" height="3.8" rx="1.2" fill="#F5E9DA" opacity="0.9" transform="rotate(-14 41 28)" />
      <rect x="52" y="36" width="6.5" height="3.4" rx="1.2" fill="#EFE4D6" opacity="0.85" transform="rotate(18 52 36)" />
      <rect x="40" y="41" width="6" height="3.2" rx="1.1" fill="#F5E9DA" opacity="0.8" transform="rotate(8 40 41)" />
      <rect x="21" y="38" width="6" height="3.2" rx="1.1" fill="#EFE4D6" opacity="0.78" transform="rotate(-22 21 38)" />
      <rect x="25" y="47" width="5.5" height="2.8" rx="1" fill="#F5E9DA" opacity="0.7" transform="rotate(12 25 47)" />
      <circle cx="57" cy="27" r="1.4" fill="#FFFFFF" opacity="0.7" />
      <circle cx="46" cy="34" r="1.1" fill="#FFFFFF" opacity="0.55" />
    </svg>
  `;
}

function renderProductThumb(product, containerClass, svgSizeClass) {
  if (product.image) {
    return `
      <div class="${containerClass} overflow-hidden">
        <img
          src="${escapeHTML(product.image)}"
          alt="${escapeHTML(product.name)}"
          loading="lazy"
          class="w-full h-full object-cover"
        />
      </div>
    `;
  }
  return `
    <div class="${containerClass} product-art-bg flex items-center justify-center">
      ${renderProductArtworkSVG(product.id, svgSizeClass)}
    </div>
  `;
}

function renderFlavorThumbnail(flavor) {
  const key = normalizeSearch(`${flavor.id || ""} ${flavor.name || ""}`);

  if (key.includes("casadinho")) {
    return `
      <div class="w-12 h-12 rounded-xl overflow-hidden border border-line shrink-0 relative flex items-center justify-center" style="background: linear-gradient(135deg, #4D1E11 50%, #F5ECDC 50%);" aria-hidden="true">
        <span class="w-2 h-1.5 rounded-sm bg-[#F5ECDC]/80 absolute top-2.5 left-2.5 -rotate-12"></span>
        <span class="w-2 h-1.5 rounded-sm bg-[#4D1E11]/45 absolute bottom-2.5 right-2.5 rotate-12"></span>
      </div>
    `;
  }

  if (key.includes("ninho") || key.includes("leite") || key.includes("branco")) {
    return `
      <div class="w-12 h-12 rounded-xl overflow-hidden border border-[#E6DAC4] shrink-0 relative flex items-center justify-center" style="background: linear-gradient(145deg, #FAF3E6 0%, #EFE2C9 100%);" aria-hidden="true">
        <span class="w-2.5 h-1.5 rounded-sm bg-[#C8A77E]/70 absolute top-3 left-2.5 -rotate-12"></span>
        <span class="w-2 h-1.5 rounded-sm bg-[#C8A77E]/65 absolute bottom-3 right-3 rotate-24"></span>
        <span class="w-1.5 h-1.5 rounded-full bg-white absolute top-2 right-3"></span>
      </div>
    `;
  }

  if (key.includes("oreo") || key.includes("cookie")) {
    return `
      <div class="w-12 h-12 rounded-xl overflow-hidden border border-line shrink-0 relative flex items-center justify-center" style="background: linear-gradient(145deg, #2D2421 0%, #1B1513 100%);" aria-hidden="true">
        <span class="w-2.5 h-2 rounded-sm bg-[#F7F3EC] opacity-90 absolute top-2.5 left-2.5 rotate-12"></span>
        <span class="w-2 h-2 rounded-sm bg-[#F7F3EC] opacity-80 absolute bottom-2.5 right-2.5 -rotate-12"></span>
        <span class="w-1.5 h-1.5 rounded-full bg-[#F7F3EC] opacity-75 absolute top-3 right-3"></span>
      </div>
    `;
  }

  if (key.includes("pistache")) {
    return `
      <div class="w-12 h-12 rounded-xl overflow-hidden border border-[#CAD8B7] shrink-0 relative" style="background: linear-gradient(145deg, #9BB67D 0%, #7C9A5E 100%);" aria-hidden="true">
        <span class="w-2 h-1.5 rounded-sm bg-[#EEF4E5] opacity-85 absolute top-3 left-3 -rotate-12"></span>
        <span class="w-2 h-1.5 rounded-sm bg-[#4E6337] opacity-55 absolute bottom-3 right-2.5 rotate-12"></span>
      </div>
    `;
  }

  if (key.includes("morango") || key.includes("nesquik") || key.includes("frutas") || key.includes("bicho")) {
    return `
      <div class="w-12 h-12 rounded-xl overflow-hidden border border-[#EDC2C7] shrink-0 relative" style="background: linear-gradient(145deg, #F0B4BA 0%, #DB8A93 100%);" aria-hidden="true">
        <span class="w-2 h-1.5 rounded-sm bg-white/85 absolute top-3 left-2.5 -rotate-12"></span>
        <span class="w-2 h-1.5 rounded-sm bg-[#9B424D]/45 absolute bottom-3 right-3 rotate-12"></span>
      </div>
    `;
  }

  if (key.includes("churros") || key.includes("doce") || key.includes("caramelo") || key.includes("paçoca") || key.includes("pacoca")) {
    return `
      <div class="w-12 h-12 rounded-xl overflow-hidden border border-[#DEC09E] shrink-0 relative" style="background: linear-gradient(145deg, #D09252 0%, #AD6E32 100%);" aria-hidden="true">
        <span class="w-2.5 h-1.5 rounded-sm bg-[#FDF1E0]/85 absolute top-3 left-2.5 -rotate-12"></span>
        <span class="w-2 h-1.5 rounded-sm bg-[#5C3110]/45 absolute bottom-3 right-3 rotate-12"></span>
      </div>
    `;
  }

  // Tradicional / Chocolate / Nutella / Genérico
  return `
    <div class="w-12 h-12 rounded-xl overflow-hidden border border-line shrink-0 relative" style="background: linear-gradient(145deg, #5A2416 0%, #3E150B 100%);" aria-hidden="true">
      <span class="w-2.5 h-1.5 rounded-sm bg-[#F2E5D5]/85 absolute top-3 left-2.5 -rotate-12"></span>
      <span class="w-2 h-1.5 rounded-sm bg-[#F2E5D5]/75 absolute bottom-3 right-2.5 rotate-18"></span>
      <span class="w-1.5 h-1.5 rounded-full bg-white/60 absolute top-2.5 right-3"></span>
    </div>
  `;
}

// ============================================================================
// 6. CARREGAMENTO DE SABORES E ESTOQUE AO VIVO (SUPABASE REST)
// ============================================================================
async function fetchFlavors() {
  try {
    const resp = await fetch(
      `${CONFIG.SUPABASE_URL}/rest/v1/flavors?select=id,name,description,is_available,stock_units,sort_order&order=sort_order.asc,name.asc`,
      {
        cache: "no-store",
        headers: {
          apikey: CONFIG.SUPABASE_ANON_KEY,
          Authorization: `Bearer ${CONFIG.SUPABASE_ANON_KEY}`,
        },
      },
    );

    if (!resp.ok) throw new Error("Falha ao buscar sabores.");

    const data = await resp.json();
    state.flavors = Array.isArray(data)
      ? data.map((f) => ({
          ...f,
          is_available: Boolean(f.is_available),
          stock_units: Number(f.stock_units ?? 0),
        }))
      : [];
    state.flavorsLoaded = true;
    state.flavorsError = false;
  } catch (err) {
    console.error("[La Dolce] Erro ao carregar sabores:", err);
    state.flavorsError = true;
    state.flavorsLoaded = true;
  }

  renderStorefront();
  if (state.flavorModal.productId) {
    renderFlavorModalContent();
  }
}

// ============================================================================
// 7. RENDERIZAÇÃO DA VITRINE ESTILO IFOOD (DESTAQUES, CAIXAS E SABORES)
// ============================================================================
function getBoxCountInCartForProduct(productId) {
  return state.cartItems
    .filter((item) => item.productId === productId)
    .reduce((sum, item) => sum + item.quantity, 0);
}

function getFilteredProducts() {
  const q = normalizeSearch(state.searchQuery);
  if (!q) return PRODUCTS;
  return PRODUCTS.filter((p) => {
    const hay = normalizeSearch(`${p.name} ${p.badge} ${p.description} ${p.weight}`);
    return hay.includes(q);
  });
}

function getFilteredFlavors() {
  const q = normalizeSearch(state.searchQuery);
  const base = isScheduledMode()
    ? state.flavors
    : state.flavors.filter((f) => f.is_available || f.stock_units > 0);
  if (!q) return base;
  return base.filter((f) => {
    const hay = normalizeSearch(`${f.name} ${f.description || ""}`);
    return hay.includes(q);
  });
}

function renderStorefront() {
  const filteredProducts = getFilteredProducts();
  const filteredFlavors = getFilteredFlavors();
  const hasQuery = Boolean(normalizeSearch(state.searchQuery));

  const highlightsSec = document.getElementById("section-highlights");
  const boxesSec = document.getElementById("section-boxes");
  const flavorsSec = document.getElementById("section-flavors");
  const emptyState = document.getElementById("search-empty-state");

  const showHighlights = filteredProducts.length > 0 && !hasQuery;
  const showBoxes = filteredProducts.length > 0;
  const showFlavors = !hasQuery || filteredFlavors.length > 0;

  if (highlightsSec) highlightsSec.classList.toggle("hidden", !showHighlights);
  if (boxesSec) boxesSec.classList.toggle("hidden", !showBoxes);
  if (flavorsSec) flavorsSec.classList.toggle("hidden", !showFlavors);
  if (emptyState) {
    emptyState.classList.toggle(
      "hidden",
      !(hasQuery && filteredProducts.length === 0 && filteredFlavors.length === 0),
    );
  }

  renderHighlightsCarousel(filteredProducts);
  renderProducts(filteredProducts);
  renderAvailableFlavorsStrip();
  renderFlavorsShowcase(filteredFlavors);
}

function renderHighlightsCarousel(productsList = PRODUCTS) {
  const container = document.getElementById("highlights-carousel");
  if (!container) return;

  const totalAvailUnits = getTotalAvailableUnits();

  container.innerHTML = productsList
    .map((product) => {
      const inCartQty = getBoxCountInCartForProduct(product.id);
      const canFulfill = !state.flavorsLoaded || totalAvailUnits >= product.unitsRequired;

      return `
        <button
          type="button"
          data-open-flavor-modal="${escapeHTML(product.id)}"
          ${!canFulfill || !state.flavorsLoaded ? "disabled" : ""}
          class="highlight-card text-left overflow-hidden flex flex-col disabled:opacity-55 disabled:cursor-not-allowed cursor-pointer"
        >
          <div class="relative w-full h-[126px]">
            ${renderProductThumb(product, "w-full h-full", "w-16 h-16")}
            <span class="absolute top-2 left-2 rounded-md bg-white/95 text-brand text-[10px] font-bold px-2 py-0.5 shadow-sm">
              ${escapeHTML(product.badge)}
            </span>
            ${
              inCartQty > 0
                ? `<span class="absolute bottom-2 right-2 min-w-[22px] h-[22px] px-1.5 rounded-full bg-action text-white text-[11px] font-bold flex items-center justify-center shadow tabular-nums">${inCartQty}</span>`
                : ""
            }
          </div>

          <div class="p-2.5 flex-1 flex flex-col justify-between">
            <p class="text-sm font-bold text-ink tabular-nums">
              ${formatBRL(product.price)}
            </p>
            <p class="text-xs font-semibold text-ink leading-snug mt-0.5 line-clamp-2">
              ${escapeHTML(product.name)}
            </p>
            <p class="text-[11px] text-ink-muted mt-1">
              ${product.unitsRequired} un. · 60g
            </p>
          </div>
        </button>
      `;
    })
    .join("");
}

function renderProducts(productsList = PRODUCTS) {
  const container = document.getElementById("product-list");
  if (!container) return;

  const totalAvailUnits = getTotalAvailableUnits();

  container.innerHTML = productsList
    .map((product) => {
      const inCartQty = getBoxCountInCartForProduct(product.id);
      const canFulfill = !state.flavorsLoaded || totalAvailUnits >= product.unitsRequired;

      return `
        <button
          type="button"
          data-open-flavor-modal="${escapeHTML(product.id)}"
          ${!canFulfill || !state.flavorsLoaded ? "disabled" : ""}
          class="menu-list-item w-full py-4 flex items-center justify-between gap-4 text-left disabled:opacity-55 disabled:cursor-not-allowed cursor-pointer"
        >
          <div class="min-w-0 flex-1 space-y-1">
            <div class="flex flex-wrap items-center gap-1.5">
              <h3 class="text-sm sm:text-[15px] font-bold text-ink leading-snug">
                ${escapeHTML(product.name)}
              </h3>
              <span class="rounded-md bg-surface border border-line text-[10px] font-semibold text-brand px-1.5 py-0.5">
                ${escapeHTML(product.badge)}
              </span>
            </div>

            <p class="text-xs text-ink-muted leading-relaxed line-clamp-2">
              ${escapeHTML(product.description)}
            </p>

            <p class="text-[11px] font-medium text-ink-muted">
              ${escapeHTML(product.weight)}
            </p>

            <div class="pt-1 flex items-center gap-2">
              <span class="text-sm sm:text-[15px] font-bold text-ink tabular-nums">
                ${formatBRL(product.price)}
              </span>
              ${
                !canFulfill && state.flavorsLoaded
                  ? `<span class="text-[11px] font-semibold text-red-700">Estoque insuficiente hoje</span>`
                  : inCartQty > 0
                    ? `<span class="inline-flex items-center rounded-full bg-action/10 text-action text-[11px] font-bold px-2 py-0.5 tabular-nums">${inCartQty} na sacola</span>`
                    : ""
              }
            </div>
          </div>

          <div class="relative shrink-0">
            ${renderProductThumb(product, "menu-thumb-88", "w-14 h-14")}
            ${
              inCartQty > 0
                ? `<span class="absolute -top-1.5 -right-1.5 min-w-[22px] h-[22px] px-1 rounded-full bg-action text-white text-[11px] font-bold flex items-center justify-center shadow tabular-nums">${inCartQty}</span>`
                : ""
            }
          </div>
        </button>
      `;
    })
    .join("");
}

function renderAvailableFlavorsStrip() {
  const strip = document.getElementById("available-flavors-strip");
  if (!strip) return;

  if (state.flavorsError) {
    strip.innerHTML = `<div class="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-900">Não foi possível carregar os sabores. Recarregue a página.</div>`;
    return;
  }

  if (isScheduledMode()) {
    strip.innerHTML = "";
    return;
  }

  const activeWithStock = state.flavors.filter((f) => f.is_available && f.stock_units > 0);
  if (state.flavorsLoaded && activeWithStock.length === 0) {
    strip.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-3 text-xs text-amber-950">
        <span class="font-medium">Fornada de pronta entrega esgotada hoje.</span>
        <button
          type="button"
          data-order-type="scheduled"
          class="rounded-lg bg-brand hover:bg-brand-dark text-white font-bold px-3 py-1.5 text-xs cursor-pointer"
        >
          Agendar Encomenda →
        </button>
      </div>
    `;
    return;
  }

  strip.innerHTML = "";
}

function renderFlavorsShowcase(flavorsList) {
  const container = document.getElementById("flavors-showcase-list");
  if (!container) return;

  if (!state.flavorsLoaded) {
    container.innerHTML = `<div class="py-6 text-center text-xs text-ink-muted">Carregando sabores frescos...</div>`;
    return;
  }

  if (flavorsList.length === 0) {
    container.innerHTML = `<div class="py-6 text-center text-xs text-ink-muted">Nenhum sabor disponível nesta visualização.</div>`;
    return;
  }

  const scheduled = isScheduledMode();
  const totalAvail = getTotalAvailableUnits();
  const minBox = PRODUCTS[0];

  container.innerHTML = flavorsList
    .map((flavor) => {
      const avail = getAvailableStockForFlavor(flavor.id);
      const isOutOfStock = !scheduled && avail <= 0;
      const canStartBox = !isOutOfStock && (scheduled || totalAvail >= minBox.unitsRequired);

      let badgeHtml = "";
      if (scheduled) {
        badgeHtml = `<span class="inline-flex items-center rounded-md bg-success/10 text-success text-[11px] font-bold px-2 py-0.5">Sob encomenda</span>`;
      } else if (isOutOfStock) {
        badgeHtml = `<span class="inline-flex items-center rounded-md bg-surface border border-line text-ink-muted text-[11px] font-semibold px-2 py-0.5">Esgotado hoje</span>`;
      } else if (avail <= 5) {
        badgeHtml = `<span class="inline-flex items-center rounded-md bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-bold px-2 py-0.5">Restam ${avail} un.</span>`;
      } else {
        badgeHtml = `<span class="inline-flex items-center rounded-md bg-success/10 text-success text-[11px] font-bold px-2 py-0.5">Disponível</span>`;
      }

      return `
        <button
          type="button"
          data-quick-flavor-id="${escapeHTML(flavor.id)}"
          ${!canStartBox ? "disabled" : ""}
          class="menu-list-item w-full py-3.5 flex items-center justify-between gap-3.5 text-left disabled:opacity-55 disabled:cursor-not-allowed cursor-pointer"
        >
          <div class="flex items-center gap-3 min-w-0 flex-1">
            ${renderFlavorThumbnail(flavor)}
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-2">
                <p class="text-sm font-bold text-ink leading-tight">${escapeHTML(flavor.name)}</p>
                ${badgeHtml}
              </div>
              ${
                flavor.description
                  ? `<p class="text-xs text-ink-muted leading-snug mt-0.5 line-clamp-2">${escapeHTML(flavor.description)}</p>`
                  : ""
              }
            </div>
          </div>
          ${
            canStartBox
              ? `<span class="shrink-0 text-xs font-bold text-action">Montar +</span>`
              : ""
          }
        </button>
      `;
    })
    .join("");
}

function updateFloatingBar(animateBadge = false) {
  const bar = document.getElementById("floating-cart-bar");
  const badge = document.getElementById("cart-count-badge");
  const subtotalText = document.getElementById("cart-subtotal-text");
  const itemsCaption = document.getElementById("cart-items-caption");

  const { totalBoxes, itemsSubtotal } = getCartTotals();

  badge.textContent = String(totalBoxes);
  subtotalText.textContent = formatBRL(itemsSubtotal);
  if (itemsCaption) {
    itemsCaption.textContent = `/ ${totalBoxes} ${totalBoxes === 1 ? "item" : "itens"}`;
  }

  if (animateBadge) {
    badge.classList.remove("badge-bump");
    void badge.offsetWidth;
    badge.classList.add("badge-bump");
  }

  const shouldShow = totalBoxes > 0 && state.activeTab === "menu";
  if (shouldShow) {
    bar.classList.remove("translate-y-full", "opacity-0", "pointer-events-none");
    bar.classList.add("translate-y-0", "opacity-100", "pointer-events-auto");
  } else {
    bar.classList.remove("translate-y-0", "opacity-100", "pointer-events-auto");
    bar.classList.add("translate-y-full", "opacity-0", "pointer-events-none");
  }
}

// ============================================================================
// 8. TELA / MODAL DE ESCOLHA DE SABORES (ESTILO MONTAGEM DE ITEM IFOOD)
// ============================================================================
function getFlavorModalSelectedCount() {
  return Object.values(state.flavorModal.selection).reduce((sum, n) => sum + n, 0);
}

function canSupportBoxQuantity(targetBoxQty) {
  if (isScheduledMode()) return true;
  if (targetBoxQty < 1) return false;
  const excludeKey = state.flavorModal.editingCartKey;
  for (const [flavorId, units] of Object.entries(state.flavorModal.selection)) {
    if (units <= 0) continue;
    const avail = getAvailableStockForFlavor(flavorId, excludeKey);
    if (units * targetBoxQty > avail) {
      return false;
    }
  }
  const product = getProductById(state.flavorModal.productId);
  if (product) {
    const totalAvail = getTotalAvailableUnits(excludeKey);
    if (product.unitsRequired * targetBoxQty > totalAvail) {
      return false;
    }
  }
  return true;
}

async function openFlavorModal(productId, options = {}) {
  const product = getProductById(productId);
  if (!product) return;

  const { editCartKey = null, prefillFlavorId = null } = options;

  state.flavorModal.productId = productId;
  state.flavorModal.editingCartKey = editCartKey;
  state.flavorModal.boxQuantity = 1;
  state.flavorModal.note = "";
  state.flavorModal.selection = {};

  if (editCartKey) {
    const existing = state.cartItems.find((i) => i.key === editCartKey);
    if (existing) {
      state.flavorModal.boxQuantity = existing.quantity;
      state.flavorModal.note = existing.note || "";
      for (const f of existing.flavors) {
        state.flavorModal.selection[f.id] = f.units;
      }
    }
  } else if (prefillFlavorId) {
    const avail = getAvailableStockForFlavor(prefillFlavorId);
    if (avail >= 1) {
      state.flavorModal.selection[prefillFlavorId] = 1;
    }
  }

  // Atualiza cabeçalho do produto
  const heroEl = document.getElementById("flavor-modal-hero");
  if (heroEl) {
    heroEl.innerHTML = product.image
      ? `<img src="${escapeHTML(product.image)}" alt="${escapeHTML(product.name)}" class="w-full h-full object-cover" />`
      : renderProductArtworkSVG(product.id, "w-24 h-24");
  }
  document.getElementById("flavor-modal-title").textContent = product.name;
  document.getElementById("flavor-modal-unit-price").textContent = formatBRL(product.price);
  document.getElementById("flavor-modal-weight").textContent = product.weight;
  document.getElementById("flavor-modal-desc").textContent = product.description;

  const noteInput = document.getElementById("flavor-note-input");
  const noteCounter = document.getElementById("flavor-note-counter");
  if (noteInput) noteInput.value = state.flavorModal.note;
  if (noteCounter) noteCounter.textContent = `${state.flavorModal.note.length}/${MAX_NOTE_LENGTH}`;

  const scrollEl = document.getElementById("flavor-modal-scroll");
  if (scrollEl) scrollEl.scrollTop = 0;

  const modal = document.getElementById("flavor-modal-backdrop");
  modal.classList.remove("hidden");
  modal.classList.add("flex");
  document.body.classList.add("modal-open");

  renderFlavorModalContent();

  // Atualiza estoque silenciosamente em tempo real ao abrir o modal
  await fetchFlavors();
  if (state.flavorModal.productId === productId) {
    renderFlavorModalContent();
  }
}

function closeFlavorModal() {
  state.flavorModal.productId = null;
  state.flavorModal.editingCartKey = null;
  state.flavorModal.boxQuantity = 1;
  state.flavorModal.note = "";
  state.flavorModal.selection = {};

  const modal = document.getElementById("flavor-modal-backdrop");
  modal.classList.add("hidden");
  modal.classList.remove("flex");
  if (!isCheckoutOpen() && !isPixModalOpen()) {
    document.body.classList.remove("modal-open");
  }
}

function renderFlavorModalContent() {
  const product = getProductById(state.flavorModal.productId);
  if (!product) return;

  const required = product.unitsRequired;
  const selectedTotal = getFlavorModalSelectedCount();
  const remainingSlots = Math.max(0, required - selectedTotal);
  const isComplete = selectedTotal === required;
  const boxQty = state.flavorModal.boxQuantity;
  const excludeKey = state.flavorModal.editingCartKey;

  // Cabeçalho do bloco "Escolha os sabores" + Badge Obrigatório -> Concluído
  const progressLabel = document.getElementById("flavor-progress-label");
  const requiredBadge = document.getElementById("flavor-required-badge");
  const clearBtn = document.getElementById("clear-flavors-btn");

  if (progressLabel) {
    progressLabel.textContent = `Escolha ${required} unidades de 60g · ${selectedTotal} de ${required}`;
  }

  if (requiredBadge) {
    if (isComplete) {
      requiredBadge.textContent = "✓ Concluído";
      requiredBadge.classList.remove("bg-[#1A1A1A]");
      requiredBadge.classList.add("bg-success");
    } else {
      requiredBadge.textContent = "Obrigatório";
      requiredBadge.classList.remove("bg-success");
      requiredBadge.classList.add("bg-[#1A1A1A]");
    }
  }

  clearBtn?.classList.toggle("hidden", selectedTotal === 0);

  // Barra inferior fixa: Quantidade (- 1 +) e Botão Adicionar R$ XX,XX
  const boxQtyEl = document.getElementById("flavor-box-qty");
  const boxDecBtn = document.getElementById("flavor-box-dec");
  const boxIncBtn = document.getElementById("flavor-box-inc");
  const confirmBtn = document.getElementById("confirm-flavors-btn");
  const confirmLabel = document.getElementById("confirm-flavors-label");
  const confirmPrice = document.getElementById("confirm-flavors-price");

  if (boxQtyEl) boxQtyEl.textContent = String(boxQty);
  if (boxDecBtn) boxDecBtn.disabled = boxQty <= 1;
  if (boxIncBtn) boxIncBtn.disabled = boxQty >= 20 || !canSupportBoxQuantity(boxQty + 1);

  const lineTotal = Number((product.price * boxQty).toFixed(2));
  if (confirmBtn) confirmBtn.disabled = !isComplete;
  if (confirmLabel) {
    confirmLabel.textContent = excludeKey
      ? "Atualizar"
      : isComplete
        ? "Adicionar"
        : `Escolha +${remainingSlots}`;
  }
  if (confirmPrice) confirmPrice.textContent = formatBRL(lineTotal);

  // Lista de sabores
  const listEl = document.getElementById("flavor-modal-list");
  const scheduled = isScheduledMode();
  const visibleFlavors = scheduled
    ? state.flavors
    : state.flavors.filter((f) => f.is_available);

  if (visibleFlavors.length === 0) {
    listEl.innerHTML = `
      <div class="p-6 text-center text-xs text-ink-muted space-y-3">
        <p>Nenhum sabor disponível para pronta entrega no momento.</p>
        ${
          !scheduled && state.flavors.length > 0
            ? `<button type="button" data-order-type="scheduled" class="rounded-xl bg-brand text-white text-xs font-bold px-4 py-2.5 cursor-pointer">Agendar Encomenda (3+ dias)</button>`
            : ""
        }
      </div>
    `;
    return;
  }

  listEl.innerHTML = visibleFlavors
    .map((flavor) => {
      const picked = state.flavorModal.selection[flavor.id] || 0;
      const availableStock = getAvailableStockForFlavor(flavor.id, excludeKey);
      const maxPerBox = scheduled ? required : Math.floor(availableStock / boxQty);
      const isOutOfStock = !scheduled && maxPerBox <= 0;
      const canAddMore = scheduled
        ? remainingSlots > 0
        : !isOutOfStock && remainingSlots > 0 && picked < maxPerBox;

      let stockTag = "";
      if (scheduled) {
        stockTag = `<span class="text-[11px] font-semibold text-success">Sob encomenda</span>`;
      } else if (isOutOfStock) {
        stockTag = `<span class="text-[11px] font-semibold text-red-600">Esgotado hoje</span>`;
      } else if (availableStock <= 5) {
        stockTag = `<span class="text-[11px] font-semibold text-amber-700">Restam ${availableStock} un.</span>`;
      } else {
        stockTag = `<span class="text-[11px] text-ink-muted">${availableStock} un. disponíveis</span>`;
      }

      return `
        <div class="flavor-item-row ${picked > 0 ? "is-picked" : ""} ${isOutOfStock ? "opacity-55" : ""} px-4 py-3 flex items-center justify-between gap-3">
          <div class="flex items-center gap-3 min-w-0 flex-1">
            ${renderFlavorThumbnail(flavor)}
            <div class="min-w-0 flex-1">
              <p class="text-sm font-bold text-ink leading-tight">${escapeHTML(flavor.name)}</p>
              ${
                flavor.description
                  ? `<p class="text-[11px] text-ink-muted leading-snug mt-0.5 line-clamp-2">${escapeHTML(flavor.description)}</p>`
                  : ""
              }
              <div class="mt-0.5">${stockTag}</div>
            </div>
          </div>

          <div class="inline-flex items-center gap-1 rounded-xl border border-line bg-white p-0.5 shrink-0">
            <button
              type="button"
              data-flavor-action="dec"
              data-flavor-id="${escapeHTML(flavor.id)}"
              ${picked === 0 ? "disabled" : ""}
              aria-label="Remover 1 unidade de ${escapeHTML(flavor.name)}"
              class="stepper-btn text-action hover:bg-surface disabled:text-ink-muted/35 font-bold text-base cursor-pointer"
            >
              −
            </button>
            <span class="min-w-[22px] text-center text-sm font-bold text-ink tabular-nums">
              ${picked}
            </span>
            <button
              type="button"
              data-flavor-action="inc"
              data-flavor-id="${escapeHTML(flavor.id)}"
              ${!canAddMore ? "disabled" : ""}
              aria-label="Adicionar 1 unidade de ${escapeHTML(flavor.name)}"
              class="stepper-btn text-action hover:bg-surface disabled:text-ink-muted/35 font-bold text-base cursor-pointer"
            >
              +
            </button>
          </div>
        </div>
      `;
    })
    .join("");
}

function adjustFlavorModalUnit(flavorId, delta) {
  const product = getProductById(state.flavorModal.productId);
  if (!product) return;

  const current = state.flavorModal.selection[flavorId] || 0;
  const selectedTotal = getFlavorModalSelectedCount();
  const availableStock = getAvailableStockForFlavor(flavorId, state.flavorModal.editingCartKey);
  const maxPerBox = isScheduledMode()
    ? product.unitsRequired
    : Math.floor(availableStock / state.flavorModal.boxQuantity);

  if (delta > 0) {
    if (selectedTotal >= product.unitsRequired) return;
    if (current >= maxPerBox) {
      showToast("Limite de estoque atingido para este sabor.");
      return;
    }
    state.flavorModal.selection[flavorId] = current + 1;
  } else if (delta < 0 && current > 0) {
    const next = current - 1;
    if (next === 0) {
      delete state.flavorModal.selection[flavorId];
    } else {
      state.flavorModal.selection[flavorId] = next;
    }
  }

  renderFlavorModalContent();
}

function adjustFlavorModalBoxQty(delta) {
  const nextQty = state.flavorModal.boxQuantity + delta;
  if (nextQty < 1 || nextQty > 20) return;

  if (delta > 0 && !canSupportBoxQuantity(nextQty)) {
    showToast("Estoque insuficiente para adicionar mais uma caixa igual.");
    return;
  }

  state.flavorModal.boxQuantity = nextQty;
  renderFlavorModalContent();
}

function confirmFlavorSelection() {
  const product = getProductById(state.flavorModal.productId);
  if (!product) return;

  const selectedTotal = getFlavorModalSelectedCount();
  if (selectedTotal !== product.unitsRequired) return;

  const flavorsList = Object.entries(state.flavorModal.selection)
    .filter(([, units]) => units > 0)
    .map(([flavorId, units]) => {
      const f = getFlavorById(flavorId);
      return {
        id: flavorId,
        name: f ? f.name : flavorId,
        units,
      };
    });

  const cleanNote = String(state.flavorModal.note || "").trim().slice(0, MAX_NOTE_LENGTH);
  const boxQuantity = state.flavorModal.boxQuantity;
  const editingKey = state.flavorModal.editingCartKey;
  const newKey = buildCartItemKey(product.id, flavorsList, cleanNote);

  if (editingKey) {
    const editIdx = state.cartItems.findIndex((item) => item.key === editingKey);
    if (editIdx !== -1) {
      state.cartItems.splice(editIdx, 1);
    }
  }

  const existingSame = state.cartItems.find((item) => item.key === newKey);
  if (existingSame) {
    existingSame.quantity += boxQuantity;
  } else {
    state.cartItems.push({
      key: newKey,
      productId: product.id,
      quantity: boxQuantity,
      flavors: flavorsList,
      note: cleanNote,
    });
  }

  closeFlavorModal();
  renderStorefront();
  updateFloatingBar(true);

  if (isCheckoutOpen()) {
    renderDrawerCartItems();
    updateCheckoutSummary();
  }

  showToast(
    editingKey
      ? `${product.name} atualizada na sacola!`
      : `${product.name} adicionada à sacola!`,
  );
}

// ============================================================================
// 9. TELA / GAVETA DA SACOLA E CHECKOUT
// ============================================================================
function isCheckoutOpen() {
  const drawer = document.getElementById("checkout-drawer");
  return drawer && !drawer.classList.contains("hidden");
}

function canDuplicateCartItem(cartItem) {
  for (const f of cartItem.flavors) {
    if (getAvailableStockForFlavor(f.id) < f.units) {
      return false;
    }
  }
  return true;
}

function adjustCartLineQuantity(cartKey, delta) {
  const idx = state.cartItems.findIndex((item) => item.key === cartKey);
  if (idx === -1) return;

  const item = state.cartItems[idx];

  if (delta > 0) {
    if (!canDuplicateCartItem(item)) {
      showToast("Estoque insuficiente para adicionar mais uma caixa igual.");
      return;
    }
    item.quantity += 1;
  } else {
    item.quantity -= 1;
    if (item.quantity <= 0) {
      state.cartItems.splice(idx, 1);
    }
  }

  renderStorefront();
  updateFloatingBar(true);

  if (state.cartItems.length === 0) {
    closeCheckoutDrawer();
  } else {
    renderDrawerCartItems();
    updateCheckoutSummary();
  }
}

function removeCartLine(cartKey) {
  const idx = state.cartItems.findIndex((item) => item.key === cartKey);
  if (idx === -1) return;
  state.cartItems.splice(idx, 1);
  renderStorefront();
  updateFloatingBar(false);
  if (state.cartItems.length === 0) {
    closeCheckoutDrawer();
    showToast("Sacola esvaziada.");
  } else {
    renderDrawerCartItems();
    updateCheckoutSummary();
  }
}

function renderDrawerCartItems() {
  const container = document.getElementById("drawer-cart-items");
  const countEl = document.getElementById("drawer-items-count");
  const { totalBoxes } = getCartTotals();

  if (countEl) {
    countEl.textContent = `${totalBoxes} ${totalBoxes === 1 ? "caixa" : "caixas"}`;
  }

  container.innerHTML = state.cartItems
    .map((item) => {
      const product = getProductById(item.productId);
      if (!product) return "";
      const subtotal = Number((product.price * item.quantity).toFixed(2));
      const canPlus = canDuplicateCartItem(item);

      const flavorsBadgesHtml = item.flavors
        .map(
          (f) => `
            <div class="flex items-center gap-1.5 text-xs text-ink-muted">
              <span class="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded bg-surface border border-line text-[11px] font-bold text-ink tabular-nums">
                ${f.units}
              </span>
              <span class="truncate">${escapeHTML(f.name)}</span>
            </div>
          `,
        )
        .join("");

      return `
        <div class="p-3.5 space-y-2.5 bg-white">
          <div class="flex items-start gap-3">
            ${renderProductThumb(product, "w-14 h-14 rounded-xl shrink-0 border border-line", "w-10 h-10")}

            <div class="min-w-0 flex-1">
              <div class="flex items-start justify-between gap-2">
                <p class="text-sm font-bold text-ink leading-snug">${escapeHTML(product.name)}</p>
                <span class="text-sm font-bold text-ink tabular-nums shrink-0">${formatBRL(subtotal)}</span>
              </div>

              <!-- Lista compacta dos sabores com badge numérico -->
              <div class="mt-2 space-y-1">
                ${flavorsBadgesHtml}
              </div>

              ${
                item.note
                  ? `<p class="mt-2 rounded-lg bg-surface px-2.5 py-1.5 text-[11px] text-ink-muted"><strong class="text-ink">Obs:</strong> ${escapeHTML(item.note)}</p>`
                  : ""
              }
            </div>
          </div>

          <!-- Ações do item: Editar + Lixeira / Quantidade -->
          <div class="flex items-center justify-between gap-2 pt-1 pl-[68px]">
            <button
              type="button"
              data-edit-cart-key="${escapeHTML(item.key)}"
              class="inline-flex items-center gap-1 text-xs font-bold text-action hover:underline underline-offset-2 cursor-pointer"
            >
              <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
              </svg>
              Editar
            </button>

            <div class="inline-flex items-center gap-1 rounded-xl border border-line bg-surface p-0.5">
              <button
                type="button"
                data-cart-action="dec"
                data-cart-key="${escapeHTML(item.key)}"
                aria-label="${item.quantity === 1 ? "Remover item" : "Diminuir quantidade"}"
                class="w-7 h-7 rounded-lg hover:bg-white text-action font-bold flex items-center justify-center cursor-pointer"
              >
                ${
                  item.quantity === 1
                    ? `<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>`
                    : "−"
                }
              </button>
              <span class="min-w-[20px] text-center text-xs font-bold text-ink tabular-nums">
                ${item.quantity}
              </span>
              <button
                type="button"
                data-cart-action="inc"
                data-cart-key="${escapeHTML(item.key)}"
                ${!canPlus ? "disabled" : ""}
                aria-label="Adicionar mais uma caixa igual"
                class="w-7 h-7 rounded-lg hover:bg-white disabled:text-ink-muted/35 text-action font-bold flex items-center justify-center cursor-pointer"
              >
                +
              </button>
            </div>
          </div>
        </div>
      `;
    })
    .join("");
}

function renderDeliveryZones() {
  const container = document.getElementById("delivery-zones-container");
  if (!container) return;

  const options = getDeliveryOptions();
  if (!options.some((z) => z.id === state.selectedZoneId)) {
    state.selectedZoneId = options[0].id;
  }

  container.innerHTML = options
    .map((zone) => {
      const selected = zone.id === state.selectedZoneId;
      const feeLabel = zone.isFreightToArrange
        ? "A combinar"
        : zone.fee > 0
          ? `+ ${formatBRL(zone.fee)}`
          : "Grátis";
      const feeClass = zone.isFreightToArrange
        ? "text-amber-800"
        : zone.fee > 0
          ? "text-ink"
          : "text-success";

      return `
        <label class="zone-option ${selected ? "is-selected" : ""} flex items-center justify-between gap-3 px-3.5 py-3 cursor-pointer">
          <div class="flex items-center gap-3 min-w-0">
            <input
              type="radio"
              name="delivery_mode"
              value="${escapeHTML(zone.id)}"
              required
              ${selected ? "checked" : ""}
              class="w-4 h-4 accent-[#4D1E11] shrink-0"
            />
            <div class="min-w-0">
              <span class="block text-sm font-bold text-ink leading-tight">
                ${escapeHTML(zone.label)}
              </span>
              ${
                zone.subtitle
                  ? `<span class="block text-[11px] text-ink-muted mt-0.5">${escapeHTML(zone.subtitle)}</span>`
                  : ""
              }
            </div>
          </div>
          <span class="text-xs font-bold ${feeClass} whitespace-nowrap tabular-nums">
            ${feeLabel}
          </span>
        </label>
      `;
    })
    .join("");

  updateAddressVisibility();
}

function isPickupZone(zone) {
  return !zone || !zone.requiresAddress || zone.id === "retirada" || zone.label === "Retirada no Local";
}

function updateAddressVisibility() {
  const zone = getSelectedZone();
  const isDelivery = !isPickupZone(zone);
  const isFreightToArrange = Boolean(zone?.isFreightToArrange);

  document.getElementById("address-fields-section").classList.toggle("hidden", !isDelivery);
  document.getElementById("neighborhood-wrapper")?.classList.toggle("hidden", !isDelivery);
  document.getElementById("freight-arrange-notice")?.classList.toggle("hidden", !isFreightToArrange);

  const streetInput = document.getElementById("input-street");
  const numberInput = document.getElementById("input-number");
  const neighborhoodInput = document.getElementById("input-neighborhood");

  if (streetInput) streetInput.required = isDelivery;
  if (numberInput) numberInput.required = isDelivery;
  if (neighborhoodInput) neighborhoodInput.required = isDelivery;
}

function refreshScheduledDateConstraints() {
  const dateInput = document.getElementById("input-scheduled-date");
  const hintEl = document.getElementById("scheduled-min-date-hint");
  const minDateYMD = getMinScheduledDateYMD();

  if (dateInput) {
    dateInput.min = minDateYMD;
    if (dateInput.value && dateInput.value < minDateYMD) {
      dateInput.value = minDateYMD;
      state.scheduledDate = minDateYMD;
    }
  }
  if (hintEl) {
    hintEl.textContent = `Disponível a partir de ${formatYMDToBR(minDateYMD)} (mín. ${MIN_SCHEDULE_LEAD_DAYS} dias).`;
  }
}

function updateStockSwitchWarning() {
  const box = document.getElementById("stock-switch-warning");
  const textEl = document.getElementById("stock-switch-warning-text");
  if (!box || !textEl) return;

  if (isScheduledMode() || state.cartItems.length === 0) {
    box.classList.add("hidden");
    return;
  }

  const issues = getCartImmediateStockIssues();
  if (issues.length > 0) {
    textEl.textContent = `Para Pronta Entrega hoje, ajuste os sabores sem estoque imediato: ${issues.join("; ")}. Ou mantenha como Encomenda Agendada!`;
    box.classList.remove("hidden");
  } else {
    box.classList.add("hidden");
  }
}

function updateOrderModeUI() {
  const scheduled = isScheduledMode();

  // Sincroniza botões de modalidade no cabeçalho e dentro da sacola
  document.querySelectorAll("[data-order-type]").forEach((btn) => {
    if (!btn.classList.contains("mode-option-btn")) return;
    btn.classList.toggle("is-active", btn.dataset.orderType === state.orderType);
  });

  // Banner informativo no cabeçalho
  const menuBanner = document.getElementById("menu-scheduled-banner");
  if (menuBanner) menuBanner.classList.toggle("hidden", !scheduled);

  // Campos de agendamento e plano de pagamento na sacola
  const scheduledSection = document.getElementById("scheduled-fields-section");
  const paymentPlanSection = document.getElementById("payment-plan-section");
  if (scheduledSection) scheduledSection.classList.toggle("hidden", !scheduled);
  if (paymentPlanSection) paymentPlanSection.classList.toggle("hidden", !scheduled);

  const dateInput = document.getElementById("input-scheduled-date");
  const slotSelect = document.getElementById("input-scheduled-slot");
  const customTimeInput = document.getElementById("input-scheduled-custom-time");
  const customTimeWrap = document.getElementById("scheduled-custom-time-wrapper");

  if (dateInput) dateInput.required = scheduled;
  if (slotSelect) slotSelect.required = scheduled;

  const isCustomSlot = scheduled && (slotSelect?.value === "custom" || state.scheduledSlot === "custom");
  if (customTimeWrap) customTimeWrap.classList.toggle("hidden", !isCustomSlot);
  if (customTimeInput) customTimeInput.required = isCustomSlot;

  refreshScheduledDateConstraints();
  updateStockSwitchWarning();
}

function setOrderType(newType) {
  if (newType !== "delivery_now" && newType !== "scheduled") return;
  if (state.orderType === newType) return;

  state.orderType = newType;
  if (newType === "delivery_now") {
    state.paymentPlan = "full";
  }

  clearCheckoutError();
  updateOrderModeUI();
  renderStorefront();

  if (state.flavorModal.productId) {
    renderFlavorModalContent();
  }
  if (isCheckoutOpen()) {
    renderDrawerCartItems();
    updateCheckoutSummary();
  }
}

function updatePaymentPlanUI() {
  const { grandTotal } = getCartTotals();
  const depositAmount = Number((grandTotal / 2).toFixed(2));
  const remainingAmount = Number((grandTotal - depositAmount).toFixed(2));
  const zone = getSelectedZone();
  const isPickup = isPickupZone(zone);
  const isFreightToArrange = Boolean(zone?.isFreightToArrange);
  const deliveryWord = isPickup ? "retirada" : "entrega";

  const fullEl = document.getElementById("plan-full-amount");
  const depEl = document.getElementById("plan-deposit-amount");
  const depSubEl = document.getElementById("plan-deposit-sub");

  if (fullEl) fullEl.textContent = formatBRL(grandTotal);
  if (depEl) depEl.textContent = formatBRL(depositAmount);
  if (depSubEl) {
    depSubEl.textContent = isFreightToArrange
      ? `Restante na entrega: ${formatBRL(remainingAmount)} + frete a combinar`
      : `Restante na ${deliveryWord}: ${formatBRL(remainingAmount)}`;
  }

  document.querySelectorAll('#payment-plan-container input[name="payment_plan"]').forEach((radio) => {
    const isChecked = radio.value === state.paymentPlan;
    radio.checked = isChecked;
    const label = radio.closest(".zone-option");
    if (label) label.classList.toggle("is-selected", isChecked);
  });
}

function updateCheckoutSummary() {
  const {
    itemsSubtotal,
    deliveryFee,
    grandTotal,
    amountPaidNow,
    remainingBalance,
    isDeposit50,
  } = getCartTotals();
  const zone = getSelectedZone();
  const isPickup = isPickupZone(zone);
  const isFreightToArrange = Boolean(zone?.isFreightToArrange);
  const deliveryWord = isPickup ? "retirada" : "entrega";

  document.getElementById("summary-subtotal").textContent = formatBRL(itemsSubtotal);

  const deliveryEl = document.getElementById("summary-delivery");
  if (deliveryEl) {
    deliveryEl.textContent = isFreightToArrange
      ? "A combinar"
      : deliveryFee > 0
        ? formatBRL(deliveryFee)
        : "Grátis";
    deliveryEl.classList.remove("text-success", "text-amber-800", "text-ink");
    deliveryEl.classList.add(
      isFreightToArrange ? "text-amber-800" : deliveryFee > 0 ? "text-ink" : "text-success",
    );
  }

  const orderTotalRow = document.getElementById("summary-order-total-row");
  const orderTotalEl = document.getElementById("summary-order-total");
  const pixLabelEl = document.getElementById("summary-pix-label");
  const summaryTotalEl = document.getElementById("summary-total");
  const remainingRow = document.getElementById("summary-remaining-row");
  const remainingLabelEl = document.getElementById("summary-remaining-label");
  const remainingEl = document.getElementById("summary-remaining");

  if (orderTotalRow) orderTotalRow.classList.toggle("hidden", !isDeposit50);
  if (orderTotalEl) orderTotalEl.textContent = formatBRL(grandTotal);
  if (pixLabelEl) {
    pixLabelEl.textContent = isDeposit50
      ? isFreightToArrange
        ? "Sinal Pix agora (50% produtos)"
        : "Sinal Pix agora (50%)"
      : isFreightToArrange
        ? "Total dos produtos no Pix"
        : "Total a pagar agora no Pix";
  }
  if (summaryTotalEl) summaryTotalEl.textContent = formatBRL(amountPaidNow);
  if (remainingRow) remainingRow.classList.toggle("hidden", !isDeposit50);
  if (remainingLabelEl) {
    remainingLabelEl.textContent = isFreightToArrange
      ? "Restante na entrega (50% + frete)"
      : `Restante na ${deliveryWord} (50%)`;
  }
  if (remainingEl) remainingEl.textContent = formatBRL(remainingBalance);

  // Barra fixa final da sacola
  const footerLabel = document.getElementById("footer-pay-now-label");
  const footerValue = document.getElementById("footer-pay-now-value");
  if (footerLabel) {
    footerLabel.textContent = isDeposit50
      ? "Sinal agora (50% Pix)"
      : isFreightToArrange
        ? "Produtos no Pix"
        : "Total no Pix";
  }
  if (footerValue) footerValue.textContent = formatBRL(amountPaidNow);

  updatePaymentPlanUI();
  updateStockSwitchWarning();

  const submitBtnText = document.getElementById("submit-btn-text");
  if (!state.isSubmitting && submitBtnText) {
    if (isDeposit50) {
      submitBtnText.textContent = "Gerar Pix (50%)";
    } else if (isScheduledMode()) {
      submitBtnText.textContent = "Agendar · Gerar Pix";
    } else {
      submitBtnText.textContent = "Gerar Pix";
    }
  }
}

function openCheckoutDrawer() {
  if (state.cartItems.length === 0) return;

  clearCheckoutError();
  updateOrderModeUI();
  renderDrawerCartItems();
  renderDeliveryZones();
  updateCheckoutSummary();

  const backdrop = document.getElementById("checkout-drawer-backdrop");
  const drawer = document.getElementById("checkout-drawer");

  backdrop.classList.remove("hidden");
  drawer.classList.remove("hidden");
  drawer.classList.add("flex");
  document.body.classList.add("modal-open");

  requestAnimationFrame(() => {
    backdrop.classList.remove("opacity-0");
    drawer.classList.remove("translate-y-full", "sm:translate-y-4", "sm:opacity-0");
    drawer.classList.add("translate-y-0", "sm:opacity-100");
  });
}

function closeCheckoutDrawer() {
  const backdrop = document.getElementById("checkout-drawer-backdrop");
  const drawer = document.getElementById("checkout-drawer");

  backdrop.classList.add("opacity-0");
  drawer.classList.add("translate-y-full", "sm:translate-y-4", "sm:opacity-0");
  drawer.classList.remove("translate-y-0", "sm:opacity-100");

  setTimeout(() => {
    backdrop.classList.add("hidden");
    drawer.classList.add("hidden");
    drawer.classList.remove("flex");
    if (!isPixModalOpen() && !state.flavorModal.productId) {
      document.body.classList.remove("modal-open");
    }
  }, 240);
}

function showCheckoutError(message) {
  const el = document.getElementById("checkout-error");
  el.textContent = message;
  el.classList.remove("hidden");
  el.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function clearCheckoutError() {
  const el = document.getElementById("checkout-error");
  el.textContent = "";
  el.classList.add("hidden");
}

function getSavedCustomerData() {
  try {
    const raw = localStorage.getItem(STORAGE_CUSTOMER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveCustomerFormToStorage(data) {
  try {
    localStorage.setItem(STORAGE_CUSTOMER_KEY, JSON.stringify(data));
  } catch {
    // Modo privado restrito
  }
}

function restoreCustomerFormFromStorage() {
  const saved = getSavedCustomerData();
  if (!saved) return;

  if (saved.customer_name) document.getElementById("input-name").value = saved.customer_name;
  if (saved.customer_whatsapp) {
    const masked = formatWhatsappMask(saved.customer_whatsapp);
    document.getElementById("input-whatsapp").value = masked;
    document.getElementById("lookup-whatsapp-input").value = masked;
  }
  if (saved.neighborhood) document.getElementById("input-neighborhood").value = saved.neighborhood;
  if (saved.street) document.getElementById("input-street").value = saved.street;
  if (saved.number) document.getElementById("input-number").value = saved.number;
  if (saved.complement) document.getElementById("input-complement").value = saved.complement;
  if (saved.reference) document.getElementById("input-reference").value = saved.reference;
}

// ============================================================================
// 10. ENVIO DO PEDIDO PARA EDGE FUNCTION `create-order`
// ============================================================================
function setSubmitLoading(loading) {
  state.isSubmitting = loading;
  const btn = document.getElementById("submit-order-btn");
  const textEl = document.getElementById("submit-btn-text");

  btn.disabled = loading;

  if (loading) {
    textEl.innerHTML = `<span class="inline-flex items-center gap-2"><span class="btn-spinner"></span>Gerando Pix...</span>`;
  } else {
    updateCheckoutSummary();
  }
}

async function handleCheckoutSubmit(event) {
  event.preventDefault();
  if (state.isSubmitting) return;

  clearCheckoutError();

  if (state.cartItems.length === 0) {
    showCheckoutError("Adicione pelo menos uma caixa à sacola.");
    return;
  }

  // Validação da modalidade (Pronta Entrega vs. Encomenda Agendada)
  const scheduled = isScheduledMode();
  let scheduledDateValue = null;
  let scheduledTimeSlotValue = null;
  const paymentPlanValue = scheduled ? state.paymentPlan : "full";

  if (scheduled) {
    const dateInput = document.getElementById("input-scheduled-date");
    const slotSelect = document.getElementById("input-scheduled-slot");
    const customTimeInput = document.getElementById("input-scheduled-custom-time");
    const minDateYMD = getMinScheduledDateYMD();
    const rawDate = (dateInput?.value || "").trim();

    if (!rawDate || !isValidCalendarYMD(rawDate)) {
      showCheckoutError("Selecione uma data válida para a sua encomenda.");
      dateInput?.focus();
      return;
    }

    if (rawDate < minDateYMD) {
      showCheckoutError(
        `Encomendas precisam de no mínimo ${MIN_SCHEDULE_LEAD_DAYS} dias de antecedência. Escolha uma data a partir de ${formatYMDToBR(minDateYMD)}.`,
      );
      dateInput?.focus();
      return;
    }

    const rawSlot = (slotSelect?.value || "").trim();
    if (rawSlot === "custom") {
      const customTime = (customTimeInput?.value || "").trim();
      if (!customTime) {
        showCheckoutError("Informe o horário específico desejado para a encomenda.");
        customTimeInput?.focus();
        return;
      }
      scheduledTimeSlotValue = `Horário específico: ${customTime}`;
    } else if (!rawSlot) {
      showCheckoutError("Selecione o período/horário da sua encomenda.");
      slotSelect?.focus();
      return;
    } else {
      scheduledTimeSlotValue = rawSlot;
    }

    scheduledDateValue = rawDate;
  } else {
    const stockIssues = getCartImmediateStockIssues();
    if (stockIssues.length > 0) {
      showCheckoutError(
        `Estoque imediato insuficiente para Pronta Entrega: ${stockIssues.join("; ")}. Ajuste sua sacola ou selecione "Agendar Encomenda".`,
      );
      return;
    }
  }

  const zone = getSelectedZone();
  const customerName = document.getElementById("input-name").value.trim();
  const customerWhatsappRaw = document.getElementById("input-whatsapp").value.trim();
  const whatsappDigits = customerWhatsappRaw.replace(/\D/g, "");
  const neighborhood = document.getElementById("input-neighborhood").value.trim();
  const street = document.getElementById("input-street").value.trim();
  const number = document.getElementById("input-number").value.trim();
  const complement = document.getElementById("input-complement").value.trim();
  const reference = document.getElementById("input-reference").value.trim();

  if (customerName.length < 2) {
    showCheckoutError("Por favor, informe seu nome completo.");
    document.getElementById("input-name").focus();
    return;
  }

  if (whatsappDigits.length < 10 || whatsappDigits.length > 13) {
    showCheckoutError("Informe um WhatsApp válido com DDD (ex: 21 99999-9999).");
    document.getElementById("input-whatsapp").focus();
    return;
  }

  const isPickup = isPickupZone(zone);
  const isFreightToArrange = Boolean(zone?.isFreightToArrange);
  let fullAddressPreview = "Retirada no Local";

  if (!isPickup) {
    if (neighborhood.length < 2) {
      showCheckoutError("Informe o Bairro / Cidade e o endereço completo (rua e número) para entrega.");
      showToast("Informe o Bairro / Cidade para entrega.");
      document.getElementById("input-neighborhood").focus();
      return;
    }

    const streetAndNumber = [street, number].filter(Boolean).join(", ").trim();
    if (!street || street.length < 3 || !number || streetAndNumber.length < 5) {
      showCheckoutError("Informe o endereço completo (rua e número) para entrega.");
      showToast("Preencha rua e número para entrega.");
      if (!street || street.length < 3) {
        document.getElementById("input-street").focus();
      } else {
        document.getElementById("input-number").focus();
      }
      return;
    }

    const parts = [`${street}, ${number}`];
    if (complement) parts.push(complement);
    parts.push(neighborhood);
    fullAddressPreview = parts.join(" - ") + (reference ? ` (Ref: ${reference})` : "");

    if (fullAddressPreview.trim().length < 5) {
      showCheckoutError("Informe o endereço completo (rua e número) para entrega.");
      document.getElementById("input-street").focus();
      return;
    }
  }

  // Salva WhatsApp e endereço no localStorage para agilizar próximas compras e "Meus Pedidos"
  saveCustomerFormToStorage({
    customer_name: customerName,
    customer_whatsapp: whatsappDigits,
    neighborhood,
    street,
    number,
    complement,
    reference,
  });
  document.getElementById("lookup-whatsapp-input").value = formatWhatsappMask(whatsappDigits);

  const deliveryZoneValue = isPickup ? "Retirada no Local" : neighborhood;

  // Agrega observações opcionais preenchidas nas caixas para enviar ao Telegram
  const aggregatedNotes = state.cartItems
    .filter((item) => item.note && item.note.trim())
    .map((item) => {
      const prod = getProductById(item.productId);
      return `${prod ? prod.name : item.productId}: ${item.note.trim()}`;
    })
    .join(" | ")
    .slice(0, 200);

  const payload = {
    order_type: state.orderType,
    scheduled_date: scheduledDateValue,
    scheduled_time_slot: scheduledTimeSlotValue,
    payment_plan: paymentPlanValue,
    customer_name: customerName,
    customer_whatsapp: whatsappDigits,
    delivery_mode: zone.id,
    delivery_zone: deliveryZoneValue,
    full_address: fullAddressPreview,
    notes: aggregatedNotes,
    address: {
      street,
      number,
      complement,
      neighborhood,
      reference,
    },
    items: state.cartItems.map((item) => ({
      id: item.productId,
      quantity: item.quantity,
      flavors: item.flavors.map((f) => ({ id: f.id, units: f.units })),
    })),
  };

  setSubmitLoading(true);

  try {
    const response = await fetch(`${CONFIG.SUPABASE_URL}/functions/v1/create-order`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: CONFIG.SUPABASE_ANON_KEY,
        Authorization: `Bearer ${CONFIG.SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify(payload),
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok || !data.order_id || !data.qr_code) {
      if (response.status === 409) {
        await fetchFlavors();
        renderDrawerCartItems();
      }
      throw new Error(
        data.error || "Não foi possível gerar o Pix agora. Tente novamente em instantes.",
      );
    }

    const resolvedZone = data.delivery_zone || deliveryZoneValue;
    const resolvedFreightToArrange =
      typeof data.is_freight_to_arrange === "boolean"
        ? data.is_freight_to_arrange
        : isFreightToArrange;

    state.activeOrder = {
      ...data,
      deliveryZone: resolvedZone,
      zoneLabel: isPickup
        ? "Retirada no Local"
        : resolvedFreightToArrange
          ? `${resolvedZone} · Frete a combinar`
          : resolvedZone,
      isFreightToArrange: resolvedFreightToArrange,
      isPickup,
      customerName,
      customerWhatsapp: whatsappDigits,
    };

    closeCheckoutDrawer();
    openPixModal(state.activeOrder);
  } catch (err) {
    console.error("[La Dolce] Erro ao criar pedido:", err);
    showCheckoutError(
      err.message || "Falha de conexão. Verifique sua internet e tente novamente.",
    );
  } finally {
    setSubmitLoading(false);
  }
}

// ============================================================================
// 11. MODAL PIX, COPIA E COLA & POLLING AUTOMÁTICO
// ============================================================================
function isPixModalOpen() {
  const modal = document.getElementById("pix-modal-backdrop");
  return modal && !modal.classList.contains("hidden");
}

function showPixView(viewName) {
  document.getElementById("pix-pending-view").classList.toggle("hidden", viewName !== "pending");
  document.getElementById("pix-paid-view").classList.toggle("hidden", viewName !== "paid");
  document.getElementById("pix-expired-view").classList.toggle("hidden", viewName !== "expired");
}

function openPixModal(order) {
  const isScheduled = order.order_type === "scheduled";
  const isDeposit50 = order.payment_plan === "deposit_50";
  const amountPaidNow = Number(order.amount_paid_now ?? order.total_amount);
  const remainingBalance = Number(order.remaining_balance ?? 0);
  const deliveryWord = order.isPickup ? "retirada" : "entrega";

  document.getElementById("pix-modal-title").textContent = isScheduled
    ? isDeposit50
      ? "Pix do Sinal (50%) — Encomenda"
      : "Pix da Encomenda Agendada"
    : "Pagamento via Pix";
  document.getElementById("pix-order-short-id").textContent = `${isScheduled ? "Encomenda" : "Pedido"} #${order.short_id}`;

  const pixAmountLabel = document.getElementById("pix-amount-label");
  if (pixAmountLabel) {
    pixAmountLabel.textContent = isDeposit50
      ? "Sinal de 50% a pagar agora no Pix"
      : "Valor a pagar";
  }
  document.getElementById("pix-amount-text").textContent = formatBRL(amountPaidNow);

  const scheduledInfoBox = document.getElementById("pix-scheduled-info");
  const scheduledDateLine = document.getElementById("pix-scheduled-date-line");
  const scheduledBalanceLine = document.getElementById("pix-scheduled-balance-line");
  const freightSuffix = order.isFreightToArrange ? " + frete a combinar" : "";
  if (scheduledInfoBox) {
    scheduledInfoBox.classList.toggle("hidden", !isScheduled);
    if (isScheduled) {
      scheduledDateLine.textContent = `Encomenda: ${formatYMDToBR(order.scheduled_date)} · ${order.scheduled_time_slot || ""}`;
      scheduledBalanceLine.textContent = isDeposit50
        ? `Total produtos: ${formatBRL(order.total_amount)} · Restante na ${deliveryWord}: ${formatBRL(remainingBalance)}${freightSuffix}`
        : `Total da encomenda: ${formatBRL(order.total_amount)} (100% no Pix${freightSuffix})`;
    }
  }

  const freightInfoBox = document.getElementById("pix-freight-info");
  if (freightInfoBox) {
    freightInfoBox.classList.toggle("hidden", !order.isFreightToArrange);
  }

  document.getElementById("pix-qr-image").src = `data:image/png;base64,${order.qr_code_base64}`;
  document.getElementById("pix-code-preview").textContent = order.qr_code;

  const copyBtn = document.getElementById("copy-pix-btn");
  const copyLabel = document.getElementById("copy-pix-label");
  copyBtn.classList.remove("bg-success");
  copyBtn.classList.add("bg-action", "hover:bg-action-hover");
  copyLabel.textContent = "Copiar Código Pix";

  showPixView("pending");

  const modal = document.getElementById("pix-modal-backdrop");
  modal.classList.remove("hidden");
  modal.classList.add("flex");
  document.body.classList.add("modal-open");

  startCountdown(order.expires_at);
  startOrderStatusPolling(order.order_id);
}

function closePixModal() {
  stopOrderStatusPolling();
  stopCountdown();

  const modal = document.getElementById("pix-modal-backdrop");
  modal.classList.add("hidden");
  modal.classList.remove("flex");
  document.body.classList.remove("modal-open");
}

function startCountdown(expiresAtIso) {
  stopCountdown();
  const countdownEl = document.getElementById("pix-countdown");
  const expiresMs = expiresAtIso
    ? new Date(expiresAtIso).getTime()
    : Date.now() + 30 * 60 * 1000;

  const tick = () => {
    const remainingSec = Math.max(0, Math.floor((expiresMs - Date.now()) / 1000));
    const minutes = String(Math.floor(remainingSec / 60)).padStart(2, "0");
    const seconds = String(remainingSec % 60).padStart(2, "0");
    countdownEl.textContent = `${minutes}:${seconds}`;

    if (remainingSec === 0) {
      stopCountdown();
      stopOrderStatusPolling();
      showPixView("expired");
    }
  };

  tick();
  state.countdownTimerId = setInterval(tick, 1000);
}

function stopCountdown() {
  if (state.countdownTimerId) {
    clearInterval(state.countdownTimerId);
    state.countdownTimerId = null;
  }
}

function startOrderStatusPolling(orderId) {
  stopOrderStatusPolling();
  state.pollTimerId = setInterval(() => {
    checkOrderStatus(orderId, false);
  }, PIX_POLL_INTERVAL_MS);
}

function stopOrderStatusPolling() {
  if (state.pollTimerId) {
    clearInterval(state.pollTimerId);
    state.pollTimerId = null;
  }
}

async function checkOrderStatus(orderId, isManual = false) {
  if (!orderId) return;

  try {
    const resp = await fetch(`${CONFIG.SUPABASE_URL}/rest/v1/rpc/get_order_status`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: CONFIG.SUPABASE_ANON_KEY,
        Authorization: `Bearer ${CONFIG.SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify({ p_order_id: orderId }),
    });

    if (!resp.ok) return;

    const rows = await resp.json();
    const record = Array.isArray(rows) ? rows[0] : rows;
    if (!record || !record.status) return;

    if (["paid", "deposit_paid", "preparing", "out_for_delivery", "delivered"].includes(record.status)) {
      handlePaymentConfirmed();
      return;
    }

    if (record.status === "cancelled" || record.status === "expired") {
      stopOrderStatusPolling();
      stopCountdown();
      showPixView("expired");
      return;
    }

    if (isManual) {
      showToast("Ainda aguardando confirmação do banco...");
    }
  } catch (err) {
    console.warn("[La Dolce] Erro no polling de status:", err);
  }
}

function handlePaymentConfirmed() {
  stopOrderStatusPolling();
  stopCountdown();

  const order = state.activeOrder;
  const isScheduled = order.order_type === "scheduled";
  const isDeposit50 = order.payment_plan === "deposit_50";
  const amountPaidNow = Number(order.amount_paid_now ?? order.total_amount);
  const remainingBalance = Number(order.remaining_balance ?? 0);
  const deliveryWord = order.isPickup ? "retirada" : "entrega";

  document.getElementById("pix-modal-title").textContent = isScheduled
    ? "Encomenda Confirmada"
    : "Pedido Confirmado";
  document.getElementById("paid-order-short-id").textContent = `#${order.short_id}`;

  const headingEl = document.getElementById("paid-heading-text");
  if (headingEl) {
    if (isScheduled && isDeposit50) {
      headingEl.textContent = "Sinal de 50% Pago! Sua encomenda está confirmada.";
    } else if (isScheduled) {
      headingEl.textContent = "Encomenda Paga e Agendada com sucesso!";
    } else {
      headingEl.textContent = "Pedido Pago! Já estamos preparando suas palhas.";
    }
  }

  const scheduleRow = document.getElementById("paid-order-schedule-row");
  const scheduleEl = document.getElementById("paid-order-schedule");
  if (scheduleRow && scheduleEl) {
    scheduleRow.classList.toggle("hidden", !isScheduled);
    if (isScheduled) {
      scheduleEl.textContent = `${formatYMDToBR(order.scheduled_date)} · ${order.scheduled_time_slot || ""}`;
    }
  }

  const paidLabelEl = document.getElementById("paid-order-paid-label");
  if (paidLabelEl) {
    paidLabelEl.textContent = isDeposit50 ? "Sinal pago no Pix (50%)" : "Valor pago";
  }
  document.getElementById("paid-order-total").textContent = formatBRL(amountPaidNow);

  const remainingRow = document.getElementById("paid-order-remaining-row");
  const remainingLabelEl = document.getElementById("paid-order-remaining-label");
  const remainingEl = document.getElementById("paid-order-remaining");
  if (remainingRow && remainingLabelEl && remainingEl) {
    remainingRow.classList.toggle("hidden", !isDeposit50);
    if (isDeposit50) {
      remainingLabelEl.textContent = order.isFreightToArrange
        ? "Restante na entrega (50% + frete)"
        : `Restante na ${deliveryWord} (50%)`;
      remainingEl.textContent = formatBRL(remainingBalance);
    }
  }

  document.getElementById("paid-order-zone").textContent = order.zoneLabel;

  const storePhone = CONFIG.STORE_WHATSAPP.replace(/\D/g, "");
  const freightNote = order.isFreightToArrange
    ? ` Região informada: ${order.deliveryZone} (frete a combinar).`
    : "";
  const whatsappText = isScheduled
    ? isDeposit50
      ? `Olá, La Dolce Brasil! Acabei de pagar o sinal de 50% (${formatBRL(amountPaidNow)}) da encomenda #${order.short_id} (${order.customerName}) agendada para ${formatYMDToBR(order.scheduled_date)} (${order.scheduled_time_slot}). Restante na ${deliveryWord}: ${formatBRL(remainingBalance)}.${freightNote}`
      : `Olá, La Dolce Brasil! Acabei de pagar a encomenda #${order.short_id} (${order.customerName}) no valor de ${formatBRL(order.total_amount)}, agendada para ${formatYMDToBR(order.scheduled_date)} (${order.scheduled_time_slot}).${freightNote}`
    : `Olá, La Dolce Brasil! Acabei de pagar o pedido #${order.short_id} (${order.customerName}) no valor de ${formatBRL(order.total_amount)} e gostaria de acompanhar a entrega.${freightNote}`;
  document.getElementById("paid-whatsapp-btn").href =
    `https://wa.me/${storePhone}?text=${encodeURIComponent(whatsappText)}`;

  // Limpa sacola e atualiza estoque + Meus Pedidos
  state.cartItems = [];
  fetchFlavors();
  updateFloatingBar(false);
  if (order.customerWhatsapp) {
    fetchCustomerOrders(order.customerWhatsapp, true);
  }

  showPixView("paid");
}

async function copyPixCode() {
  const code = state.activeOrder?.qr_code;
  if (!code) return;

  let copied = false;
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(code);
      copied = true;
    } catch {
      copied = false;
    }
  }

  if (!copied) {
    const textarea = document.createElement("textarea");
    textarea.value = code;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange(0, code.length);
    try {
      copied = document.execCommand("copy");
    } catch {
      copied = false;
    }
    document.body.removeChild(textarea);
  }

  if (copied) {
    const btn = document.getElementById("copy-pix-btn");
    const label = document.getElementById("copy-pix-label");
    btn.classList.remove("bg-action", "hover:bg-action-hover");
    btn.classList.add("bg-success");
    label.textContent = "Copiado!";
    showToast("Código Pix copiado! Cole no app do seu banco.");

    setTimeout(() => {
      if (state.activeOrder) {
        btn.classList.remove("bg-success");
        btn.classList.add("bg-action", "hover:bg-action-hover");
        label.textContent = "Copiar Código Pix";
      }
    }, 3000);
  } else {
    showToast("Selecione e copie o código Pix acima.");
  }
}

// ============================================================================
// 12. ABA "MEUS PEDIDOS" (CONSULTA POR WHATSAPP VIA RPC LGPD-SAFE)
// ============================================================================
function switchTab(tabName) {
  state.activeTab = tabName;

  const isMenu = tabName === "menu";
  document.getElementById("menu-section").classList.toggle("hidden", !isMenu);
  document.getElementById("sticky-store-nav")?.classList.toggle("hidden", !isMenu);
  document.getElementById("my-orders-section").classList.toggle("hidden", isMenu);

  const headerOrdersLabel = document.getElementById("header-orders-label");
  if (headerOrdersLabel) {
    headerOrdersLabel.textContent = isMenu ? "Meus Pedidos" : "Cardápio";
  }

  updateFloatingBar(false);

  if (!isMenu) {
    const inputVal = document.getElementById("lookup-whatsapp-input").value.trim();
    if (inputVal.replace(/\D/g, "").length >= 10) {
      fetchCustomerOrders(inputVal, false);
    } else {
      renderCustomerOrdersList();
    }
    startOrdersAutoRefresh();
  } else {
    stopOrdersAutoRefresh();
  }
}

function setActiveSectionTab(sectionId) {
  state.activeSectionTab = sectionId;
  document.querySelectorAll("[data-section-tab]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.sectionTab === sectionId);
  });
}

function startOrdersAutoRefresh() {
  stopOrdersAutoRefresh();
  state.ordersRefreshTimerId = setInterval(() => {
    if (state.activeTab === "orders" && state.lastLookupWhatsapp) {
      fetchCustomerOrders(state.lastLookupWhatsapp, true);
    }
  }, ORDERS_REFRESH_INTERVAL_MS);
}

function stopOrdersAutoRefresh() {
  if (state.ordersRefreshTimerId) {
    clearInterval(state.ordersRefreshTimerId);
    state.ordersRefreshTimerId = null;
  }
}

async function fetchCustomerOrders(rawWhatsapp, silent = false) {
  const digits = String(rawWhatsapp || "").replace(/\D/g, "");
  if (digits.length < 10) {
    if (!silent) showToast("Digite um WhatsApp válido com DDD.");
    return;
  }

  state.lastLookupWhatsapp = digits;
  const listEl = document.getElementById("customer-orders-list");
  if (!silent && listEl) {
    listEl.innerHTML = `
      <div class="rounded-2xl bg-surface border border-line p-6 text-center text-xs text-ink-muted">
        Consultando seus pedidos...
      </div>
    `;
  }

  try {
    const resp = await fetch(`${CONFIG.SUPABASE_URL}/rest/v1/rpc/get_customer_orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: CONFIG.SUPABASE_ANON_KEY,
        Authorization: `Bearer ${CONFIG.SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify({ p_whatsapp: digits }),
    });

    if (!resp.ok) throw new Error("Falha ao consultar pedidos.");

    const orders = await resp.json();
    state.customerOrders = Array.isArray(orders) ? orders : [];

    updateActiveOrderBanner();
    renderCustomerOrdersList();
  } catch (err) {
    console.error("[La Dolce] Erro ao consultar Meus Pedidos:", err);
    if (!silent && listEl) {
      listEl.innerHTML = `
        <div class="rounded-2xl border border-red-200 bg-red-50 p-4 text-center text-xs text-red-800">
          Não foi possível consultar agora. Tente novamente em instantes.
        </div>
      `;
    }
  }
}

function updateActiveOrderBanner() {
  const activeOrder = state.customerOrders.find((o) =>
    ["paid", "deposit_paid", "preparing", "out_for_delivery"].includes(o.status),
  );

  const dot = document.getElementById("active-order-dot");
  const banner = document.getElementById("active-order-banner");

  if (!activeOrder) {
    dot?.classList.add("hidden");
    banner?.classList.add("hidden");
    return;
  }

  const meta = ORDER_STATUS_META[activeOrder.status] || ORDER_STATUS_META.paid;
  const isScheduled = activeOrder.order_type === "scheduled";
  dot?.classList.remove("hidden");
  banner?.classList.remove("hidden");
  document.getElementById("active-banner-title").textContent = isScheduled
    ? `Encomenda #${activeOrder.short_id} (${formatYMDToDayMonth(activeOrder.scheduled_date)}) · ${meta.label}`
    : `Pedido #${activeOrder.short_id} · ${meta.label}`;
  document.getElementById("active-banner-sub").textContent =
    `${activeOrder.delivery_zone} · Toque para acompanhar`;
}

function renderOrderProgressTimeline(status) {
  const meta = ORDER_STATUS_META[status];
  if (!meta || meta.stepIndex < 0) return "";

  return `
    <div class="mt-3 pt-3 border-t border-line">
      <div class="grid grid-cols-4 gap-1 text-center">
        ${ORDER_STEPS.map((step, idx) => {
          const isDone = idx < meta.stepIndex || (status === "delivered" && idx === 3);
          const isCurrent = idx === meta.stepIndex && status !== "delivered";
          const dotClass = isDone ? "is-done" : isCurrent ? "is-current" : "";
          const textClass = isDone || isCurrent ? "text-ink font-semibold" : "text-ink-muted";

          return `
            <div class="flex flex-col items-center gap-1">
              <span class="step-dot ${dotClass}">${isDone ? "✓" : idx + 1}</span>
              <span class="text-[10px] leading-tight ${textClass}">${step.shortLabel}</span>
            </div>
          `;
        }).join("")}
      </div>
    </div>
  `;
}

function renderCustomerOrdersList() {
  const listEl = document.getElementById("customer-orders-list");
  const refreshRow = document.getElementById("orders-refresh-row");
  const countLabel = document.getElementById("orders-count-label");

  if (!state.lastLookupWhatsapp) {
    refreshRow.classList.add("hidden");
    listEl.innerHTML = `
      <div class="rounded-2xl bg-surface border border-line p-7 text-center space-y-1.5">
        <p class="text-sm font-bold text-ink">Informe seu WhatsApp acima</p>
        <p class="text-xs text-ink-muted">
          Você verá o histórico e o acompanhamento em tempo real dos seus pedidos.
        </p>
      </div>
    `;
    return;
  }

  refreshRow.classList.remove("hidden");
  countLabel.textContent =
    state.customerOrders.length === 1
      ? "1 pedido encontrado"
      : `${state.customerOrders.length} pedidos encontrados`;

  if (state.customerOrders.length === 0) {
    listEl.innerHTML = `
      <div class="rounded-2xl bg-surface border border-line p-7 text-center space-y-2">
        <p class="text-sm font-bold text-ink">Nenhum pedido encontrado</p>
        <p class="text-xs text-ink-muted">
          Não localizamos pedidos para este número. Confira o DDD ou faça seu primeiro pedido no cardápio!
        </p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = state.customerOrders
    .map((order) => {
      const meta = ORDER_STATUS_META[order.status] || {
        label: order.status,
        badgeClass: "bg-surface text-ink border-line",
        stepIndex: -1,
      };

      const itemsHtml = (order.items || [])
        .map((item) => {
          const flavorsLine = formatFlavorsInline(item.flavors);
          return `
            <li class="text-xs">
              <span class="font-bold text-ink">${item.quantity}x ${escapeHTML(item.name)}</span>
              ${
                flavorsLine
                  ? `<span class="block text-[11px] text-ink-muted pl-3 mt-0.5">${escapeHTML(flavorsLine)}</span>`
                  : ""
              }
            </li>
          `;
        })
        .join("");

      const isScheduled = order.order_type === "scheduled";
      const isDeposit50 = order.payment_plan === "deposit_50";
      const amountPaidNow = Number(order.amount_paid_now ?? order.total_amount);
      const remainingBalance = Number(order.remaining_balance ?? 0);

      return `
        <article class="rounded-2xl bg-white border ${isScheduled ? "border-amber-300" : "border-line"} p-4 space-y-3 shadow-sm">
          ${
            isScheduled
              ? `
                <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-[11px] text-amber-950">
                  <span class="font-bold">Encomenda: ${escapeHTML(formatYMDToDayMonth(order.scheduled_date))} · ${escapeHTML(order.scheduled_time_slot || "")}</span>
                  <span class="font-semibold">${
                    isDeposit50
                      ? order.status === "delivered"
                        ? "100% Quitado"
                        : `Sinal ${formatBRL(amountPaidNow)} · Restante ${formatBRL(remainingBalance)}`
                      : "100% no Pix"
                  }</span>
                </div>
              `
              : ""
          }
          <div class="flex items-start justify-between gap-2">
            <div>
              <p class="text-sm font-bold text-ink">${isScheduled ? "Encomenda" : "Pedido"} #${escapeHTML(order.short_id)}</p>
              <p class="text-[11px] text-ink-muted mt-0.5">${escapeHTML(formatOrderDate(order.created_at))}</p>
            </div>
            <span class="inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${meta.badgeClass}">
              ${escapeHTML(meta.label)}
            </span>
          </div>

          <ul class="space-y-1.5 pt-2 border-t border-line">
            ${itemsHtml}
          </ul>

          <div class="flex items-center justify-between text-xs pt-2 border-t border-line">
            <span class="text-ink-muted truncate pr-2">${escapeHTML(order.delivery_zone)}</span>
            <span class="font-bold text-ink tabular-nums shrink-0">${formatBRL(order.total_amount)}</span>
          </div>

          ${renderOrderProgressTimeline(order.status)}
        </article>
      `;
    })
    .join("");
}

// ============================================================================
// 13. INICIALIZAÇÃO & EVENT LISTENERS
// ============================================================================
function init() {
  // Link de WhatsApp no rodapé
  const storePhone = CONFIG.STORE_WHATSAPP.replace(/\D/g, "");
  const footerWaLink = document.getElementById("footer-whatsapp-link");
  if (footerWaLink) {
    footerWaLink.href = `https://wa.me/${storePhone}?text=${encodeURIComponent(
      "Olá, La Dolce Brasil! Vim pelo cardápio online e tenho uma dúvida.",
    )}`;
  }

  renderStorefront();
  updateOrderModeUI();
  updateFloatingBar(false);
  restoreCustomerFormFromStorage();
  fetchFlavors();

  // Verifica silenciosamente se há pedido ativo
  const savedCustomer = getSavedCustomerData();
  if (savedCustomer?.customer_whatsapp) {
    fetchCustomerOrders(savedCustomer.customer_whatsapp, true);
  }

  // Navegação Cardápio / Meus Pedidos
  document.getElementById("tab-orders-btn").addEventListener("click", () => {
    switchTab(state.activeTab === "menu" ? "orders" : "menu");
  });
  document.getElementById("tab-menu-btn")?.addEventListener("click", () => switchTab("menu"));
  document.getElementById("active-order-banner").addEventListener("click", () => switchTab("orders"));

  // Busca em tempo real
  const searchInput = document.getElementById("menu-search-input");
  const clearSearchBtn = document.getElementById("clear-search-btn");
  const applySearch = (val) => {
    state.searchQuery = val;
    clearSearchBtn?.classList.toggle("hidden", !val.trim());
    renderStorefront();
  };
  searchInput?.addEventListener("input", (event) => applySearch(event.target.value));
  clearSearchBtn?.addEventListener("click", () => {
    if (searchInput) {
      searchInput.value = "";
      searchInput.focus();
    }
    applySearch("");
  });
  document.getElementById("reset-search-btn")?.addEventListener("click", () => {
    if (searchInput) searchInput.value = "";
    applySearch("");
  });

  // Abas horizontais das seções
  document.querySelectorAll("[data-section-tab]").forEach((tabBtn) => {
    tabBtn.addEventListener("click", () => {
      const targetId = tabBtn.dataset.sectionTab;
      setActiveSectionTab(targetId);
      const sectionEl = document.getElementById(targetId);
      if (sectionEl) {
        sectionEl.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
  });

  // Atualiza aba ativa suavemente ao rolar a vitrine
  const sectionIds = ["section-highlights", "section-boxes", "section-flavors"];
  window.addEventListener(
    "scroll",
    () => {
      if (state.activeTab !== "menu") return;
      const offset = 140;
      let current = sectionIds[0];
      for (const id of sectionIds) {
        const el = document.getElementById(id);
        if (el && !el.classList.contains("hidden")) {
          const top = el.getBoundingClientRect().top;
          if (top <= offset) current = id;
        }
      }
      if (current !== state.activeSectionTab) {
        setActiveSectionTab(current);
      }
    },
    { passive: true },
  );

  // Delegação de cliques global
  document.addEventListener("click", (event) => {
    const orderTypeBtn = event.target.closest("[data-order-type]");
    if (orderTypeBtn) {
      setOrderType(orderTypeBtn.dataset.orderType);
      return;
    }

    const openFlavorBtn = event.target.closest("[data-open-flavor-modal]");
    if (openFlavorBtn && !openFlavorBtn.disabled) {
      openFlavorModal(openFlavorBtn.dataset.openFlavorModal);
      return;
    }

    const quickFlavorBtn = event.target.closest("[data-quick-flavor-id]");
    if (quickFlavorBtn && !quickFlavorBtn.disabled) {
      openFlavorModal(PRODUCTS[0].id, {
        prefillFlavorId: quickFlavorBtn.dataset.quickFlavorId,
      });
      return;
    }

    const editCartBtn = event.target.closest("[data-edit-cart-key]");
    if (editCartBtn) {
      const cartKey = editCartBtn.dataset.editCartKey;
      const item = state.cartItems.find((i) => i.key === cartKey);
      if (item) {
        openFlavorModal(item.productId, { editCartKey: cartKey });
      }
      return;
    }

    const flavorBtn = event.target.closest("button[data-flavor-action][data-flavor-id]");
    if (flavorBtn) {
      const delta = flavorBtn.dataset.flavorAction === "inc" ? 1 : -1;
      adjustFlavorModalUnit(flavorBtn.dataset.flavorId, delta);
      return;
    }

    const cartBtn = event.target.closest("button[data-cart-action][data-cart-key]");
    if (cartBtn) {
      const delta = cartBtn.dataset.cartAction === "inc" ? 1 : -1;
      adjustCartLineQuantity(cartBtn.dataset.cartKey, delta);
    }
  });

  // Controles do Modal de Sabores
  document.getElementById("close-flavor-modal-btn").addEventListener("click", closeFlavorModal);
  document.getElementById("flavor-modal-backdrop").addEventListener("click", (event) => {
    if (event.target.id === "flavor-modal-backdrop") closeFlavorModal();
  });
  document.getElementById("clear-flavors-btn").addEventListener("click", () => {
    state.flavorModal.selection = {};
    renderFlavorModalContent();
  });
  document.getElementById("flavor-box-dec").addEventListener("click", () => adjustFlavorModalBoxQty(-1));
  document.getElementById("flavor-box-inc").addEventListener("click", () => adjustFlavorModalBoxQty(1));
  document.getElementById("flavor-note-input")?.addEventListener("input", (event) => {
    const val = event.target.value.slice(0, MAX_NOTE_LENGTH);
    state.flavorModal.note = val;
    const counterEl = document.getElementById("flavor-note-counter");
    if (counterEl) counterEl.textContent = `${val.length}/${MAX_NOTE_LENGTH}`;
  });
  document.getElementById("confirm-flavors-btn").addEventListener("click", confirmFlavorSelection);

  // Gaveta de Sacola / Checkout
  document.getElementById("open-checkout-btn").addEventListener("click", openCheckoutDrawer);
  document.getElementById("close-checkout-btn").addEventListener("click", closeCheckoutDrawer);
  document.getElementById("add-more-items-btn")?.addEventListener("click", closeCheckoutDrawer);
  document.getElementById("clear-cart-btn")?.addEventListener("click", () => {
    if (state.cartItems.length === 0) return;
    state.cartItems = [];
    renderStorefront();
    updateFloatingBar(false);
    closeCheckoutDrawer();
    showToast("Sacola limpa.");
  });
  document.getElementById("checkout-drawer-backdrop").addEventListener("click", closeCheckoutDrawer);

  document.getElementById("delivery-zones-container").addEventListener("change", (event) => {
    const radio = event.target.closest('input[name="delivery_mode"]');
    if (!radio) return;
    state.selectedZoneId = radio.value;
    renderDeliveryZones();
    updateCheckoutSummary();
  });

  // Controles de Encomenda Agendada no Checkout
  document.getElementById("switch-back-scheduled-btn")?.addEventListener("click", () => {
    setOrderType("scheduled");
  });

  document.getElementById("input-scheduled-date")?.addEventListener("change", (event) => {
    const val = event.target.value;
    const minYMD = getMinScheduledDateYMD();
    if (val && val < minYMD) {
      showCheckoutError(
        `A data mínima para encomenda é ${formatYMDToBR(minYMD)} (mínimo ${MIN_SCHEDULE_LEAD_DAYS} dias de antecedência).`,
      );
      event.target.value = minYMD;
      state.scheduledDate = minYMD;
      return;
    }
    clearCheckoutError();
    state.scheduledDate = val;
  });

  document.getElementById("input-scheduled-slot")?.addEventListener("change", (event) => {
    state.scheduledSlot = event.target.value;
    const isCustom = state.scheduledSlot === "custom";
    const wrap = document.getElementById("scheduled-custom-time-wrapper");
    const customInput = document.getElementById("input-scheduled-custom-time");
    if (wrap) wrap.classList.toggle("hidden", !isCustom);
    if (customInput) customInput.required = isCustom;
  });

  document.getElementById("input-scheduled-custom-time")?.addEventListener("input", (event) => {
    state.scheduledCustomTime = event.target.value;
  });

  document.getElementById("payment-plan-container")?.addEventListener("change", (event) => {
    const radio = event.target.closest('input[name="payment_plan"]');
    if (!radio) return;
    state.paymentPlan = radio.value === "deposit_50" ? "deposit_50" : "full";
    updateCheckoutSummary();
  });

  // Máscaras de WhatsApp
  document.getElementById("input-whatsapp").addEventListener("input", (event) => {
    event.target.value = formatWhatsappMask(event.target.value);
  });
  document.getElementById("lookup-whatsapp-input").addEventListener("input", (event) => {
    event.target.value = formatWhatsappMask(event.target.value);
  });

  // Envio do Checkout
  document.getElementById("checkout-form").addEventListener("submit", handleCheckoutSubmit);

  // Busca em Meus Pedidos
  document.getElementById("lookup-orders-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const val = document.getElementById("lookup-whatsapp-input").value;
    fetchCustomerOrders(val, false);
  });
  document.getElementById("refresh-orders-btn").addEventListener("click", () => {
    if (state.lastLookupWhatsapp) {
      fetchCustomerOrders(state.lastLookupWhatsapp, false);
      showToast("Status atualizado!");
    }
  });

  // Controles do Modal Pix
  document.getElementById("copy-pix-btn").addEventListener("click", copyPixCode);
  document.getElementById("close-pix-modal-btn").addEventListener("click", closePixModal);
  document.getElementById("manual-check-btn").addEventListener("click", () => {
    if (state.activeOrder?.order_id) {
      checkOrderStatus(state.activeOrder.order_id, true);
    }
  });
  document.getElementById("track-my-orders-btn").addEventListener("click", () => {
    closePixModal();
    switchTab("orders");
  });
  document.getElementById("new-order-btn").addEventListener("click", () => {
    state.activeOrder = null;
    closePixModal();
    switchTab("menu");
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
  document.getElementById("retry-pix-btn").addEventListener("click", () => {
    closePixModal();
    openCheckoutDrawer();
  });

  // Recarrega sabores automaticamente ao voltar para a aba da loja
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      fetchFlavors();
    }
  });

  // Tecla ESC
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (state.flavorModal.productId) closeFlavorModal();
    else if (isCheckoutOpen()) closeCheckoutDrawer();
  });
}

document.addEventListener("DOMContentLoaded", init);
