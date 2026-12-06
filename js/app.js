// ============================================================================
// LA DOLCE BRASIL — Web App de Pedidos Mobile-First (v2: Sabores + Meus Pedidos)
// Segurança: ZERO chaves privadas neste arquivo. Apenas chaves públicas.
// ============================================================================

// ============================================================================
// 1. CONFIGURAÇÃO CENTRAL
// ============================================================================
const CONFIG = {
  SUPABASE_URL: "https://qsbqiqzrpjzkgebeiivn.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_DyaWG5Jjk_2ybuekRgkvIw_C2dHrS67",
  STORE_WHATSAPP: "5521995577207",

  // Bairros e taxas fixas de entrega (espelhados em /supabase/functions/create-order/index.ts)
  DELIVERY_ZONES: [
    {
      id: "retirada",
      label: "Retirada no Local",
      subtitle: "Combine o horário pelo WhatsApp após o Pix",
      fee: 0.0,
      requiresAddress: false,
      askNeighborhood: false,
    },
    {
      id: "centro-recreio",
      label: "Centro / Recreio",
      subtitle: "Entrega rápida via Uber Entregas",
      fee: 8.0,
      requiresAddress: true,
      askNeighborhood: false,
    },
    {
      id: "demais-bairros",
      label: "Demais Bairros",
      subtitle: "Informe o bairro abaixo · Envio via Uber Entregas",
      fee: 12.0,
      requiresAddress: true,
      askNeighborhood: true,
    },
  ],
};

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
    badgeClass: "bg-emerald-600 text-white border-emerald-600",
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

