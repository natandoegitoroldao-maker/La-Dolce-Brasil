-- ============================================================================
-- LA DOLCE BRASIL — Schema Completo do Banco de Dados (v2: Sabores, Estoque,
--                   Meus Pedidos LGPD-safe e Painel Admin)
-- Script 100% IDEMPOTENTE: pode ser executado sobre o banco já em produção.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. TABELA DE SABORES E ESTOQUE (public.flavors)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.flavors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_available BOOLEAN NOT NULL DEFAULT true,
  stock_units INTEGER NOT NULL DEFAULT 0 CHECK (stock_units >= 0),
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Garante colunas unificadas caso a tabela public.flavors já exista de uma versão anterior
ALTER TABLE public.flavors
  ADD COLUMN IF NOT EXISTS is_available BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE public.flavors
  ADD COLUMN IF NOT EXISTS stock_units INTEGER NOT NULL DEFAULT 0;

COMMENT ON TABLE public.flavors IS 'Sabores artesanais de 60g disponíveis na La Dolce Brasil com controle de estoque em unidades.';

-- Sabores iniciais (inseridos apenas se ainda não existirem)
INSERT INTO public.flavors (id, name, description, is_available, stock_units, sort_order)
VALUES
  ('tradicional', 'Tradicional', 'Brigadeiro cremoso de chocolate nobre com biscoito crocante.', true, 20, 1),
  ('leite-ninho', 'Leite Ninho', 'Brigadeiro branco aveludado de Leite Ninho com biscoito crocante.', true, 20, 2),
  ('oreo', 'Oreo', 'Creme artesanal de baunilha com pedaços generosos de biscoito Oreo.', true, 20, 3),
  ('casadinho', 'Casadinho', 'Metade brigadeiro tradicional, metade Leite Ninho cremoso.', true, 20, 4)
ON CONFLICT (id) DO NOTHING;

-- RLS de public.flavors: leitura pública, escrita apenas para admin autenticado (Supabase Auth)
ALTER TABLE public.flavors ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.flavors FROM anon, authenticated;
GRANT SELECT ON TABLE public.flavors TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON TABLE public.flavors TO authenticated;
GRANT ALL ON TABLE public.flavors TO service_role;

DROP POLICY IF EXISTS "flavors_public_read" ON public.flavors;
CREATE POLICY "flavors_public_read"
  ON public.flavors
  FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "flavors_admin_write" ON public.flavors;
CREATE POLICY "flavors_admin_write"
  ON public.flavors
  FOR ALL
  TO authenticated
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');

-- ============================================================================
-- 2. TABELA DE PEDIDOS (public.orders) — EVOLUÇÃO DE STATUS, ESTOQUE E ENCOMENDAS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at TIMESTAMPTZ,
  customer_name TEXT NOT NULL,
  customer_whatsapp TEXT NOT NULL,
  delivery_zone TEXT NOT NULL,
  delivery_fee NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (delivery_fee >= 0),
  full_address TEXT NOT NULL,
  items JSONB NOT NULL,
  total_amount NUMERIC(10, 2) NOT NULL CHECK (total_amount > 0),
  order_type TEXT NOT NULL DEFAULT 'delivery_now',
  scheduled_date DATE,
  scheduled_time_slot TEXT,
  payment_plan TEXT NOT NULL DEFAULT 'full',
  amount_paid_now NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (amount_paid_now >= 0),
  remaining_balance NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (remaining_balance >= 0),
  mp_payment_id TEXT UNIQUE,
  stock_deducted BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'pending'
);

-- Adiciona colunas novas com segurança caso a tabela já exista em produção
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS stock_deducted BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS order_type TEXT NOT NULL DEFAULT 'delivery_now';

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS scheduled_date DATE;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS scheduled_time_slot TEXT;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS payment_plan TEXT NOT NULL DEFAULT 'full';

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS amount_paid_now NUMERIC(10, 2) NOT NULL DEFAULT 0.00;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS remaining_balance NUMERIC(10, 2) NOT NULL DEFAULT 0.00;

-- Backfill seguro para pedidos antigos criados antes da modalidade de encomenda
UPDATE public.orders
SET
  amount_paid_now = total_amount,
  remaining_balance = 0.00
WHERE amount_paid_now = 0.00
  AND payment_plan = 'full';

-- Atualiza constraints CHECK da tabela public.orders (status, order_type, payment_plan)
DO $$
DECLARE
  v_constraint_name TEXT;
BEGIN
  FOR v_constraint_name IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'orders'
      AND con.contype = 'c'
      AND (
        pg_get_constraintdef(con.oid) ILIKE '%status%'
        OR con.conname IN ('orders_order_type_check', 'orders_payment_plan_check', 'orders_amounts_check')
      )
  LOOP
    EXECUTE format('ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS %I', v_constraint_name);
  END LOOP;
END $$;

