// ============================================================================
// LA DOLCE BRASIL — Edge Function: mp-webhook
// Responsabilidade:
//   1. Receber notificações do Mercado Pago (Webhooks v1 ou IPN).
//   2. Consultar diretamente GET /v1/payments/{id} usando MP_ACCESS_TOKEN
//      para confirmar na fonte que o status real é "approved".
//   3. Atualizar o pedido no Supabase de 'pending' -> 'paid' de forma ATÔMICA
//      (bloqueia envio duplicado se o webhook bater duas vezes simultaneamente).
//   4. Disparar notificação HTML no Telegram pronta para o Uber Entregas.
// ============================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

interface OrderItem {
  id: string;
  name: string;
  quantity: number;
  unit_price: number;
  subtotal: number;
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

/**
 * Escapa caracteres especiais HTML para evitar quebra de formatação na API do Telegram.
 */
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

/**
 * Extrai o ID do pagamento tanto do formato Webhooks v1 (JSON) quanto IPN (Query String).
 */
async function extractPaymentId(req: Request): Promise<string | null> {
  const url = new URL(req.url);
  const queryType = url.searchParams.get("type") || url.searchParams.get("topic");
  const queryDataId =
    url.searchParams.get("data.id") || url.searchParams.get("id");

  // Tenta ler o corpo JSON (quando enviado pelo Mercado Pago)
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

  // Ignora eventos que não sejam de pagamento (ex: merchant_order)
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
 * Monta e envia a mensagem operacional no Telegram para despacho rápido no Uber Entregas.
 */
async function sendTelegramNotification(
  botToken: string,
  chatId: string,
  order: OrderRecord,
): Promise<void> {
  const shortId = order.id.split("-")[0].toUpperCase();
  const totalFormatted = formatBRL(order.total_amount);
  const feeFormatted =
    Number(order.delivery_fee) > 0 ? formatBRL(order.delivery_fee) : "Grátis";

  const itemsLines = (order.items || [])
    .map(
      (item) =>
        `• <b>${item.quantity}x</b> ${escapeHtml(item.name)} — ${formatBRL(item.subtotal)}`,
    )
    .join("\n");

  const whatsappDigits = order.customer_whatsapp.replace(/\D/g, "");
  const whatsappUrl = `https://wa.me/${whatsappDigits}`;
  const isPickup = order.full_address === "Retirada no Local";

  // Mensagem estruturada com bloco <code> isolado para copiar o endereço em 1 toque
  const messageLines = [
    `🍫 <b>NOVO PEDIDO PAGO — LA DOLCE</b>`,
    `🆔 Pedido: <b>#${shortId}</b> | 💰 Total: <b>${totalFormatted}</b>`,
    ``,
    `📦 <b>Itens:</b>`,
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

  // Tenta até 2 vezes para absorver oscilações momentâneas de rede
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
  // Mercado Pago pode validar a URL ou enviar POST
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

    // 1. Extrai o payment_id da notificação
    const paymentId = await extractPaymentId(req);
    if (!paymentId) {
      // Retorna 200 para que o Mercado Pago não fique reenviando eventos ignoráveis
      return jsonResponse({ received: true, ignored: true }, 200);
    }

    // 2. SEGURANÇA: Nunca confia no payload do webhook — consulta a API oficial do Mercado Pago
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
      // Retorna 500 apenas se erro de servidor/rede do MP para permitir retentativa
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

    // Se o pagamento foi cancelado ou expirado, reflete no banco (apenas se ainda estiver 'pending')
    if (mpStatus === "cancelled" || mpStatus === "rejected") {
      const cancelQuery = supabase
        .from("orders")
        .update({ status: "cancelled" })
        .eq("status", "pending");

      if (externalRef) {
        await cancelQuery.eq("id", externalRef);
      } else {
        await cancelQuery.eq("mp_payment_id", paymentId);
      }

      return jsonResponse({ received: true, status: mpStatus }, 200);
    }

    // Só avança para 'paid' + Telegram se o status real no Mercado Pago for exatamente "approved"
    if (mpStatus !== "approved") {
      return jsonResponse({ received: true, status: mpStatus }, 200);
    }

    // 3. ATUALIZAÇÃO ATÔMICA E IDEMPOTENTE ('pending' -> 'paid')
    // O filtro .eq("status", "pending") garante no nível de lock de linha do PostgreSQL
    // que, mesmo se 2 webhooks chegarem no mesmo milissegundo, APENAS UM atualizará a linha
    // e APENAS UM disparará a mensagem no Telegram.
    let updateQuery = supabase
      .from("orders")
      .update({
        status: "paid",
        paid_at: new Date().toISOString(),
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
      // Pedido já estava 'paid' (webhook duplicado) ou não pertence a este sistema
      console.log(
        `[mp-webhook] Pagamento ${paymentId} ignorado (já processado ou não encontrado como pending).`,
      );
      return jsonResponse({ received: true, already_processed: true }, 200);
    }

    const paidOrder = updatedRows[0] as OrderRecord;

    // Verificação adicional de integridade do valor pago
    const paidAmount = Number(payment.transaction_amount ?? 0);
    const expectedAmount = Number(paidOrder.total_amount ?? 0);
    if (Math.abs(paidAmount - expectedAmount) > 0.01) {
      console.warn(
        `[mp-webhook] Divergência de valor no pedido ${paidOrder.id}: pago=${paidAmount}, esperado=${expectedAmount}`,
      );
    }

    // 4. Dispara a notificação no Telegram formatada para Uber Entregas
    await sendTelegramNotification(telegramBotToken, telegramChatId, paidOrder);

    return jsonResponse({ received: true, order_id: paidOrder.id, status: "paid" }, 200);
  } catch (err) {
    console.error("[mp-webhook] Erro inesperado:", err);
    return jsonResponse({ error: "Erro interno no webhook." }, 500);
  }
});
