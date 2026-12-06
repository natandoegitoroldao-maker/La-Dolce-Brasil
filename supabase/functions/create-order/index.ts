// ============================================================================
// LA DOLCE BRASIL — Edge Function: create-order (v2: Sabores & Estoque)
// Responsabilidade:
//   1. Validar itens, sabores (unidades exatas de 60g), zona e dados do cliente.
//   2. Validar NO SERVIDOR se os sabores estão ativos e têm stock_units suficientes.
//   3. Recalcular preços e taxa de entrega NO SERVIDOR (trava anti-fraude).
//   4. Persistir o pedido como 'pending' no Supabase.
//   5. Gerar cobrança Pix no Mercado Pago (com expiração e idempotência).
// ============================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// ----------------------------------------------------------------------------
// 1. CATÁLOGO OFICIAL (Fonte da Verdade no Servidor — Valores em CENTAVOS)
// ----------------------------------------------------------------------------
interface CatalogProduct {
  id: string;
  name: string;
  description: string;
  priceCents: number;
  unitsRequired: number; // Quantidade exata de unidades de 60g que o cliente escolhe
}

const CATALOG: Record<string, CatalogProduct> = {
  "fome-de-palha": {
    id: "fome-de-palha",
    name: "Fome de Palha",
    description: "2 unidades de 60g (120g)",
    priceCents: 1470, // R$ 14,70
    unitsRequired: 2,
  },
  "caixa-degustacao": {
    id: "caixa-degustacao",
    name: "Caixa Degustação",
    description: "4 unidades de 60g (240g)",
    priceCents: 2790, // R$ 27,90
    unitsRequired: 4,
  },
  "caixa-mimo": {
    id: "caixa-mimo",
    name: "Caixa Mimo",
    description: "8 unidades de 60g (480g)",
    priceCents: 4790, // R$ 47,90
    unitsRequired: 8,
  },
};

// ----------------------------------------------------------------------------
// 2. ZONAS E TAXAS DE ENTREGA (Espelhado com /js/app.js — em CENTAVOS)
// ----------------------------------------------------------------------------
interface DeliveryZone {
  id: string;
  label: string;
  feeCents: number;
  requiresAddress: boolean;
}

const DELIVERY_ZONES: Record<string, DeliveryZone> = {
  retirada: {
    id: "retirada",
    label: "Retirada no Local",
    feeCents: 0, // R$ 0,00
    requiresAddress: false,
  },
  "centro-recreio": {
    id: "centro-recreio",
    label: "Centro / Recreio",
    feeCents: 800, // R$ 8,00
    requiresAddress: true,
  },
  "centro-luz": {
    id: "centro-luz",
    label: "Centro / Luz (Nova Iguaçu)",
    feeCents: 800, // R$ 8,00 (alias de compatibilidade)
    requiresAddress: true,
  },
  "demais-bairros": {
    id: "demais-bairros",
    label: "Demais Bairros",
    feeCents: 1200, // R$ 12,00
    requiresAddress: true,
  },
};

interface FlavorRow {
  id: string;
  name: string;
  is_available: boolean;
  stock_units: number;
}

const MAX_ITEMS_PER_ORDER = 25;
const MAX_QTY_PER_LINE = 20;
const PIX_EXPIRATION_MINUTES = 30;

// ----------------------------------------------------------------------------
// 3. HELPERS DE CORS, RESPOSTA E VALIDAÇÃO
// ----------------------------------------------------------------------------
const ALLOWED_ORIGIN = Deno.env.get("ALLOWED_ORIGIN") || "*";

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

function centsToDecimal(cents: number): number {
  return Number((cents / 100).toFixed(2));
}