ALTER TABLE public.orders
  ADD CONSTRAINT orders_status_check
  CHECK (status IN ('pending', 'paid', 'deposit_paid', 'preparing', 'out_for_delivery', 'delivered', 'cancelled', 'expired'));

ALTER TABLE public.orders
  ADD CONSTRAINT orders_order_type_check
  CHECK (order_type IN ('delivery_now', 'scheduled'));

ALTER TABLE public.orders
  ADD CONSTRAINT orders_payment_plan_check
  CHECK (payment_plan IN ('full', 'deposit_50'));

ALTER TABLE public.orders
  ADD CONSTRAINT orders_amounts_check
  CHECK (amount_paid_now >= 0 AND remaining_balance >= 0);

COMMENT ON TABLE public.orders IS 'Pedidos (pronta entrega e encomendas agendadas) da La Dolce Brasil com snapshot de sabores e controle de entrega.';
COMMENT ON COLUMN public.orders.items IS 'Snapshot dos itens validados: [{ id, name, quantity, units_per_item, unit_price, subtotal, flavors: [{ id, name, units }] }].';
COMMENT ON COLUMN public.orders.stock_deducted IS 'Trava de idempotência para garantir que o estoque nunca seja baixado duas vezes no mesmo pedido.';
COMMENT ON COLUMN public.orders.order_type IS 'Modalidade do pedido: delivery_now (pronta entrega) ou scheduled (encomenda agendada com 3+ dias).';
COMMENT ON COLUMN public.orders.payment_plan IS 'Plano de pagamento: full (100% Pix) ou deposit_50 (50% sinal Pix + 50% entrega/retirada).';

