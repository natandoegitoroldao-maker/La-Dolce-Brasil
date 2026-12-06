// ============================================================================
// LA DOLCE BRASIL — Edge Function: mp-webhook (v2: Baixa de Estoque + Sabores)
// Responsabilidade:
//   1. Receber notificações do Mercado Pago (Webhooks v1 ou IPN).
//   2. Consultar diretamente GET /v1/payments/{id} usando MP_ACCESS_TOKEN
//      para confirmar que o status real é "approved".
//   3. Atualizar o pedido no Supabase de 'pending' -> 'paid' de forma ATÔMICA.
//   4. Dar baixa atômica em stock_units (RPC deduct_order_stock).
//   5. Disparar notificação HTML no Telegram com os sabores de cada caixa e
//      o bloco <code> com o endereço em 1 linha para o Uber Entregas.
// ============================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

interface OrderItemFlavor {
  id: string;
  name: string;
  units: number;
}

interface OrderItem {
  id: string;
  name: string;
  quantity: number;
  unit_price: number;
  subtotal: number;
  flavors?: OrderItemFlavor[];
}

interface OrderRecord {
  id: string;
  customer_name: string;
  customer_whatsapp: string;
  delivery_zone: string;
  delivery_fee: number;
  full_address: string;
  items: OrderItem[];
  total_amount: number;
  mp_payment_id: string | null;
  status: string;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIGITS_ONLY_REGEX = /^\d+$/;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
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

async function extractPaymentId(req: Request): Promise<string | null> {
  const url = new URL(req.url);
  const queryType = url.searchParams.get("type") || url.searchParams.get("topic");
  const queryDataId =
    url.searchParams.get("data.id") || url.searchParams.get("id");

  let body: Record<string, unknown> | null = null;
  try {
    const rawText = await req.text();
    if (rawText) {
      body = JSON.parse(rawText);
    }
  } catch {
    body = null;
  }

  const bodyType =
    typeof body?.type === "string"
      ? body.type
      : typeof body?.topic === "string"
        ? body.topic
        : typeof body?.action === "string" && body.action.startsWith("payment")
          ? "payment"
          : null;

  const effectiveType = bodyType || queryType;
  if (effectiveType && effectiveType !== "payment") {
    return null;
  }

  const bodyData =
    typeof body?.data === "object" && body.data !== null
      ? (body.data as Record<string, unknown>)
      : null;

  const candidateId =
    (bodyData?.id !== undefined ? String(bodyData.id) : null) ||
    (body?.id !== undefined && bodyType === "payment" ? String(body.id) : null) ||
    queryDataId;

  if (!candidateId || !DIGITS_ONLY_REGEX.test(candidateId)) {
    return null;
  }

  return candidateId;
}

/**
 * Formata cada item detalhando os sabores escolhidos dentro da caixa.
 * Ex: • 1x Caixa Degustação (2x Tradicional, 2x Leite Ninho) — R$ 27,90
 */
function formatOrderItemsForTelegram(items: OrderItem[]): string {
  return (items || [])
    .map((item) => {
      const hasFlavors = Array.isArray(item.flavors) && item.flavors.length > 0;
      const flavorsSummary = hasFlavors
        ? ` (${item.flavors!
            .map((f) => `${f.units}x ${escapeHtml(f.name)}`)
            .join(", ")})`
        : "";

      return `• <b>${item.quantity}x ${escapeHtml(item.name)}</b>${flavorsSummary} — ${formatBRL(item.subtotal)}`;
    })
    .join("\n");
}

async function sendTelegramNotification(
  botToken: string,
  chatId: string,
  order: OrderRecord,
): Promise<void> {
  const shortId = order.id.split("-")[0].toUpperCase();
  const totalFormatted = formatBRL(order.total_amount);
  const feeFormatted =
    Number(order.delivery_fee) > 0 ? formatBRL(order.delivery_fee) : "Grátis";

  const itemsLines = formatOrderItemsForTelegram(order.items);
  const whatsappDigits = order.customer_whatsapp.replace(/\D/g, "");
  const whatsappUrl = `https://wa.me/${whatsappDigits}`;
  const isPickup = order.full_address === "Retirada no Local";

  const messageLines = [
    `🍫 <b>NOVO PEDIDO PAGO — LA DOLCE</b>`,
    `🆔 Pedido: <b>#${shortId}</b> | 💰 Total: <b>${totalFormatted}</b>`,
    ``,
    `📦 <b>Itens e Sabores:</b>`,
    itemsLines,
    ``,
    `🚚 <b>Entrega:</b> ${escapeHtml(order.delivery_zone)} (${feeFormatted})`,
    `👤 <b>Cliente:</b> ${escapeHtml(order.customer_name)}`,
    `📱 <b>WhatsApp:</b> <a href="${whatsappUrl}">${whatsappUrl}</a>`,
    ``,
    isPickup
      ? `🏪 <b>Retirada:</b> <code>${escapeHtml(order.full_address)}</code>`
      : `📍 <b>Endereço (toque para copiar p/ Uber Entregas):</b>\n<code>${escapeHtml(order.full_address)}</code>`,
  ];

  const telegramEndpoint = `https://api.telegram.org/bot${botToken}/sendMessage`;
  const payload = {
    chat_id: chatId,
    text: messageLines.join("\n"),
    parse_mode: "HTML",
    disable_web_page_preview: true,
  };

  for (let attempt = 1; attempt <= 2; attempt++) {
    const resp = await fetch(telegramEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (resp.ok) {
      console.log(`[mp-webhook] Telegram enviado com sucesso para pedido #${shortId}.`);
      return;
    }

    const errText = await resp.text();
    console.error(
      `[mp-webhook] Falha ao enviar Telegram (tentativa ${attempt}):`,
      resp.status,
      errText,
    );

    if (attempt < 2) {
      await new Promise((r) => setTimeout(r, 800));
    }
  }
}

// ----------------------------------------------------------------------------
// HANDLER PRINCIPAL
// ----------------------------------------------------------------------------
Deno.serve(async (req: Request) => {
  if (req.method === "GET") {
    return jsonResponse({ status: "webhook online" }, 200);
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Método não permitido." }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseServiceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const mpAccessToken = Deno.env.get("MP_ACCESS_TOKEN");
    const telegramBotToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
    const telegramChatId = Deno.env.get("TELEGRAM_CHAT_ID");

    if (
      !supabaseUrl ||
      !supabaseServiceRoleKey ||
      !mpAccessToken ||
      !telegramBotToken ||
      !telegramChatId
    ) {
      console.error("[mp-webhook] Secrets obrigatórios não configurados.");
      return jsonResponse({ error: "Configuração incompleta." }, 500);
    }

    const paymentId = await extractPaymentId(req);
    if (!paymentId) {
      return jsonResponse({ received: true, ignored: true }, 200);
    }

    // Consulta a API oficial do Mercado Pago para confirmar status real
    const mpResp = await fetch(
      `https://api.mercadopago.com/v1/payments/${paymentId}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${mpAccessToken}`,
        },
      },
    );

    if (!mpResp.ok) {
      const mpErr = await mpResp.text();
      console.error(
        `[mp-webhook] Erro ao consultar pagamento ${paymentId} no MP:`,
        mpResp.status,
        mpErr,
      );
      return jsonResponse(
        { error: "Falha ao consultar pagamento no Mercado Pago." },
        mpResp.status >= 500 ? 500 : 200,
      );
    }

    const payment = await mpResp.json();
    const mpStatus: string = payment.status;
    const externalRef: string | null =
      typeof payment.external_reference === "string" &&
      UUID_REGEX.test(payment.external_reference)
        ? payment.external_reference
        : null;

    const supabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { persistSession: false },
    });