function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function escapeHtml(text: string): string {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function formatBRL(value: number): string {
  return Number(value).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

function formatBrasiliaDateTime(date: Date): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

/**
 * Envia notificação imediata de Novo Pedido para o Telegram do admin assim que
 * o registro é inserido em public.orders. Nunca interrompe o fluxo do cliente.
 */
async function sendNewOrderTelegramNotification(params: {
  shortId: string;
  createdAt: Date;
  customerName: string;
  customerWhatsapp: string;
  isPickup: boolean;
  deliveryZoneLabel: string;
  deliveryFee: number;
  fullAddress: string;
  complement: string;
  reference: string;
  notes: string;
  items: Array<{
    name: string;
    quantity: number;
    subtotal: number;
    flavors: Array<{ name: string; units: number }>;
  }>;
  totalAmount: number;
}): Promise<void> {
  const telegramBotToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
  const telegramChatId = Deno.env.get("TELEGRAM_CHAT_ID");

  if (!telegramBotToken || !telegramChatId) {
    console.warn(
      "[create-order] Notificação Telegram ignorada: TELEGRAM_BOT_TOKEN ou TELEGRAM_CHAT_ID ausente.",
    );
    return;
  }

  try {
    const whatsappDigits = params.customerWhatsapp.replace(/\D/g, "");
    const whatsappUrl = `https://wa.me/${whatsappDigits}`;
    const feeLabel =
      params.deliveryFee > 0 ? formatBRL(params.deliveryFee) : "Grátis";

    const itemsLines = params.items
      .map((item) => {
        const flavorsText = item.flavors
          .map((f) => `${f.units}x ${escapeHtml(f.name)}`)
          .join(", ");
        return `• <b>${item.quantity}x ${escapeHtml(item.name)}</b> (${flavorsText}) — ${formatBRL(item.subtotal)}`;
      })
      .join("\n");

    const modalidadeLine = params.isPickup
      ? `🏪 <b>Modalidade:</b> Retirada no Local (Grátis)`
      : `🛵 <b>Modalidade:</b> Entrega — ${escapeHtml(params.deliveryZoneLabel)} (${feeLabel})`;

    const extraNotesLines: string[] = [];
    if (!params.isPickup && params.complement) {
      extraNotesLines.push(`🏢 <b>Complemento:</b> ${escapeHtml(params.complement)}`);
    }
    if (!params.isPickup && params.reference) {
      extraNotesLines.push(`📌 <b>Referência:</b> ${escapeHtml(params.reference)}`);
    }
    if (params.notes) {
      extraNotesLines.push(`📝 <b>Observações:</b> ${escapeHtml(params.notes)}`);
    }

    const messageLines = [
      `🍫 <b>NOVO PEDIDO — LA DOLCE BRASIL</b>`,
      `🆔 Pedido: <b>#${escapeHtml(params.shortId)}</b> | 🕒 ${escapeHtml(formatBrasiliaDateTime(params.createdAt))}`,
      `📌 Status: <b>⏳ Aguardando pagamento Pix</b>`,
      ``,
      `👤 <b>Cliente:</b> ${escapeHtml(params.customerName)}`,
      `📱 <b>WhatsApp:</b> <a href="${whatsappUrl}">${whatsappUrl}</a>`,
      ``,
      `📦 <b>Caixas e Sabores:</b>`,
      itemsLines,
      ``,
      modalidadeLine,
      ...extraNotesLines,
      params.isPickup
        ? `📍 <b>Local:</b> <code>Retirada no Local</code>`
        : `📍 <b>Endereço completo:</b>\n<code>${escapeHtml(params.fullAddress)}</code>`,
      ``,
      `💰 <b>Valor Total:</b> <b>${formatBRL(params.totalAmount)}</b>`,
    ];

    const telegramEndpoint = `https://api.telegram.org/bot${telegramBotToken}/sendMessage`;
    const response = await fetch(telegramEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: telegramChatId,
        text: messageLines.join("\n"),
        parse_mode: "HTML",
        disable_web_page_preview: true,
      }),
    });

    if (!response.ok) {
      const errorBody = await response.text();
      console.error(
        `[create-order] Erro ao enviar Telegram (HTTP ${response.status}):`,
        errorBody,
      );
      return;
    }

    console.log(
      `[create-order] Notificação de novo pedido #${params.shortId} enviada ao Telegram.`,
    );
  } catch (err) {
    console.error("[create-order] Exceção ao notificar Telegram:", err);
  }
}

