// ============================================================================
// LA DOLCE BRASIL — Web App de Pedidos Mobile-First (GitHub Pages)
// Segurança: ZERO chaves privadas neste arquivo. Apenas chaves públicas.
// ============================================================================

// ============================================================================
// 1. CONFIGURAÇÃO CENTRAL (EDITE APENAS ESTE BLOCO PARA SUBIR HOJE)
// ============================================================================
const CONFIG = {
  // URL do seu projeto Supabase
  SUPABASE_URL: "https://qsbqiqzrpjzkgebeiivn.supabase.co",

  // Cole aqui sua chave pública (Publishable / anon key) do Supabase:
  // Painel Supabase -> Project Settings -> API -> Project API keys -> anon / publishable
  SUPABASE_ANON_KEY: "COLE_SUA_SUPABASE_ANON_KEY_AQUI",

  // WhatsApp da loja no formato 55 + DDD + número (somente dígitos, sem + ou espaços)
  STORE_WHATSAPP: "5521999999999",

  // Bairros e taxas fixas de entrega
  // IMPORTANTE: Os IDs e valores abaixo são validados no servidor por segurança.
  // Se adicionar/editar taxas aqui, espelhe em /supabase/functions/create-order/index.ts
  // e rode: npx supabase functions deploy create-order --no-verify-jwt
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
      id: "centro-luz",
      label: "Centro / Luz (Nova Iguaçu)",
      subtitle: "Entrega rápida via Uber Entregas",
      fee: 8.0,
      requiresAddress: true,
      askNeighborhood: false,
    },
    {
      id: "demais-bairros",
      label: "Demais Bairros (Nova Iguaçu)",
      subtitle: "Informe o bairro abaixo · Envio via Uber Entregas",
      fee: 12.0,
      requiresAddress: true,
      askNeighborhood: true,
    },
  ],
};

// ============================================================================
// 2. CATÁLOGO OFICIAL (Espelhado em /supabase/functions/create-order/index.ts)
//    Dica: Quando quiser adicionar fotos reais, basta preencher "image" com
//    o caminho da foto (ex: "./img/fome-de-palha.jpg").
// ============================================================================
const PRODUCTS = [
  {
    id: "fome-de-palha",
    name: "Fome de Palha",
    badge: "Mais pedida",
    weight: "120g · 2 un. de 60g",
    description:
      "Nossa palha italiana artesanal clássica: brigadeiro cremoso de chocolate nobre com biscoito crocante, no ponto perfeito.",
    price: 14.7,
    image: "",
  },
  {
    id: "caixa-degustacao",
    name: "Caixa Degustação",
    badge: "Ideal para dividir",
    weight: "Seleção Artesanal",
    description:
      "Curadoria especial das nossas palhas italianas fresquinhas produzidas no dia. Perfeita para saborear e compartilhar.",
    price: 27.9,
    image: "",
  },
  {
    id: "caixa-mimo",
    name: "Caixa Mimo",
    badge: "Presenteável",
    weight: "Edição Presente",
    description:
      "Caixa sofisticada da La Dolce Brasil com seleção generosa de palhas artesanais para presentear ou se mimar.",
    price: 47.9,
    image: "",
  },
];

// ============================================================================
// 3. ESTADO DA APLICAÇÃO
// ============================================================================
const STORAGE_CUSTOMER_KEY = "ladolce_customer_v1";
const POLL_INTERVAL_MS = 5000;

const state = {
  // Mapa { [productId]: quantity }
  cart: {},
  selectedZoneId: CONFIG.DELIVERY_ZONES[1]?.id || CONFIG.DELIVERY_ZONES[0].id,
  isSubmitting: false,
  activeOrder: null, // { order_id, short_id, total_amount, expires_at, qr_code, qr_code_base64, zoneLabel, customerName }
  pollTimerId: null,
  countdownTimerId: null,
  toastTimerId: null,
};

// ============================================================================
// 4. UTILITÁRIOS DE FORMATAÇÃO E SEGURANÇA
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
  const digits = raw.replace(/\D/g, "").slice(0, 11);
  if (digits.length <= 2) return digits;
  if (digits.length <= 6) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  if (digits.length <= 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
}

function getSelectedZone() {
  return (
    CONFIG.DELIVERY_ZONES.find((z) => z.id === state.selectedZoneId) ||
    CONFIG.DELIVERY_ZONES[0]
  );
}

function getCartEntries() {
  return PRODUCTS.filter((p) => (state.cart[p.id] || 0) > 0).map((product) => ({
    product,
    quantity: state.cart[product.id],
    subtotal: Number((product.price * state.cart[product.id]).toFixed(2)),
  }));
}

