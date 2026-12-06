// ============================================================================
// LA DOLCE BRASIL — Edge Function: create-order
// Responsabilidade:
//   1. Validar itens, quantidades, zona de entrega e dados do cliente.
//   2. Recalcular preços e taxa de entrega NO SERVIDOR (trava anti-fraude).
//   3. Persistir o pedido como 'pending' no Supabase.
//   4. Gerar cobrança Pix no Mercado Pago (com expiração e idempotência).
//   5. Retornar ao front-end apenas order_id, qr_code e qr_code_base64.
// ============================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// ----------------------------------------------------------------------------
// 1. CATÁLOGO OFICIAL (Fonte da Verdade no Servidor — Valores em CENTAVOS)
//    Usamos centavos inteiros para evitar qualquer erro de ponto flutuante.
//    Mantenha espelhado com /js/app.js no front-end.
// ----------------------------------------------------------------------------
interface CatalogProduct {
  id: string;
  name: string;
  description: string;
  priceCents: number;
}

const CATALOG: Record<string, CatalogProduct> = {
  "fome-de-palha": {
    id: "fome-de-palha",
    name: "Fome de Palha",
    description: "Unidade 120g / 2 unidades de 60g",
    priceCents: 1470, // R$ 14,70
  },
  "caixa-degustacao": {
    id: "caixa-degustacao",
    name: "Caixa Degustação",
    description: "Seleção especial La Dolce Brasil",
    priceCents: 2790, // R$ 27,90
  },
  "caixa-mimo": {
    id: "caixa-mimo",
    name: "Caixa Mimo",
    description: "Caixa presenteável artesanal",
    priceCents: 4790, // R$ 47,90
  },
};

// ----------------------------------------------------------------------------
// 2. ZONAS E TAXAS DE ENTREGA (Fonte da Verdade no Servidor — em CENTAVOS)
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
  "centro-luz": {
    id: "centro-luz",
    label: "Centro / Luz (Nova Iguaçu)",
    feeCents: 800, // R$ 8,00
    requiresAddress: true,
  },
  "demais-bairros": {
    id: "demais-bairros",
    label: "Demais Bairros (Nova Iguaçu)",
    feeCents: 1200, // R$ 12,00
    requiresAddress: true,
  },
};

// Limites operacionais anti-abuso
const MAX_ITEMS_PER_PRODUCT = 50;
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

/**
 * Normaliza WhatsApp brasileiro para dígitos com DDD (ex: 5521999998888).
 * Retorna null se inválido.
 */
function normalizeBrazilianWhatsapp(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let digits = raw.replace(/\D/g, "");

  // Remove zeros à esquerda (ex: 021...)
  digits = digits.replace(/^0+/, "");

  // Se já vier com DDI 55 (12 ou 13 dígitos), valida; senão adiciona 55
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
): { fullAddress: string } | { error: string } {
  if (!zone.requiresAddress) {
    return { fullAddress: "Retirada no Local" };
  }

  const street = sanitizeText(address?.street, 120);
  const number = sanitizeText(address?.number, 20);
  const complement = sanitizeText(address?.complement, 80);
  const neighborhood = sanitizeText(address?.neighborhood, 60);
  const reference = sanitizeText(address?.reference, 120);

  if (street.length < 3) {
    return { error: "Informe o nome da rua para entrega." };
  }
  if (number.length < 1) {
    return { error: "Informe o número do endereço (ou 'S/N')." };
  }

  // Ex: Rua Exemplo, 123 - Apto 201 - Centro / Luz, Nova Iguaçu - RJ (Ref: Em frente à padaria)
  const bairroParte = neighborhood || zone.label.replace(/\s*\(Nova Iguaçu\)\s*/i, "");
  const parts: string[] = [`${street}, ${number}`];
  if (complement) parts.push(complement);
  parts.push(`${bairroParte}, Nova Iguaçu - RJ`);

  let fullAddress = parts.join(" - ");
  if (reference) {
    fullAddress += ` (Ref: ${reference})`;
  }

  return { fullAddress };
}