/**
 * Normaliza WhatsApp brasileiro para dígitos com DDI 55 (ex: 5521999998888).
 */
function normalizeBrazilianWhatsapp(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let digits = raw.replace(/\D/g, "").replace(/^0+/, "");

  if (digits.length === 10 || digits.length === 11) {
    digits = `55${digits}`;
  }

  if (digits.length < 12 || digits.length > 13 || !digits.startsWith("55")) {
    return null;
  }

  return digits;
}

/**
 * Monta o endereço em uma única linha limpa para copiar/colar no Uber Entregas.
 */
function buildSingleLineAddress(
  zone: DeliveryZone,
  address: {
    street?: unknown;
    number?: unknown;
    complement?: unknown;
    neighborhood?: unknown;
    reference?: unknown;
  },
  rawFullAddress?: unknown,
): { fullAddress: string } | { error: string } {
  const isPickup =
    !zone.requiresAddress ||
    zone.id === "retirada" ||
    zone.label === "Retirada no Local";

  if (isPickup) {
    return { fullAddress: "Retirada no Local" };
  }

  const street = sanitizeText(address?.street, 120);
  const number = sanitizeText(address?.number, 20);
  const complement = sanitizeText(address?.complement, 80);
  const neighborhood = sanitizeText(address?.neighborhood, 60);
  const reference = sanitizeText(address?.reference, 120);

  // Exige obrigatoriamente rua e número válidos (ou full_address completo com >= 5 caracteres)
  const streetAndNumber = [street, number].filter(Boolean).join(", ").trim();
  if (street.length < 3 || number.length < 1 || streetAndNumber.length < 5) {
    const fallbackFull = sanitizeText(rawFullAddress, 280);
    if (
      fallbackFull.length >= 5 &&
      fallbackFull.toLowerCase() !== "retirada no local" &&
      !street &&
      !number
    ) {
      return { fullAddress: fallbackFull };
    }
    return { error: "Informe o endereço completo (rua e número) para entrega." };
  }

  const bairroParte = neighborhood || zone.label;
  const parts: string[] = [`${street}, ${number}`];
  if (complement) parts.push(complement);
  parts.push(`${bairroParte} - RJ`);

  let fullAddress = parts.join(" - ");
  if (reference) {
    fullAddress += ` (Ref: ${reference})`;
  }

  if (fullAddress.trim().length < 5) {
    return { error: "Informe o endereço completo (rua e número) para entrega." };
  }

  return { fullAddress };
}