function getCartTotals() {
  const entries = getCartEntries();
  const totalItems = entries.reduce((sum, e) => sum + e.quantity, 0);
  const itemsSubtotalCents = entries.reduce(
    (sum, e) => sum + Math.round(e.product.price * 100) * e.quantity,
    0,
  );
  const zone = getSelectedZone();
  const deliveryFeeCents = Math.round(zone.fee * 100);

  return {
    totalItems,
    itemsSubtotal: itemsSubtotalCents / 100,
    deliveryFee: deliveryFeeCents / 100,
    grandTotal: (itemsSubtotalCents + deliveryFeeCents) / 100,
  };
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
  }, 2400);
}

// ============================================================================
// 5. RENDERIZAÇÃO DO CARDÁPIO E DA BARRA FLUTUANTE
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

  // Miniatura sofisticada em SVG com estética de palha italiana artesanal
  return `
    <div class="product-art-thumb w-24 h-24 sm:w-28 sm:h-28 rounded-2xl shrink-0 flex items-center justify-center shadow-inner" aria-hidden="true">
      <svg class="w-16 h-16 relative z-10" viewBox="0 0 64 64" fill="none">
        <!-- Cubos artesanais estilizados de palha italiana -->
        <rect x="10" y="24" width="24" height="22" rx="4" fill="#2F110A" stroke="#8C4A32" stroke-width="1.2" />
        <rect x="28" y="18" width="26" height="26" rx="4.5" fill="#4A1C11" stroke="#A66246" stroke-width="1.2" />
        <!-- Fragmentos de biscoito crocante (marfim) -->
        <rect x="34" y="24" width="6" height="3.2" rx="1" fill="#F2E6DA" opacity="0.88" transform="rotate(-14 34 24)" />
        <rect x="43" y="31" width="5.5" height="3" rx="1" fill="#EFEAE4" opacity="0.82" transform="rotate(18 43 31)" />
        <rect x="33" y="35" width="5" height="2.8" rx="1" fill="#F2E6DA" opacity="0.78" transform="rotate(8 33 35)" />
        <rect x="16" y="31" width="5" height="2.6" rx="1" fill="#EFEAE4" opacity="0.72" transform="rotate(-22 16 31)" />
        <rect x="20" y="38" width="4.5" height="2.4" rx="1" fill="#F2E6DA" opacity="0.65" transform="rotate(12 20 38)" />
        <!-- Pó de açúcar / toque sutil -->
        <circle cx="48" cy="24" r="1" fill="#FFFFFF" opacity="0.6" />
        <circle cx="38" cy="29" r="0.9" fill="#FFFFFF" opacity="0.5" />
        <circle cx="24" cy="28" r="0.9" fill="#FFFFFF" opacity="0.45" />
      </svg>
    </div>
  `;
}