const state = {
  activeTab: "menu", // 'menu' | 'orders'
  flavors: [], // [{ id, name, description, is_available, stock_units, sort_order }]
  flavorsLoaded: false,
  flavorsError: false,

  // Sacola: cada entrada representa uma combinação única de caixa + sabores
  // [{ key, productId, quantity, flavors: [{ id, name, units }] }]
  cartItems: [],
  selectedZoneId: CONFIG.DELIVERY_ZONES[1]?.id || CONFIG.DELIVERY_ZONES[0].id,
  isSubmitting: false,

  // Modal de seleção de sabores ativo
  flavorModal: {
    productId: null,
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

function formatWhatsappMask(raw) {
  const digits = String(raw || "").replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "").slice(0, 11);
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
  return (
    CONFIG.DELIVERY_ZONES.find((z) => z.id === state.selectedZoneId) ||
    CONFIG.DELIVERY_ZONES[0]
  );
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

// Calcula quantas unidades de cada sabor já estão reservadas na sacola do cliente
function getReservedFlavorUnitsInCart() {
  const reserved = {};
  for (const item of state.cartItems) {
    for (const f of item.flavors) {
      reserved[f.id] = (reserved[f.id] || 0) + f.units * item.quantity;
    }
  }
  return reserved;
}

// Estoque líquido disponível para o cliente adicionar mais unidades de um sabor
function getAvailableStockForFlavor(flavorId) {
  const flavor = getFlavorById(flavorId);
  if (!flavor || !flavor.is_available) return 0;
  const reserved = getReservedFlavorUnitsInCart()[flavorId] || 0;
  return Math.max(0, flavor.stock_units - reserved);
}

// Soma total de unidades (60g) disponíveis entre todos os sabores ativos (descontando sacola)
function getTotalAvailableUnits() {
  return state.flavors
    .filter((f) => f.is_available)
    .reduce((sum, f) => sum + getAvailableStockForFlavor(f.id), 0);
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

  return {
    totalBoxes,
    itemsSubtotal: itemsSubtotalCents / 100,
    deliveryFee: deliveryFeeCents / 100,
    grandTotal: (itemsSubtotalCents + deliveryFeeCents) / 100,
  };
}

function buildCartItemKey(productId, flavorsList) {
  const sig = flavorsList
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((f) => `${f.id}:${f.units}`)
    .join(",");
  return `${productId}|${sig}`;
}

function formatFlavorsInline(flavors) {
  if (!Array.isArray(flavors) || flavors.length === 0) return "";
  return flavors.map((f) => `${f.units}x ${f.name}`).join(" · ");
}

// ============================================================================
// 5. CARREGAMENTO DE SABORES E ESTOQUE AO VIVO (SUPABASE REST)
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

  renderAvailableFlavorsStrip();
  renderProducts();
  if (state.flavorModal.productId) {
    renderFlavorModalContent();
  }
}

function renderAvailableFlavorsStrip() {
  const strip = document.getElementById("available-flavors-strip");
  if (!strip) return;

  if (state.flavorsError) {
    strip.innerHTML = `<span class="text-[11px] text-amber-800">Não foi possível carregar os sabores. Recarregue a página.</span>`;
    return;
  }

  const activeWithStock = state.flavors.filter((f) => f.is_available && f.stock_units > 0);
  if (activeWithStock.length === 0) {
    strip.innerHTML = `<span class="inline-flex items-center gap-1.5 rounded-full bg-amber-50 border border-amber-200 px-3 py-1 text-[11px] font-medium text-amber-900">Fornada esgotada no momento · Voltamos em breve!</span>`;
    return;
  }

  strip.innerHTML = activeWithStock
    .map(
      (f) => `
        <span class="inline-flex items-center gap-1 rounded-full bg-chocolate-card border border-chocolate-border px-2.5 py-0.5 text-[11px] font-medium text-chocolate-ink">
          <span class="w-1.5 h-1.5 rounded-full bg-chocolate-sprinkle"></span>
          ${escapeHTML(f.name)}
        </span>
      `,
    )
    .join("");
}

// ============================================================================
// 6. RENDERIZAÇÃO DO CARDÁPIO E BARRA FLUTUANTE
// ============================================================================
function renderProductArtwork(product) {
  if (product.image) {
    return `
      <img
        src="${escapeHTML(product.image)}"
        alt="${escapeHTML(product.name)}"
        loading="lazy"
        class="w-24 h-24 sm:w-28 sm:h-28 rounded-2xl object-cover shrink-0 border border-chocolate-border"
      />
    `;
  }

  return `
    <div class="product-art-thumb w-24 h-24 sm:w-28 sm:h-28 rounded-2xl shrink-0 flex items-center justify-center shadow-inner" aria-hidden="true">
      <svg class="w-16 h-16 relative z-10" viewBox="0 0 64 64" fill="none">
        <rect x="10" y="24" width="24" height="22" rx="4" fill="#2F110A" stroke="#8C4A32" stroke-width="1.2" />
        <rect x="28" y="18" width="26" height="26" rx="4.5" fill="#4A1C11" stroke="#A66246" stroke-width="1.2" />
        <rect x="34" y="24" width="6" height="3.2" rx="1" fill="#F2E6DA" opacity="0.88" transform="rotate(-14 34 24)" />
        <rect x="43" y="31" width="5.5" height="3" rx="1" fill="#EFEAE4" opacity="0.82" transform="rotate(18 43 31)" />
        <rect x="33" y="35" width="5" height="2.8" rx="1" fill="#F2E6DA" opacity="0.78" transform="rotate(8 33 35)" />
        <rect x="16" y="31" width="5" height="2.6" rx="1" fill="#EFEAE4" opacity="0.72" transform="rotate(-22 16 31)" />
        <rect x="20" y="38" width="4.5" height="2.4" rx="1" fill="#F2E6DA" opacity="0.65" transform="rotate(12 20 38)" />
        <circle cx="48" cy="24" r="1" fill="#FFFFFF" opacity="0.6" />
        <circle cx="38" cy="29" r="0.9" fill="#FFFFFF" opacity="0.5" />
      </svg>
    </div>
  `;
}

function getBoxCountInCartForProduct(productId) {
  return state.cartItems
    .filter((item) => item.productId === productId)
    .reduce((sum, item) => sum + item.quantity, 0);
}

function renderProducts() {
  const container = document.getElementById("product-list");
  if (!container) return;

  const totalAvailUnits = getTotalAvailableUnits();

  container.innerHTML = PRODUCTS.map((product) => {
    const inCartQty = getBoxCountInCartForProduct(product.id);
    const hasItems = inCartQty > 0;
    const canFulfill = !state.flavorsLoaded || totalAvailUnits >= product.unitsRequired;

    const btnLabel = !state.flavorsLoaded
      ? "Carregando..."
      : !canFulfill
        ? "Estoque insuficiente"
        : hasItems
          ? `+ Montar outra (${product.unitsRequired} un.)`
          : `Escolher ${product.unitsRequired} sabores`;

    return `
      <article class="product-card ${hasItems ? "has-items" : ""} rounded-3xl p-4 sm:p-5">
        <div class="flex gap-4">
          ${renderProductArtwork(product)}

          <div class="flex-1 min-w-0 flex flex-col justify-between">
            <div>
              <div class="flex items-start justify-between gap-2">
                <span class="inline-block text-[10px] font-semibold uppercase tracking-[0.12em] text-chocolate-sprinkle bg-chocolate/5 px-2 py-0.5 rounded-full">
                  ${escapeHTML(product.badge)}
                </span>
                ${
                  hasItems
                    ? `<span class="text-[11px] font-bold text-chocolate tabular-nums">${inCartQty} na sacola</span>`
                    : ""
                }
              </div>

              <h3 class="mt-1.5 font-serifBrand text-[22px] font-semibold text-chocolate-ink leading-tight">
                ${escapeHTML(product.name)}
              </h3>
              <p class="text-[11px] font-semibold text-chocolate-sprinkle mt-0.5">
                ${escapeHTML(product.weight)}
              </p>
              <p class="text-xs text-chocolate-muted leading-relaxed mt-1.5">
                ${escapeHTML(product.description)}
              </p>
            </div>
          </div>
        </div>

        <div class="mt-4 pt-3.5 border-t border-chocolate-border/80 flex items-center justify-between gap-3">
          <div>
            <span class="block text-[10px] uppercase tracking-wider text-chocolate-muted">Preço</span>
            <span class="text-lg font-bold text-chocolate tabular-nums">
              ${formatBRL(product.price)}
            </span>
          </div>

          <button
            type="button"
            data-open-flavor-modal="${escapeHTML(product.id)}"
            ${!canFulfill || !state.flavorsLoaded ? "disabled" : ""}
            class="qty-btn inline-flex items-center gap-1.5 rounded-2xl bg-chocolate hover:bg-chocolate-hover disabled:bg-chocolate-border disabled:text-chocolate-muted disabled:cursor-not-allowed text-white text-xs sm:text-sm font-semibold px-4 py-2.5 shadow-sm cursor-pointer"
          >
            ${escapeHTML(btnLabel)}
          </button>
        </div>
      </article>
    `;
  }).join("");
}

function updateFloatingBar(animateBadge = false) {
  const bar = document.getElementById("floating-cart-bar");
  const badge = document.getElementById("cart-count-badge");
  const subtotalText = document.getElementById("cart-subtotal-text");

  const { totalBoxes, itemsSubtotal } = getCartTotals();

  badge.textContent = String(totalBoxes);
  subtotalText.textContent = formatBRL(itemsSubtotal);

  if (animateBadge) {
    badge.classList.remove("badge-bump");
    void badge.offsetWidth;
    badge.classList.add("badge-bump");
  }

  const shouldShow = totalBoxes > 0 && state.activeTab === "menu";
  if (shouldShow) {
    bar.classList.remove("translate-y-full", "opacity-0");
    bar.classList.add("translate-y-0", "opacity-100");
  } else {
    bar.classList.remove("translate-y-0", "opacity-100");
    bar.classList.add("translate-y-full", "opacity-0");
  }
}

// ============================================================================
// 7. MODAL DE SELEÇÃO DE SABORES POR UNIDADE (60g)
// ============================================================================
function getFlavorModalSelectedCount() {
  return Object.values(state.flavorModal.selection).reduce((sum, n) => sum + n, 0);
}

async function openFlavorModal(productId) {
  const product = getProductById(productId);
  if (!product) return;

  state.flavorModal.productId = productId;
  state.flavorModal.selection = {};

  document.getElementById("flavor-modal-title").textContent = `${product.name} · ${formatBRL(product.price)}`;

  const modal = document.getElementById("flavor-modal-backdrop");
  modal.classList.remove("hidden");
  modal.classList.add("flex");
  document.body.classList.add("modal-open");

  renderFlavorModalContent();

  // Atualiza o estoque silenciosamente em tempo real ao abrir o modal
  await fetchFlavors();
  if (state.flavorModal.productId === productId) {
    renderFlavorModalContent();
  }
}

function closeFlavorModal() {
  state.flavorModal.productId = null;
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

  // Progresso
  const progressLabel = document.getElementById("flavor-progress-label");
  const progressBar = document.getElementById("flavor-progress-bar");
  const clearBtn = document.getElementById("clear-flavors-btn");
  const confirmBtn = document.getElementById("confirm-flavors-btn");

  const pct = Math.min(100, Math.round((selectedTotal / required) * 100));
  progressBar.style.width = `${pct}%`;

  if (selectedTotal === required) {
    progressLabel.textContent = `Pronto! ${selectedTotal} de ${required} selecionadas`;
    progressBar.classList.remove("bg-chocolate");
    progressBar.classList.add("bg-emerald-600");
    confirmBtn.disabled = false;
    confirmBtn.textContent = `Adicionar à Sacola — ${formatBRL(product.price)}`;
  } else {
    progressLabel.textContent = `${selectedTotal} de ${required} selecionadas`;
    progressBar.classList.remove("bg-emerald-600");
    progressBar.classList.add("bg-chocolate");
    confirmBtn.disabled = true;
    confirmBtn.textContent = `Escolha mais ${remainingSlots} ${remainingSlots === 1 ? "unidade" : "unidades"}`;
  }

  clearBtn.classList.toggle("hidden", selectedTotal === 0);

  // Lista de sabores ativos
  const listEl = document.getElementById("flavor-modal-list");
  const visibleFlavors = state.flavors.filter((f) => f.is_available);

  if (visibleFlavors.length === 0) {
    listEl.innerHTML = `
      <div class="rounded-2xl bg-chocolate-card border border-chocolate-border p-6 text-center text-xs text-chocolate-muted">
        Nenhum sabor disponível no momento. Tente novamente em breve.
      </div>
    `;
    return;
  }

  listEl.innerHTML = visibleFlavors
    .map((flavor) => {
      const picked = state.flavorModal.selection[flavor.id] || 0;
      const availableStock = getAvailableStockForFlavor(flavor.id);
      const isOutOfStock = availableStock <= 0;
      const canAddMore = !isOutOfStock && remainingSlots > 0 && picked < availableStock;

      let stockBadge = "";
      if (isOutOfStock) {
        stockBadge = `<span class="inline-block rounded-full bg-red-50 border border-red-200 px-2 py-0.5 text-[10px] font-semibold text-red-700">Esgotado</span>`;
      } else if (availableStock <= 5) {
        stockBadge = `<span class="inline-block rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[10px] font-semibold text-amber-800">Restam ${availableStock} un.</span>`;
      } else {
        stockBadge = `<span class="text-[10px] font-medium text-chocolate-muted">${availableStock} un. disponíveis</span>`;
      }

      return `
        <div class="flavor-row ${picked > 0 ? "is-picked" : ""} ${isOutOfStock ? "opacity-60" : ""} rounded-2xl p-3.5 flex items-center justify-between gap-3">
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2">
              <p class="text-sm font-bold text-chocolate-ink leading-tight">${escapeHTML(flavor.name)}</p>
              ${stockBadge}
            </div>
            ${
              flavor.description
                ? `<p class="text-[11px] text-chocolate-muted leading-snug mt-1">${escapeHTML(flavor.description)}</p>`
                : ""
            }
          </div>

          <div class="inline-flex items-center gap-1.5 bg-white border border-chocolate-border rounded-xl p-1 shrink-0">
            <button
              type="button"
              data-flavor-action="dec"
              data-flavor-id="${escapeHTML(flavor.id)}"
              ${picked === 0 ? "disabled" : ""}
              aria-label="Remover 1 unidade de ${escapeHTML(flavor.name)}"
              class="qty-btn rounded-lg bg-chocolate-card hover:bg-chocolate-border/70 disabled:opacity-35 text-chocolate font-bold text-lg flex items-center justify-center cursor-pointer"
            >
              −
            </button>
            <span class="min-w-[24px] text-center text-sm font-bold text-chocolate-ink tabular-nums">
              ${picked}
            </span>
            <button
              type="button"
              data-flavor-action="inc"
              data-flavor-id="${escapeHTML(flavor.id)}"
              ${!canAddMore ? "disabled" : ""}
              aria-label="Adicionar 1 unidade de ${escapeHTML(flavor.name)}"
              class="qty-btn rounded-lg bg-chocolate hover:bg-chocolate-hover disabled:bg-chocolate-border disabled:text-chocolate-muted text-white font-bold text-lg flex items-center justify-center cursor-pointer"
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
  const availableStock = getAvailableStockForFlavor(flavorId);

  if (delta > 0) {
    if (selectedTotal >= product.unitsRequired) return;
    if (current >= availableStock) {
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

  const key = buildCartItemKey(product.id, flavorsList);
  const existing = state.cartItems.find((item) => item.key === key);

  if (existing) {
    existing.quantity += 1;
  } else {
    state.cartItems.push({
      key,
      productId: product.id,
      quantity: 1,
      flavors: flavorsList,
    });
  }

  closeFlavorModal();
  renderProducts();
  updateFloatingBar(true);
  showToast(`${product.name} adicionada à sacola!`);
}

// ============================================================================
// 8. GAVETA (DRAWER) DE CHECKOUT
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

  renderProducts();
  updateFloatingBar(true);

  if (state.cartItems.length === 0) {
    closeCheckoutDrawer();
  } else {
    renderDrawerCartItems();
    updateCheckoutSummary();
  }
}

function renderDrawerCartItems() {
  const container = document.getElementById("drawer-cart-items");

  container.innerHTML = state.cartItems
    .map((item) => {
      const product = getProductById(item.productId);
      if (!product) return "";
      const subtotal = Number((product.price * item.quantity).toFixed(2));
      const canPlus = canDuplicateCartItem(item);

      return `
        <div class="rounded-2xl bg-chocolate-card border border-chocolate-border px-3.5 py-3 flex items-center justify-between gap-3">
          <div class="min-w-0 flex-1">
            <p class="text-sm font-bold text-chocolate-ink truncate">${escapeHTML(product.name)}</p>
            <p class="text-[11px] text-chocolate-sprinkle font-medium leading-snug mt-0.5">
              ${escapeHTML(formatFlavorsInline(item.flavors))}
            </p>
            <p class="text-xs font-semibold text-chocolate mt-1 tabular-nums">${formatBRL(subtotal)}</p>
          </div>
          <div class="inline-flex items-center gap-1 bg-white border border-chocolate-border rounded-xl p-0.5 shrink-0">
            <button
              type="button"
              data-cart-action="dec"
              data-cart-key="${escapeHTML(item.key)}"
              aria-label="Remover uma caixa"
              class="w-8 h-8 rounded-lg hover:bg-chocolate-card text-chocolate font-bold text-base flex items-center justify-center cursor-pointer"
            >
              −
            </button>
            <span class="min-w-[22px] text-center text-xs font-bold text-chocolate-ink tabular-nums">
              ${item.quantity}
            </span>
            <button
              type="button"
              data-cart-action="inc"
              data-cart-key="${escapeHTML(item.key)}"
              ${!canPlus ? "disabled" : ""}
              aria-label="Adicionar mais uma caixa igual"
              class="w-8 h-8 rounded-lg bg-chocolate hover:bg-chocolate-hover disabled:bg-chocolate-border disabled:text-chocolate-muted text-white font-bold text-base flex items-center justify-center cursor-pointer"
            >
              +
            </button>
          </div>
        </div>
      `;
    })
    .join("");
}

function renderDeliveryZones() {
  const container = document.getElementById("delivery-zones-container");
  if (!container) return;

  container.innerHTML = CONFIG.DELIVERY_ZONES.map((zone) => {
    const selected = zone.id === state.selectedZoneId;
    const feeLabel = zone.fee > 0 ? `+ ${formatBRL(zone.fee)}` : "Grátis";

    return `
      <label class="zone-option ${selected ? "is-selected" : ""} flex items-center justify-between gap-3 rounded-2xl px-3.5 py-3 cursor-pointer">
        <div class="flex items-center gap-3 min-w-0">
          <input
            type="radio"
            name="delivery_zone"
            value="${escapeHTML(zone.id)}"
            required
            ${selected ? "checked" : ""}
            class="w-4 h-4 accent-[#4A1C11] shrink-0"
          />
          <div class="min-w-0">
            <span class="block text-sm font-semibold text-chocolate-ink leading-tight">
              ${escapeHTML(zone.label)}
            </span>
            ${
              zone.subtitle
                ? `<span class="block text-[11px] text-chocolate-muted mt-0.5">${escapeHTML(zone.subtitle)}</span>`
                : ""
            }
          </div>
        </div>
        <span class="text-xs font-bold ${zone.fee > 0 ? "text-chocolate" : "text-emerald-700"} whitespace-nowrap tabular-nums">
          ${feeLabel}
        </span>
      </label>
    `;
  }).join("");

  updateAddressVisibility();
}

function isPickupZone(zone) {
  return !zone || !zone.requiresAddress || zone.id === "retirada" || zone.label === "Retirada no Local";
}

function updateAddressVisibility() {
  const zone = getSelectedZone();
  const isDelivery = !isPickupZone(zone);
  const needsNeighborhood = isDelivery && Boolean(zone.askNeighborhood);

  document.getElementById("address-fields-section").classList.toggle("hidden", !isDelivery);
  document.getElementById("neighborhood-wrapper").classList.toggle("hidden", !needsNeighborhood);

  // Ativa/remove atributo HTML5 `required` conforme o modo de entrega
  const streetInput = document.getElementById("input-street");
  const numberInput = document.getElementById("input-number");
  const neighborhoodInput = document.getElementById("input-neighborhood");

  if (streetInput) streetInput.required = isDelivery;
  if (numberInput) numberInput.required = isDelivery;
  if (neighborhoodInput) neighborhoodInput.required = needsNeighborhood;
}

function updateCheckoutSummary() {
  const { itemsSubtotal, deliveryFee, grandTotal } = getCartTotals();

  document.getElementById("summary-subtotal").textContent = formatBRL(itemsSubtotal);
  document.getElementById("summary-delivery").textContent =
    deliveryFee > 0 ? formatBRL(deliveryFee) : "Grátis";
  document.getElementById("summary-total").textContent = formatBRL(grandTotal);

  const submitBtnText = document.getElementById("submit-btn-text");
  if (!state.isSubmitting && submitBtnText) {
    submitBtnText.textContent = `Gerar Pix — ${formatBRL(grandTotal)}`;
  }
}

function openCheckoutDrawer() {
  if (state.cartItems.length === 0) return;

  clearCheckoutError();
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
// 9. ENVIO DO PEDIDO PARA EDGE FUNCTION `create-order`
// ============================================================================
function setSubmitLoading(loading) {
  state.isSubmitting = loading;
  const btn = document.getElementById("submit-order-btn");
  const textEl = document.getElementById("submit-btn-text");

  btn.disabled = loading;

  if (loading) {
    textEl.innerHTML = `<span class="inline-flex items-center gap-2"><span class="btn-spinner"></span>Validando estoque e gerando Pix...</span>`;
  } else {
    const { grandTotal } = getCartTotals();
    textEl.textContent = `Gerar Pix — ${formatBRL(grandTotal)}`;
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
  let fullAddressPreview = "Retirada no Local";

  if (!isPickup) {
    if (zone.askNeighborhood && neighborhood.length < 2) {
      showCheckoutError("Informe o bairro e o endereço completo (rua e número) para entrega.");
      showToast("Informe o bairro para entrega.");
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

    const bairroParte = neighborhood || zone.label;
    const parts = [`${street}, ${number}`];
    if (complement) parts.push(complement);
    parts.push(`${bairroParte} - RJ`);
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

  const payload = {
    customer_name: customerName,
    customer_whatsapp: whatsappDigits,
    delivery_zone: zone.id,
    full_address: fullAddressPreview,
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
        // Estoque mudou em tempo real: recarrega sabores imediatamente
        await fetchFlavors();
        renderDrawerCartItems();
      }
      throw new Error(
        data.error || "Não foi possível gerar o Pix agora. Tente novamente em instantes.",
      );
    }

    state.activeOrder = {
      ...data,
      zoneLabel: zone.label,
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
// 10. MODAL PIX, COPIA E COLA & POLLING AUTOMÁTICO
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
  document.getElementById("pix-modal-title").textContent = "Pagamento via Pix";
  document.getElementById("pix-order-short-id").textContent = `Pedido #${order.short_id}`;
  document.getElementById("pix-amount-text").textContent = formatBRL(order.total_amount);
  document.getElementById("pix-qr-image").src = `data:image/png;base64,${order.qr_code_base64}`;
  document.getElementById("pix-code-preview").textContent = order.qr_code;

  const copyBtn = document.getElementById("copy-pix-btn");
  const copyLabel = document.getElementById("copy-pix-label");
  copyBtn.classList.remove("bg-emerald-600", "hover:bg-emerald-700");
  copyBtn.classList.add("bg-chocolate", "hover:bg-chocolate-hover");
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

    if (["paid", "preparing", "out_for_delivery", "delivered"].includes(record.status)) {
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
  document.getElementById("pix-modal-title").textContent = "Pedido Confirmado";
  document.getElementById("paid-order-short-id").textContent = `#${order.short_id}`;
  document.getElementById("paid-order-total").textContent = formatBRL(order.total_amount);
  document.getElementById("paid-order-zone").textContent = order.zoneLabel;

  const storePhone = CONFIG.STORE_WHATSAPP.replace(/\D/g, "");
  const message = encodeURIComponent(
    `Olá, La Dolce Brasil! Acabei de pagar o pedido #${order.short_id} (${order.customerName}) no valor de ${formatBRL(order.total_amount)} e gostaria de acompanhar a entrega.`,
  );
  document.getElementById("paid-whatsapp-btn").href =
    `https://wa.me/${storePhone}?text=${message}`;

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
    btn.classList.remove("bg-chocolate", "hover:bg-chocolate-hover");
    btn.classList.add("bg-emerald-600", "hover:bg-emerald-700");
    label.textContent = "Copiado!";
    showToast("Código Pix copiado! Cole no app do seu banco.");

    setTimeout(() => {
      if (state.activeOrder) {
        btn.classList.remove("bg-emerald-600", "hover:bg-emerald-700");
        btn.classList.add("bg-chocolate", "hover:bg-chocolate-hover");
        label.textContent = "Copiar Código Pix";
      }
    }, 3000);
  } else {
    showToast("Selecione e copie o código Pix acima.");
  }
}

// ============================================================================
// 11. ABA "MEUS PEDIDOS" (CONSULTA POR WHATSAPP VIA RPC LGPD-SAFE)
// ============================================================================
function switchTab(tabName) {
  state.activeTab = tabName;

  const isMenu = tabName === "menu";
  document.getElementById("menu-section").classList.toggle("hidden", !isMenu);
  document.getElementById("my-orders-section").classList.toggle("hidden", isMenu);

  document.getElementById("tab-menu-btn").classList.toggle("is-active", isMenu);
  document.getElementById("tab-orders-btn").classList.toggle("is-active", !isMenu);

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
      <div class="rounded-2xl bg-chocolate-card border border-chocolate-border p-6 text-center text-xs text-chocolate-muted">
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
    ["paid", "preparing", "out_for_delivery"].includes(o.status),
  );

  const dot = document.getElementById("active-order-dot");
  const banner = document.getElementById("active-order-banner");

  if (!activeOrder) {
    dot?.classList.add("hidden");
    banner?.classList.add("hidden");
    return;
  }

  const meta = ORDER_STATUS_META[activeOrder.status] || ORDER_STATUS_META.paid;
  dot?.classList.remove("hidden");
  banner?.classList.remove("hidden");
  document.getElementById("active-banner-title").textContent =
    `Pedido #${activeOrder.short_id} · ${meta.label}`;
  document.getElementById("active-banner-sub").textContent =
    `${activeOrder.delivery_zone} · Toque para acompanhar`;
}

function renderOrderProgressTimeline(status) {
  const meta = ORDER_STATUS_META[status];
  if (!meta || meta.stepIndex < 0) return "";

  return `
    <div class="mt-3 pt-3 border-t border-chocolate-border/70">
      <div class="grid grid-cols-4 gap-1 text-center">
        ${ORDER_STEPS.map((step, idx) => {
          const isDone = idx < meta.stepIndex || (status === "delivered" && idx === 3);
          const isCurrent = idx === meta.stepIndex && status !== "delivered";
          const dotClass = isDone ? "is-done" : isCurrent ? "is-current" : "";
          const textClass = isDone || isCurrent ? "text-chocolate-ink font-semibold" : "text-chocolate-muted";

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
      <div class="rounded-3xl bg-chocolate-card border border-chocolate-border p-7 text-center space-y-1.5">
        <p class="font-serifBrand text-xl text-chocolate-ink">Informe seu WhatsApp acima</p>
        <p class="text-xs text-chocolate-muted">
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
      <div class="rounded-3xl bg-chocolate-card border border-chocolate-border p-7 text-center space-y-2">
        <p class="font-serifBrand text-xl text-chocolate-ink">Nenhum pedido encontrado</p>
        <p class="text-xs text-chocolate-muted">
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
        badgeClass: "bg-chocolate-card text-chocolate-ink border-chocolate-border",
        stepIndex: -1,
      };

      const itemsHtml = (order.items || [])
        .map((item) => {
          const flavorsLine = formatFlavorsInline(item.flavors);
          return `
            <li class="text-xs">
              <span class="font-semibold text-chocolate-ink">${item.quantity}x ${escapeHTML(item.name)}</span>
              ${
                flavorsLine
                  ? `<span class="block text-[11px] text-chocolate-sprinkle pl-3 mt-0.5">${escapeHTML(flavorsLine)}</span>`
                  : ""
              }
            </li>
          `;
        })
        .join("");

      return `
        <article class="rounded-3xl bg-chocolate-card border border-chocolate-border p-4 space-y-3">
          <div class="flex items-start justify-between gap-2">
            <div>
              <p class="text-sm font-bold text-chocolate-ink">Pedido #${escapeHTML(order.short_id)}</p>
              <p class="text-[11px] text-chocolate-muted mt-0.5">${escapeHTML(formatOrderDate(order.created_at))}</p>
            </div>
            <span class="inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-semibold ${meta.badgeClass}">
              ${escapeHTML(meta.label)}
            </span>
          </div>

          <ul class="space-y-1.5 pt-2 border-t border-chocolate-border/70">
            ${itemsHtml}
          </ul>

          <div class="flex items-center justify-between text-xs pt-2 border-t border-chocolate-border/70">
            <span class="text-chocolate-muted truncate pr-2">📍 ${escapeHTML(order.delivery_zone)}</span>
            <span class="font-bold text-chocolate tabular-nums shrink-0">${formatBRL(order.total_amount)}</span>
          </div>

          ${renderOrderProgressTimeline(order.status)}
        </article>
      `;
    })
    .join("");
}

// ============================================================================
// 12. INICIALIZAÇÃO & EVENT LISTENERS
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

  renderProducts();
  updateFloatingBar(false);
  restoreCustomerFormFromStorage();
  fetchFlavors();

  // Se já existir WhatsApp salvo no navegador, verifica silenciosamente se há pedido ativo
  const savedCustomer = getSavedCustomerData();
  if (savedCustomer?.customer_whatsapp) {
    fetchCustomerOrders(savedCustomer.customer_whatsapp, true);
  }

  // Navegação Cardápio / Meus Pedidos
  document.getElementById("tab-menu-btn").addEventListener("click", () => switchTab("menu"));
  document.getElementById("tab-orders-btn").addEventListener("click", () => switchTab("orders"));
  document.getElementById("active-order-banner").addEventListener("click", () => switchTab("orders"));

  // Delegação de cliques (abrir modal de sabores, ajustar sabores, ajustar caixas no drawer)
  document.addEventListener("click", (event) => {
    const openFlavorBtn = event.target.closest("button[data-open-flavor-modal]");
    if (openFlavorBtn) {
      openFlavorModal(openFlavorBtn.dataset.openFlavorModal);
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
  document.getElementById("confirm-flavors-btn").addEventListener("click", confirmFlavorSelection);

  // Gaveta de Checkout
  document.getElementById("open-checkout-btn").addEventListener("click", openCheckoutDrawer);
  document.getElementById("close-checkout-btn").addEventListener("click", closeCheckoutDrawer);
  document.getElementById("checkout-drawer-backdrop").addEventListener("click", closeCheckoutDrawer);

  document.getElementById("delivery-zones-container").addEventListener("change", (event) => {
    const radio = event.target.closest('input[name="delivery_zone"]');
    if (!radio) return;
    state.selectedZoneId = radio.value;
    renderDeliveryZones();
    updateCheckoutSummary();
  });

  // Máscaras de WhatsApp (checkout e Meus Pedidos)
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

  // Recarrega sabores automaticamente ao voltar para a aba da loja (ex: após editar no /admin.html)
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