// ----------------------------------------------------------------------------
// 4. HANDLER PRINCIPAL
// ----------------------------------------------------------------------------
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Método não permitido. Use POST." }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseServiceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const mpAccessToken = Deno.env.get("MP_ACCESS_TOKEN");

    if (!supabaseUrl || !supabaseServiceRoleKey || !mpAccessToken) {
      console.error("[create-order] Variáveis de ambiente obrigatórias ausentes.");
      return jsonResponse(
        { error: "Serviço temporariamente indisponível. Tente novamente." },
        500,
      );
    }

    let payload: Record<string, unknown>;
    try {
      payload = await req.json();
    } catch {
      return jsonResponse({ error: "Corpo da requisição inválido (JSON)." }, 400);
    }

    // --- A. Validação dos dados do cliente ---
    const customerName = sanitizeText(payload.customer_name, 100);
    if (customerName.length < 2) {
      return jsonResponse({ error: "Informe seu nome completo." }, 400);
    }

    const customerWhatsapp = normalizeBrazilianWhatsapp(payload.customer_whatsapp);
    if (!customerWhatsapp) {
      return jsonResponse(
        { error: "Informe um WhatsApp válido com DDD (ex: 21 99999-9999)." },
        400,
      );
    }

    // --- B. Validação da Zona de Entrega ---
    const zoneKey = sanitizeText(payload.delivery_zone, 50);
    const zone = DELIVERY_ZONES[zoneKey];
    if (!zone) {
      return jsonResponse({ error: "Zona de entrega inválida." }, 400);
    }

    const addressInput =
      typeof payload.address === "object" && payload.address !== null
        ? (payload.address as Record<string, unknown>)
        : {
            street: payload.street,
            number: payload.number,
            complement: payload.complement,
            neighborhood: payload.neighborhood,
            reference: payload.reference,
          };

    const addressResult = buildSingleLineAddress(
      zone,
      addressInput,
      payload.full_address,
    );
    if ("error" in addressResult) {
      return jsonResponse({ error: addressResult.error }, 400);
    }

    const isPickup =
      !zone.requiresAddress ||
      zone.id === "retirada" ||
      zone.label === "Retirada no Local";
    if (!isPickup && (!addressResult.fullAddress || addressResult.fullAddress.trim().length < 5)) {
      return jsonResponse(
        { error: "Informe o endereço completo (rua e número) para entrega." },
        400,
      );
    }

    // --- C. Carrega sabores e estoque atual direto do PostgreSQL (cliente admin) ---
    const supabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });

    const { data: flavorsRows, error: flavorsError } = await supabase
      .from("flavors")
      .select("id, name, is_available, stock_units");

    if (flavorsError || !flavorsRows) {
      const errorMessage = flavorsError?.message || "Resposta vazia da tabela flavors.";
      console.error("[create-order] Erro ao carregar sabores:", {
        message: flavorsError?.message,
        code: flavorsError?.code,
        details: flavorsError?.details,
        hint: flavorsError?.hint,
      });
      return jsonResponse(
        {
          error: `Não foi possível verificar o estoque de sabores: ${errorMessage}`,
          code: flavorsError?.code ?? null,
          details: flavorsError?.details ?? null,
        },
        500,
      );
    }

    const flavorMap = new Map<string, FlavorRow>();
    for (const row of flavorsRows as FlavorRow[]) {
      flavorMap.set(row.id, {
        ...row,
        is_available: Boolean(row.is_available),
        stock_units: Number(row.stock_units ?? 0),
      });
    }

    // --- D. Validação dos Itens, Sabores por Caixa e Estoque Total ---
    const rawItems = payload.items;
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      return jsonResponse(
        { error: "Sua sacola está vazia. Adicione ao menos um produto." },
        400,
      );
    }

    if (rawItems.length > MAX_ITEMS_PER_ORDER) {
      return jsonResponse({ error: "Limite de itens por pedido excedido." }, 400);
    }

    const totalDemandByFlavor = new Map<string, number>();
    let itemsSubtotalCents = 0;

    const validatedItems: Array<{
      id: string;
      name: string;
      quantity: number;
      units_per_item: number;
      unit_price: number;
      subtotal: number;
      flavors: Array<{ id: string; name: string; units: number }>;
    }> = [];

    for (const rawItem of rawItems) {
      if (typeof rawItem !== "object" || rawItem === null) {
        return jsonResponse({ error: "Formato de item inválido." }, 400);
      }

      const itemObj = rawItem as Record<string, unknown>;
      const productId = sanitizeText(itemObj.id, 60);
      const quantity = Number(itemObj.quantity ?? 1);
      const product = CATALOG[productId];

      if (!product) {
        return jsonResponse(
          { error: `Produto desconhecido ou indisponível: ${productId}` },
          400,
        );
      }

      if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QTY_PER_LINE) {
        return jsonResponse(
          { error: `Quantidade inválida para ${product.name}.` },
          400,
        );
      }

      // Valida seleção obrigatória de sabores (unidades de 60g)
      const rawFlavors = itemObj.flavors;
      if (!Array.isArray(rawFlavors) || rawFlavors.length === 0) {
        return jsonResponse(
          {
            error: `Selecione os ${product.unitsRequired} sabores de ${product.name} antes de finalizar.`,
          },
          400,
        );
      }

      // Agrega unidades por sabor dentro desta caixa
      const boxFlavorsMap = new Map<string, number>();
      let boxTotalUnits = 0;

      for (const rf of rawFlavors) {
        if (typeof rf !== "object" || rf === null) {
          return jsonResponse({ error: "Formato de sabor inválido." }, 400);
        }

        const fObj = rf as Record<string, unknown>;
        const flavorId = sanitizeText(fObj.id, 60);
        const units = Number(fObj.units);

        const flavorRecord = flavorMap.get(flavorId);
        if (!flavorRecord) {
          return jsonResponse(
            { error: `Sabor não encontrado no cardápio: ${flavorId}` },
            400,
          );
        }

        if (!flavorRecord.is_available) {
          return jsonResponse(
            {
              error: `O sabor "${flavorRecord.name}" está temporariamente pausado. Escolha outro sabor.`,
            },
            409,
          );
        }

        if (!Number.isInteger(units) || units < 1 || units > product.unitsRequired) {
          return jsonResponse(
            { error: `Quantidade inválida para o sabor ${flavorRecord.name}.` },
            400,
          );
        }

        boxFlavorsMap.set(flavorId, (boxFlavorsMap.get(flavorId) ?? 0) + units);
        boxTotalUnits += units;
      }

      // Garante que a soma de unidades de 60g bate EXATAMENTE com o tamanho do combo
      if (boxTotalUnits !== product.unitsRequired) {
        return jsonResponse(
          {
            error: `${product.name} exige exatamente ${product.unitsRequired} unidades de 60g (recebido: ${boxTotalUnits}).`,
          },
          400,
        );
      }

      // Acumula demanda total de estoque por sabor considerando a quantidade de caixas
      const validatedFlavors = Array.from(boxFlavorsMap.entries()).map(
        ([flavorId, units]) => {
          const flavorRecord = flavorMap.get(flavorId)!;
          const totalUnitsForLine = units * quantity;
          totalDemandByFlavor.set(
            flavorId,
            (totalDemandByFlavor.get(flavorId) ?? 0) + totalUnitsForLine,
          );
          return {
            id: flavorRecord.id,
            name: flavorRecord.name,
            units,
          };
        },
      );

      const subtotalCents = product.priceCents * quantity;
      itemsSubtotalCents += subtotalCents;

      validatedItems.push({
        id: product.id,
        name: product.name,
        quantity,
        units_per_item: product.unitsRequired,
        unit_price: centsToDecimal(product.priceCents),
        subtotal: centsToDecimal(subtotalCents),
        flavors: validatedFlavors,
      });
    }

    // Validação final de estoque (impede gerar Pix para sabor esgotado)
    for (const [flavorId, demandedUnits] of totalDemandByFlavor.entries()) {
      const flavorRecord = flavorMap.get(flavorId)!;
      if (demandedUnits > flavorRecord.stock_units) {
        const disponivelMsg =
          flavorRecord.stock_units === 0
            ? `O sabor "${flavorRecord.name}" esgotou agora há pouco.`
            : `Estoque insuficiente para "${flavorRecord.name}" (disponível: ${flavorRecord.stock_units} un., solicitado: ${demandedUnits} un.).`;
        return jsonResponse(
          { error: `${disponivelMsg} Ajuste os sabores da sua sacola.` },
          409,
        );
      }
    }

    const deliveryFeeCents = zone.feeCents;
    const totalAmountCents = itemsSubtotalCents + deliveryFeeCents;
    const totalAmount = centsToDecimal(totalAmountCents);
    const deliveryFee = centsToDecimal(deliveryFeeCents);

    // --- E. Persiste o pedido no Supabase ANTES de chamar o Mercado Pago ---
    const orderId = crypto.randomUUID();
    const shortId = orderId.split("-")[0].toUpperCase();

    const { error: insertError } = await supabase.from("orders").insert({
      id: orderId,
      customer_name: customerName,
      customer_whatsapp: customerWhatsapp,
      delivery_zone: zone.label,
      delivery_fee: deliveryFee,
      full_address: addressResult.fullAddress,
      items: validatedItems,
      total_amount: totalAmount,
      status: "pending",
    });

    if (insertError) {
      console.error("[create-order] Erro ao inserir pedido no Supabase:", insertError);
      return jsonResponse(
        {
          error: `Não foi possível registrar seu pedido: ${insertError.message}`,
          code: insertError.code ?? null,
        },
        500,
      );
    }

    // --- E.1 Notificação imediata no Telegram do admin (sem quebrar o checkout) ---
    await sendNewOrderTelegramNotification({
      shortId,
      createdAt: new Date(),
      customerName,
      customerWhatsapp,
      isPickup,
      deliveryZoneLabel: zone.label,
      deliveryFee,
      fullAddress: addressResult.fullAddress,
      complement: sanitizeText(addressInput?.complement, 80),
      reference: sanitizeText(addressInput?.reference, 120),
      notes: sanitizeText(payload.notes ?? payload.observations, 200),
      items: validatedItems,
      totalAmount,
    });

    // --- F. Gera pagamento Pix no Mercado Pago ---
    const nameParts = customerName.split(" ");
    const firstName = nameParts[0];
    const lastName = nameParts.slice(1).join(" ") || "Cliente";
    const payerEmail = `pedido.${shortId.toLowerCase()}@pedidos.ladolcebrasil.com.br`;
    const notificationUrl = `${supabaseUrl}/functions/v1/mp-webhook?source_news=webhooks`;
    const expiresAt = new Date(
      Date.now() + PIX_EXPIRATION_MINUTES * 60 * 1000,
    ).toISOString();

    const mpBody = {
      transaction_amount: totalAmount,
      description: `La Dolce Brasil — Pedido #${shortId}`,
      payment_method_id: "pix",
      external_reference: orderId,
      notification_url: notificationUrl,
      date_of_expiration: expiresAt,
      payer: {
        email: payerEmail,
        first_name: firstName,
        last_name: lastName,
      },
      metadata: {
        order_id: orderId,
        short_id: shortId,
        delivery_zone: zone.id,
      },
    };

    const mpResponse = await fetch("https://api.mercadopago.com/v1/payments", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${mpAccessToken}`,
        "Content-Type": "application/json",
        "X-Idempotency-Key": orderId,
      },
      body: JSON.stringify(mpBody),
    });

    const mpData = await mpResponse.json();

    if (!mpResponse.ok || !mpData?.id) {
      console.error(
        "[create-order] Erro Mercado Pago:",
        mpResponse.status,
        JSON.stringify(mpData),
      );
      await supabase
        .from("orders")
        .update({ status: "cancelled" })
        .eq("id", orderId);

      return jsonResponse(
        {
          error:
            "Não foi possível gerar o Pix no momento. Tente novamente em instantes.",
        },
        502,
      );
    }

    const mpPaymentId = String(mpData.id);
    const txData = mpData.point_of_interaction?.transaction_data;
    const qrCode = txData?.qr_code;
    const qrCodeBase64 = txData?.qr_code_base64;

    if (!qrCode || !qrCodeBase64) {
      console.error("[create-order] Resposta do MP sem qr_code:", JSON.stringify(mpData));
      await supabase
        .from("orders")
        .update({ status: "cancelled", mp_payment_id: mpPaymentId })
        .eq("id", orderId);

      return jsonResponse(
        { error: "O Pix foi criado sem QR Code. Tente novamente." },
        502,
      );
    }

    const { error: updateError } = await supabase
      .from("orders")
      .update({ mp_payment_id: mpPaymentId })
      .eq("id", orderId);

    if (updateError) {
      console.error("[create-order] Aviso: falha ao gravar mp_payment_id:", updateError);
    }

    return jsonResponse(
      {
        order_id: orderId,
        short_id: shortId,
        total_amount: totalAmount,
        expires_at: expiresAt,
        qr_code: qrCode,
        qr_code_base64: qrCodeBase64,
      },
      201,
    );
  } catch (err) {
    console.error("[create-order] Erro inesperado:", err);
    return jsonResponse(
      { error: "Erro interno ao processar seu pedido." },
      500,
    );
  }
});