function renderProducts() {
  const container = document.getElementById("product-list");
  if (!container) return;

  container.innerHTML = PRODUCTS.map((product) => {
    const qty = state.cart[product.id] || 0;
    const hasItems = qty > 0;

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
                    ? `<span class="text-[11px] font-bold text-chocolate tabular-nums">${qty} na sacola</span>`
                    : ""
                }
              </div>

              <h3 class="mt-1.5 font-serifBrand text-[22px] font-semibold text-chocolate-ink leading-tight">
                ${escapeHTML(product.name)}
              </h3>
              <p class="text-[11px] font-medium text-chocolate-sprinkle mt-0.5">
                ${escapeHTML(product.weight)}
              </p>
              <p class="text-xs text-chocolate-muted leading-relaxed mt-1.5">
                ${escapeHTML(product.description)}
              </p>
            </div>
          </div>
        </div>

        <!-- Rodapé do card: Preço + Botões grandes de toque fácil -->
        <div class="mt-4 pt-3.5 border-t border-chocolate-border/80 flex items-center justify-between gap-3">
          <div>
            <span class="block text-[10px] uppercase tracking-wider text-chocolate-muted">Preço</span>
            <span class="text-lg font-bold text-chocolate tabular-nums">
              ${formatBRL(product.price)}
            </span>
          </div>

          ${
            hasItems
              ? `
                <div class="inline-flex items-center gap-1.5 bg-white border border-chocolate-border rounded-2xl p-1 shadow-xs">
                  <button
                    type="button"
                    data-action="decrement"
                    data-product-id="${escapeHTML(product.id)}"
                    aria-label="Remover uma unidade de ${escapeHTML(product.name)}"
                    class="qty-btn rounded-xl bg-chocolate-card hover:bg-chocolate-border/70 text-chocolate font-bold text-lg flex items-center justify-center cursor-pointer"
                  >
                    −
                  </button>
                  <span class="min-w-[28px] text-center text-sm font-bold text-chocolate-ink tabular-nums">
                    ${qty}
                  </span>
                  <button
                    type="button"
                    data-action="increment"
                    data-product-id="${escapeHTML(product.id)}"
                    aria-label="Adicionar uma unidade de ${escapeHTML(product.name)}"
                    class="qty-btn rounded-xl bg-chocolate hover:bg-chocolate-hover text-white font-bold text-lg flex items-center justify-center cursor-pointer"
                  >
                    +
                  </button>
                </div>
              `
              : `
                <button
                  type="button"
                  data-action="increment"
                  data-product-id="${escapeHTML(product.id)}"
                  class="qty-btn inline-flex items-center gap-1.5 rounded-2xl bg-chocolate hover:bg-chocolate-hover text-white text-sm font-semibold px-5 py-2.5 shadow-sm cursor-pointer"
                >
                  <span class="text-base leading-none">+</span>
                  Adicionar
                </button>
              `
          }
        </div>
      </article>
    `;
  }).join("");
}

function updateFloatingBar(animateBadge = false) {
  const bar = document.getElementById("floating-cart-bar");
  const badge = document.getElementById("cart-count-badge");
  const subtotalText = document.getElementById("cart-subtotal-text");

  const { totalItems, itemsSubtotal } = getCartTotals();

  badge.textContent = String(totalItems);
  subtotalText.textContent = formatBRL(itemsSubtotal);

  if (animateBadge) {
    badge.classList.remove("badge-bump");
    void badge.offsetWidth; // força reflow para reiniciar animação
    badge.classList.add("badge-bump");
  }

  if (totalItems > 0) {
    bar.classList.remove("translate-y-full", "opacity-0");
    bar.classList.add("translate-y-0", "opacity-100");
  } else {
    bar.classList.remove("translate-y-0", "opacity-100");
    bar.classList.add("translate-y-full", "opacity-0");
  }
}

function updateCartQuantity(productId, delta) {
  const current = state.cart[productId] || 0;
  const next = Math.max(0, Math.min(50, current + delta));

  if (next === 0) {
    delete state.cart[productId];
  } else {
    state.cart[productId] = next;
  }

  renderProducts();
  updateFloatingBar(true);

  // Se o drawer estiver aberto, sincroniza em tempo real
  if (isCheckoutOpen()) {
    if (getCartTotals().totalItems === 0) {
      closeCheckoutDrawer();
    } else {
      renderDrawerCartItems();
      updateCheckoutSummary();
    }
  }
}

// ============================================================================
// 6. GAVETA (DRAWER) DE CHECKOUT
// ============================================================================
function isCheckoutOpen() {
  const drawer = document.getElementById("checkout-drawer");
  return drawer && !drawer.classList.contains("hidden");
}

function renderDrawerCartItems() {
  const container = document.getElementById("drawer-cart-items");
  const entries = getCartEntries();

  container.innerHTML = entries
    .map(
      ({ product, quantity, subtotal }) => `
        <div class="flex items-center justify-between gap-3 rounded-2xl bg-chocolate-card border border-chocolate-border px-3.5 py-2.5">
          <div class="min-w-0">
            <p class="text-sm font-semibold text-chocolate-ink truncate">${escapeHTML(product.name)}</p>
            <p class="text-xs text-chocolate-muted tabular-nums">${formatBRL(subtotal)}</p>
          </div>
          <div class="inline-flex items-center gap-1 bg-white border border-chocolate-border rounded-xl p-0.5 shrink-0">
            <button
              type="button"
              data-action="decrement"
              data-product-id="${escapeHTML(product.id)}"
              aria-label="Diminuir ${escapeHTML(product.name)}"
              class="w-8 h-8 rounded-lg hover:bg-chocolate-card text-chocolate font-bold text-base flex items-center justify-center cursor-pointer"
            >
              −
            </button>
            <span class="min-w-[22px] text-center text-xs font-bold text-chocolate-ink tabular-nums">
              ${quantity}
            </span>
            <button
              type="button"
              data-action="increment"
              data-product-id="${escapeHTML(product.id)}"
              aria-label="Aumentar ${escapeHTML(product.name)}"
              class="w-8 h-8 rounded-lg bg-chocolate text-white font-bold text-base flex items-center justify-center cursor-pointer"
            >
              +
            </button>
          </div>
        </div>
      `,
    )
    .join("");
}

function renderDeliveryZones() {
  const container = document.getElementById("delivery-zones-container");
  if (!container) return;

  container.innerHTML = CONFIG.DELIVERY_ZONES.map((zone) => {
    const selected = zone.id === state.selectedZoneId;
    const feeLabel = zone.fee > 0 ? `+ ${formatBRL(zone.fee)}` : "Grátis";

    return `
      <label
        class="zone-option ${selected ? "is-selected" : ""} flex items-center justify-between gap-3 rounded-2xl px-3.5 py-3 cursor-pointer"
      >
        <div class="flex items-center gap-3 min-w-0">
          <input
            type="radio"
            name="delivery_zone"
            value="${escapeHTML(zone.id)}"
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

function updateAddressVisibility() {
  const zone = getSelectedZone();
  const addressSection = document.getElementById("address-fields-section");
  const neighborhoodWrapper = document.getElementById("neighborhood-wrapper");

  if (zone.requiresAddress) {
    addressSection.classList.remove("hidden");
  } else {
    addressSection.classList.add("hidden");
  }

  if (zone.requiresAddress && zone.askNeighborhood) {
    neighborhoodWrapper.classList.remove("hidden");
  } else {
    neighborhoodWrapper.classList.add("hidden");
  }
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
  if (getCartTotals().totalItems === 0) return;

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
    if (!isPixModalOpen()) {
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

function saveCustomerFormToStorage(data) {
  try {
    localStorage.setItem(STORAGE_CUSTOMER_KEY, JSON.stringify(data));
  } catch {
    // Ignora caso o navegador esteja em modo privado restrito
  }
}

function restoreCustomerFormFromStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_CUSTOMER_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);

    if (saved.customer_name) document.getElementById("input-name").value = saved.customer_name;
    if (saved.customer_whatsapp) {
      document.getElementById("input-whatsapp").value = formatWhatsappMask(saved.customer_whatsapp);
    }
    if (saved.neighborhood) document.getElementById("input-neighborhood").value = saved.neighborhood;
    if (saved.street) document.getElementById("input-street").value = saved.street;
    if (saved.number) document.getElementById("input-number").value = saved.number;
    if (saved.complement) document.getElementById("input-complement").value = saved.complement;
    if (saved.reference) document.getElementById("input-reference").value = saved.reference;
  } catch {
    // Silencioso se JSON estiver corrompido
  }
}

// ============================================================================
// 7. ENVIO DO PEDIDO PARA EDGE FUNCTION `create-order`
// ============================================================================
function setSubmitLoading(loading) {
  state.isSubmitting = loading;
  const btn = document.getElementById("submit-order-btn");
  const textEl = document.getElementById("submit-btn-text");

  btn.disabled = loading;

  if (loading) {
    textEl.innerHTML = `<span class="inline-flex items-center gap-2"><span class="btn-spinner"></span>Gerando seu Pix...</span>`;
  } else {
    const { grandTotal } = getCartTotals();
    textEl.textContent = `Gerar Pix — ${formatBRL(grandTotal)}`;
  }
}

async function handleCheckoutSubmit(event) {
  event.preventDefault();
  if (state.isSubmitting) return;

  clearCheckoutError();

  if (!CONFIG.SUPABASE_ANON_KEY || CONFIG.SUPABASE_ANON_KEY.includes("COLE_SUA_")) {
    showCheckoutError(
      "Chave pública do Supabase não configurada. Cole sua SUPABASE_ANON_KEY em /js/app.js.",
    );
    return;
  }

  const entries = getCartEntries();
  if (entries.length === 0) {
    showCheckoutError("Adicione pelo menos um produto à sacola.");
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

  // Validação instantânea no cliente (além da validação rigorosa no servidor)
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

  if (zone.requiresAddress) {
    if (zone.askNeighborhood && neighborhood.length < 2) {
      showCheckoutError("Informe o nome do seu bairro para calcularmos a entrega.");
      document.getElementById("input-neighborhood").focus();
      return;
    }
    if (street.length < 3) {
      showCheckoutError("Informe o nome da rua ou avenida.");
      document.getElementById("input-street").focus();
      return;
    }
    if (number.length < 1) {
      showCheckoutError("Informe o número do endereço (ou digite S/N).");
      document.getElementById("input-number").focus();
      return;
    }
  }

  // Salva dados não sensíveis para agilizar a próxima compra do cliente
  saveCustomerFormToStorage({
    customer_name: customerName,
    customer_whatsapp: whatsappDigits,
    neighborhood,
    street,
    number,
    complement,
    reference,
  });

  // Envia APENAS IDs e quantidades (o servidor recalcula todos os valores)
  const payload = {
    customer_name: customerName,
    customer_whatsapp: whatsappDigits,
    delivery_zone: zone.id,
    address: {
      street,
      number,
      complement,
      neighborhood,
      reference,
    },
    items: entries.map((e) => ({
      id: e.product.id,
      quantity: e.quantity,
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
      throw new Error(
        data.error || "Não foi possível gerar o Pix agora. Tente novamente em instantes.",
      );
    }

    state.activeOrder = {
      ...data,
      zoneLabel: zone.label,
      customerName,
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
// 8. MODAL PIX, COPIA E COLA & POLLING AUTOMÁTICO A CADA 5 SEGUNDOS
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

  // Reseta botão de copiar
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
  }, POLL_INTERVAL_MS);
}

function stopOrderStatusPolling() {
  if (state.pollTimerId) {
    clearInterval(state.pollTimerId);
    state.pollTimerId = null;
  }
}

/**
 * Consulta o status do pedido via RPC pública `get_order_status` (RLS seguro).
 * Não expõe PII e impede listagem de pedidos de outros clientes.
 */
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

    if (record.status === "paid") {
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
    console.warn("[La Dolce] Erro momentâneo no polling de status:", err);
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

  // Monta link clicável do WhatsApp da loja com mensagem pronta
  const storePhone = CONFIG.STORE_WHATSAPP.replace(/\D/g, "");
  const message = encodeURIComponent(
    `Olá, La Dolce Brasil! Acabei de pagar o pedido #${order.short_id} (${order.customerName}) no valor de ${formatBRL(order.total_amount)} e gostaria de acompanhar a entrega.`,
  );
  document.getElementById("paid-whatsapp-btn").href =
    `https://wa.me/${storePhone}?text=${message}`;

  // Limpa a sacola após confirmação do pagamento
  state.cart = {};
  renderProducts();
  updateFloatingBar(false);

  showPixView("paid");
}

/**
 * Copia o código Pix com fallback seguro para navegadores internos (Instagram / WhatsApp).
 */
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
// 9. INICIALIZAÇÃO & EVENT LISTENERS
// ============================================================================
function init() {
  // Exibe aviso discreto caso a anon key ainda esteja com o placeholder
  if (!CONFIG.SUPABASE_ANON_KEY || CONFIG.SUPABASE_ANON_KEY.includes("COLE_SUA_")) {
    document.getElementById("config-warning")?.classList.remove("hidden");
  }

  // Configura link de WhatsApp do rodapé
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

  // Delegação de cliques para botões + e - (no cardápio e dentro do drawer)
  document.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-action][data-product-id]");
    if (!btn) return;

    const productId = btn.dataset.productId;
    const action = btn.dataset.action;

    if (action === "increment") {
      updateCartQuantity(productId, 1);
    } else if (action === "decrement") {
      updateCartQuantity(productId, -1);
    }
  });

  // Abrir / fechar gaveta de checkout
  document.getElementById("open-checkout-btn").addEventListener("click", openCheckoutDrawer);
  document.getElementById("close-checkout-btn").addEventListener("click", closeCheckoutDrawer);
  document.getElementById("checkout-drawer-backdrop").addEventListener("click", closeCheckoutDrawer);

  // Troca de zona / bairro de entrega
  document.getElementById("delivery-zones-container").addEventListener("change", (event) => {
    const radio = event.target.closest('input[name="delivery_zone"]');
    if (!radio) return;
    state.selectedZoneId = radio.value;
    renderDeliveryZones();
    updateCheckoutSummary();
  });

  // Máscara automática de WhatsApp brasileiro
  document.getElementById("input-whatsapp").addEventListener("input", (event) => {
    event.target.value = formatWhatsappMask(event.target.value);
  });

  // Envio do formulário de checkout -> create-order
  document.getElementById("checkout-form").addEventListener("submit", handleCheckoutSubmit);

  // Ações do modal Pix
  document.getElementById("copy-pix-btn").addEventListener("click", copyPixCode);
  document.getElementById("close-pix-modal-btn").addEventListener("click", closePixModal);
  document.getElementById("manual-check-btn").addEventListener("click", () => {
    if (state.activeOrder?.order_id) {
      checkOrderStatus(state.activeOrder.order_id, true);
    }
  });
  document.getElementById("new-order-btn").addEventListener("click", () => {
    state.activeOrder = null;
    closePixModal();
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
  document.getElementById("retry-pix-btn").addEventListener("click", () => {
    closePixModal();
    openCheckoutDrawer();
  });

  // Fechar com tecla ESC (melhora acessibilidade no desktop)
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (isCheckoutOpen()) closeCheckoutDrawer();
  });
}

document.addEventListener("DOMContentLoaded", init);
