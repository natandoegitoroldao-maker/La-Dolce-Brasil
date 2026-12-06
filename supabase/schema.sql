-- ============================================================================
-- LA DOLCE BRASIL — Schema do Banco de Dados (Supabase / PostgreSQL)
-- Custo Fixo: R$ 0,00 (Free Tier) | Segurança: RLS Estrito + RPC sem PII
-- ============================================================================

-- 1. Extensão para geração de UUID v4 (geralmente já ativa no Supabase)
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 2. Tabela principal de pedidos
CREATE TABLE IF NOT EXISTS public.orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at TIMESTAMPTZ,
  customer_name TEXT NOT NULL,
  customer_whatsapp TEXT NOT NULL,
  delivery_zone TEXT NOT NULL,
  delivery_fee NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (delivery_fee >= 0),
  full_address TEXT NOT NULL,
  items JSONB NOT NULL,
  total_amount NUMERIC(10, 2) NOT NULL CHECK (total_amount > 0),
  mp_payment_id TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'cancelled', 'expired'))
);

-- Comentários para documentação no Dashboard do Supabase
COMMENT ON TABLE public.orders IS 'Pedidos da La Dolce Brasil criados via Edge Function create-order e confirmados via mp-webhook.';
COMMENT ON COLUMN public.orders.full_address IS 'Endereço formatado em uma linha pronto para copiar e colar no Uber Entregas.';
COMMENT ON COLUMN public.orders.items IS 'Snapshot imutável dos itens validados pelo servidor: [{ id, name, quantity, unit_price, subtotal }].';

-- 3. Índices para performance operacional
CREATE INDEX IF NOT EXISTS idx_orders_status_created_at
  ON public.orders (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_orders_mp_payment_id
  ON public.orders (mp_payment_id)
  WHERE mp_payment_id IS NOT NULL;

-- ============================================================================
-- 4. SEGURANÇA & ROW LEVEL SECURITY (RLS) — ZERO VAZAMENTO DE DADOS (LGPD)
-- ============================================================================
-- Ativa o RLS na tabela orders.
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;

-- Remove quaisquer permissões diretas de leitura/escrita para usuários públicos (anon/authenticated).
-- Apenas a Edge Function (usando SUPABASE_SERVICE_ROLE_KEY no servidor) acessa a tabela diretamente.
-- Isso garante que NINGUÉM consiga rodar "SELECT * FROM orders" ou listar pedidos/endereços de clientes.
REVOKE ALL ON TABLE public.orders FROM anon, authenticated;

-- 5. Função RPC pública para polling de status pelo UUID exato do pedido
-- Por que usar RPC SECURITY DEFINER em vez de uma policy "USING (true)"?
-- - Em PostgreSQL, uma policy "FOR SELECT USING (true)" permitiria que qualquer pessoa
--   listasse todos os pedidos da tabela com a anon key (vazando WhatsApp e endereços).
-- - Esta função exige o UUID exato (128 bits, impossível de adivinhar/enumerar) e devolve
--   APENAS o status e metadados não sensíveis (sem nome, sem WhatsApp, sem endereço).
CREATE OR REPLACE FUNCTION public.get_order_status(p_order_id UUID)
RETURNS TABLE (
  id UUID,
  status TEXT,
  total_amount NUMERIC(10, 2),
  created_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    o.id,
    o.status,
    o.total_amount,
    o.created_at,
    o.paid_at
  FROM public.orders AS o
  WHERE o.id = p_order_id
  LIMIT 1;
$$;

-- Restringe execução da RPC apenas ao necessário (anon e authenticated podem consultar por UUID)
REVOKE ALL ON FUNCTION public.get_order_status(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_order_status(UUID) TO anon, authenticated;