    if (mpStatus === "cancelled" || mpStatus === "rejected") {
      const cancelQuery = supabase
        .from("orders")
        .update({ status: "cancelled", updated_at: new Date().toISOString() })
        .eq("status", "pending");

      if (externalRef) {
        await cancelQuery.eq("id", externalRef);
      } else {
        await cancelQuery.eq("mp_payment_id", paymentId);
      }

      return jsonResponse({ received: true, status: mpStatus }, 200);
    }

    if (mpStatus !== "approved") {
      return jsonResponse({ received: true, status: mpStatus }, 200);
    }

    // Atualização atômica e idempotente ('pending' -> 'paid')
    const nowIso = new Date().toISOString();
    let updateQuery = supabase
      .from("orders")
      .update({
        status: "paid",
        paid_at: nowIso,
        updated_at: nowIso,
        mp_payment_id: paymentId,
      })
      .eq("status", "pending");

    if (externalRef) {
      updateQuery = updateQuery.eq("id", externalRef);
    } else {
      updateQuery = updateQuery.eq("mp_payment_id", paymentId);
    }

    const { data: updatedRows, error: updateError } = await updateQuery.select();

    if (updateError) {
      console.error("[mp-webhook] Erro ao atualizar pedido no Supabase:", updateError);
      return jsonResponse({ error: "Erro ao atualizar pedido." }, 500);
    }

    if (!updatedRows || updatedRows.length === 0) {
      console.log(
        `[mp-webhook] Pagamento ${paymentId} ignorado (já processado ou não encontrado como pending).`,
      );
      return jsonResponse({ received: true, already_processed: true }, 200);
    }

    const paidOrder = updatedRows[0] as OrderRecord;

    // Baixa atômica de estoque na tabela public.flavors via RPC
    const { data: stockResult, error: stockError } = await supabase.rpc(
      "deduct_order_stock",
      { p_order_id: paidOrder.id },
    );

    if (stockError) {
      console.error(
        `[mp-webhook] Erro ao baixar estoque do pedido ${paidOrder.id}:`,
        stockError,
      );
    } else {
      console.log(
        `[mp-webhook] Estoque atualizado para pedido ${paidOrder.id}:`,
        JSON.stringify(stockResult),
      );
    }

    // Dispara notificação no Telegram com sabores + bloco <code> do endereço
    await sendTelegramNotification(telegramBotToken, telegramChatId, paidOrder);

    return jsonResponse(
      { received: true, order_id: paidOrder.id, status: "paid" },
      200,
    );
  } catch (err) {
    console.error("[mp-webhook] Erro inesperado:", err);
    return jsonResponse({ error: "Erro interno no webhook." }, 500);
  }
});