-- Índices operacionais
CREATE INDEX IF NOT EXISTS idx_orders_status_created_at
  ON public.orders (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_orders_scheduled_date
  ON public.orders (order_type, scheduled_date ASC)
  WHERE order_type = 'scheduled';

CREATE INDEX IF NOT EXISTS idx_orders_mp_payment_id
  ON public.orders (mp_payment_id)
  WHERE mp_payment_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_customer_whatsapp
  ON public.orders (customer_whatsapp, created_at DESC);

-- ============================================================================
-- 3. RLS DA TABELA public.orders (LGPD + PAINEL ADMIN)
-- ============================================================================
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;

-- Público anônimo (anon) NÃO tem acesso direto à tabela orders (bloqueia listagem e vazamento de PII).
REVOKE ALL ON TABLE public.orders FROM anon, authenticated;

-- Admin autenticado via Supabase Auth (/admin.html) pode visualizar e atualizar status dos pedidos.
GRANT SELECT, UPDATE ON TABLE public.orders TO authenticated;
GRANT ALL ON TABLE public.orders TO service_role;

DROP POLICY IF EXISTS "orders_admin_select" ON public.orders;
CREATE POLICY "orders_admin_select"
  ON public.orders
  FOR SELECT
  TO authenticated
  USING (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "orders_admin_update" ON public.orders;
CREATE POLICY "orders_admin_update"
  ON public.orders
  FOR UPDATE
  TO authenticated
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');

-- ============================================================================
-- 4. RPC 1: POLLING DE STATUS DO PIX PELO UUID EXATO (SEM PII)
-- ============================================================================
DROP FUNCTION IF EXISTS public.get_order_status(UUID);
CREATE OR REPLACE FUNCTION public.get_order_status(p_order_id UUID)
RETURNS TABLE (
  id UUID,
  status TEXT,
  total_amount NUMERIC(10, 2),
  order_type TEXT,
  scheduled_date DATE,
  scheduled_time_slot TEXT,
  payment_plan TEXT,
  amount_paid_now NUMERIC(10, 2),
  remaining_balance NUMERIC(10, 2),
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
    o.order_type,
    o.scheduled_date,
    o.scheduled_time_slot,
    o.payment_plan,
    o.amount_paid_now,
    o.remaining_balance,
    o.created_at,
    o.paid_at
  FROM public.orders AS o
  WHERE o.id = p_order_id
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.get_order_status(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_order_status(UUID) TO anon, authenticated;

-- ============================================================================
-- 5. RPC 2: "MEUS PEDIDOS" POR WHATSAPP (LGPD-SAFE — ZERO ENDEREÇO EXPOSTO)
--    Normaliza os dígitos no servidor e retorna APENAS short_id, data, itens
--    (sabores), valor total, agendamento, plano de pagamento, status e zona.
-- ============================================================================
DROP FUNCTION IF EXISTS public.get_customer_orders(TEXT);
CREATE OR REPLACE FUNCTION public.get_customer_orders(p_whatsapp TEXT)
RETURNS TABLE (
  short_id TEXT,
  created_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ,
  items JSONB,
  total_amount NUMERIC(10, 2),
  delivery_zone TEXT,
  status TEXT,
  order_type TEXT,
  scheduled_date DATE,
  scheduled_time_slot TEXT,
  payment_plan TEXT,
  amount_paid_now NUMERIC(10, 2),
  remaining_balance NUMERIC(10, 2)
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_digits TEXT;
BEGIN
  -- Remove tudo que não for dígito e zeros à esquerda
  v_digits := ltrim(regexp_replace(coalesce(p_whatsapp, ''), '\D', '', 'g'), '0');

  -- Normaliza para DDI 55 (12 ou 13 dígitos)
  IF length(v_digits) IN (10, 11) THEN
    v_digits := '55' || v_digits;
  END IF;

  -- Bloqueia buscas curtas/inválidas
  IF length(v_digits) < 12 OR length(v_digits) > 13 OR left(v_digits, 2) <> '55' THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    upper(split_part(o.id::text, '-', 1)) AS short_id,
    o.created_at,
    o.paid_at,
    o.items,
    o.total_amount,
    o.delivery_zone,
    o.status,
    o.order_type,
    o.scheduled_date,
    o.scheduled_time_slot,
    o.payment_plan,
    o.amount_paid_now,
    o.remaining_balance
  FROM public.orders AS o
  WHERE o.customer_whatsapp = v_digits
    AND o.status IN ('pending', 'paid', 'deposit_paid', 'preparing', 'out_for_delivery', 'delivered')
  ORDER BY o.created_at DESC
  LIMIT 20;
END;
$$;

REVOKE ALL ON FUNCTION public.get_customer_orders(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_customer_orders(TEXT) TO anon, authenticated;

-- ============================================================================
-- 6. RPC 3: BAIXA ATÔMICA E IDEMPOTENTE DE ESTOQUE (CHAMADA PELO mp-webhook)
--    Restrita exclusivamente à service_role (Edge Functions).
-- ============================================================================
DROP FUNCTION IF EXISTS public.decrement_flavor_stock(UUID);
DROP FUNCTION IF EXISTS public.decrement_flavor_stock(TEXT, INTEGER);
DROP FUNCTION IF EXISTS public.deduct_order_stock(UUID);
CREATE OR REPLACE FUNCTION public.deduct_order_stock(p_order_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_items JSONB;
  v_already_deducted BOOLEAN;
  v_order_type TEXT;
  v_flavor_row RECORD;
  v_summary JSONB := '[]'::jsonb;
  v_new_stock INTEGER;
BEGIN
  -- Lock de linha no pedido para evitar baixa dupla em concorrência
  SELECT o.items, o.stock_deducted, o.order_type
    INTO v_items, v_already_deducted, v_order_type
  FROM public.orders AS o
  WHERE o.id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('deducted', false, 'reason', 'order_not_found');
  END IF;

  -- Encomendas agendadas são produzidas sob demanda e não abatem o estoque imediato de pronta entrega
  IF v_order_type = 'scheduled' THEN
    RETURN jsonb_build_object('deducted', false, 'reason', 'scheduled_production');
  END IF;

  IF v_already_deducted THEN
    RETURN jsonb_build_object('deducted', false, 'reason', 'already_deducted');
  END IF;

  -- Agrega total de unidades (60g) por sabor em todos os itens do pedido
  -- Ordenação por flavor_id evita qualquer possibilidade de deadlock entre pedidos simultâneos
  FOR v_flavor_row IN
    SELECT
      f->>'id' AS flavor_id,
      SUM(
        GREATEST(1, COALESCE((item->>'quantity')::integer, 1)) *
        GREATEST(0, COALESCE((f->>'units')::integer, 0))
      )::integer AS total_units
    FROM jsonb_array_elements(COALESCE(v_items, '[]'::jsonb)) AS item
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(item->'flavors', '[]'::jsonb)) AS f
    WHERE f->>'id' IS NOT NULL
    GROUP BY f->>'id'
    ORDER BY f->>'id'
  LOOP
    IF v_flavor_row.total_units > 0 THEN
      UPDATE public.flavors
      SET
        stock_units = GREATEST(0, stock_units - v_flavor_row.total_units),
        is_available = CASE
          WHEN GREATEST(0, stock_units - v_flavor_row.total_units) > 0 THEN is_available
          ELSE false
        END,
        updated_at = now()
      WHERE id = v_flavor_row.flavor_id
      RETURNING stock_units INTO v_new_stock;

      IF FOUND THEN
        v_summary := v_summary || jsonb_build_array(
          jsonb_build_object(
            'flavor_id', v_flavor_row.flavor_id,
            'deducted_units', v_flavor_row.total_units,
            'remaining_stock', v_new_stock
          )
        );
      END IF;
    END IF;
  END LOOP;

  -- Marca a trava de idempotência no pedido
  UPDATE public.orders
  SET
    stock_deducted = true,
    updated_at = now()
  WHERE id = p_order_id;

  RETURN jsonb_build_object('deducted', true, 'summary', v_summary);
END;
$$;

REVOKE ALL ON FUNCTION public.deduct_order_stock(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deduct_order_stock(UUID) TO service_role;