// ----------------------------------------------------------------------------
// 4. HANDLER PRINCIPAL
// ----------------------------------------------------------------------------
Deno.serve(async (req: Request) => {
  // Preflight CORS
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Método não permitido. Use POST." }, 405);
  }

  try {
    // Carrega variáveis de ambiente (nunca expostas ao front-end)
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

    // Parse do JSON de entrada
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

    // --- B. Validação da Zona de Entrega (Anti-Fraude) ---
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

    const addressResult = buildSingleLineAddress(zone, addressInput);
    if ("error" in addressResult) {
      return jsonResponse({ error: addressResult.error }, 400);
    }

    // --- C. Validação dos Itens e Recálculo do Total (Anti-Fraude) ---
    const rawItems = payload.items;
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      return jsonResponse(
        { error: "Sua sacola está vazia. Adicione ao menos um produto." },
        400,
      );
    }

    if (rawItems.length > 20) {
      return jsonResponse({ error: "Limite de itens por pedido excedido." }, 400);
    }

    // Agrega quantidades caso o mesmo ID venha duplicado no payload
    const quantityByProductId = new Map<string, number>();

    for (const rawItem of rawItems) {
      if (typeof rawItem !== "object" || rawItem === null) {
        return jsonResponse({ error: "Formato de item inválido." }, 400);
      }

      const itemObj = rawItem as Record<string, unknown>;
      const productId = sanitizeText(itemObj.id, 60);
      const quantity = Number(itemObj.quantity);

      if (!CATALOG[productId]) {
        return jsonResponse(
          { error: `Produto desconhecido ou indisponível: ${productId}` },
          400,
        );
      }

      if (
        !Number.isInteger(quantity) ||
        quantity < 1 ||
        quantity > MAX_ITEMS_PER_PRODUCT
      ) {
        return jsonResponse(
          {
            error: `Quantidade inválida para ${CATALOG[productId].name} (1 a ${MAX_ITEMS_PER_PRODUCT}).`,
          },
          400,
        );
      }

      const nextQty = (quantityByProductId.get(productId) ?? 0) + quantity;
      if (nextQty > MAX_ITEMS_PER_PRODUCT) {
        return jsonResponse(
          {
            error: `Quantidade máxima excedida para ${CATALOG[productId].name}.`,
          },
          400,
        );
      }
      quantityByProductId.set(productId, nextQty);
    }

    // Recalcula subtotais usando EXCLUSIVAMENTE os preços do servidor
    let itemsSubtotalCents = 0;
    const validatedItems = Array.from(quantityByProductId.entries()).map(
      ([productId, quantity]) => {
        const product = CATALOG[productId];
        const subtotalCents = product.priceCents * quantity;
        itemsSubtotalCents += subtotalCents;

        return {
          id: product.id,
          name: product.name,
          quantity,
          unit_price: centsToDecimal(product.priceCents),
          subtotal: centsToDecimal(subtotalCents),
        };
      },
    );

    const deliveryFeeCents = zone.feeCents;
    const totalAmountCents = itemsSubtotalCents + deliveryFeeCents;
    const totalAmount = centsToDecimal(totalAmountCents);
    const deliveryFee = centsToDecimal(deliveryFeeCents);

    // --- D. Cria o pedido no Supabase ANTES de chamar o Mercado Pago ---
    // Evita "pedidos fantasma" caso o cliente pague e haja falha de gravação no banco.
    const supabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { persistSession: false },
    });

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
        { error: "Não foi possível registrar seu pedido. Tente novamente." },
        500,
      );
    }

    // --- E. Cria pagamento Pix na API do Mercado Pago ---
    // Separa nome e sobrenome para o objeto payer exigido pelo MP
    const nameParts = customerName.split(" ");
    const firstName = nameParts[0];
    const lastName = nameParts.slice(1).join(" ") || "Cliente";

    // IMPORTANTE: O e-mail do pagador no Mercado Pago NÃO pode ser igual ao e-mail
    // da conta vendedora. Usamos um endereço técnico único por pedido.
    const payerEmail = `pedido.${shortId.toLowerCase()}@pedidos.ladolcebrasil.com.br`;

    // URL automática do webhook apontando para a função mp-webhook no mesmo projeto Supabase
    const notificationUrl = `${supabaseUrl}/functions/v1/mp-webhook?source_news=webhooks`;

    // Expiração do QR Code Pix (30 minutos)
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
        // Header obrigatório na API v1 do Mercado Pago para evitar cobranças duplicadas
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

      // Marca o pedido pendente como cancelado para não poluir o banco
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

    // Vincula o mp_payment_id ao pedido já salvo no Supabase
    const { error: updateError } = await supabase
      .from("orders")
      .update({ mp_payment_id: mpPaymentId })
      .eq("id", orderId);

    if (updateError) {
      // Mesmo se este update falhar, o mp-webhook consegue localizar via external_reference (orderId)
      console.error(
        "[create-order] Aviso: falha ao gravar mp_payment_id:",
        updateError,
      );
    }

    // --- F. Retorna APENAS os dados necessários para o checkout no front-end ---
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
