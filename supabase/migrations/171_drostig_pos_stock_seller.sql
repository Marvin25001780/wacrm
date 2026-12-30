-- ============================================================
-- 171_drostig_pos_stock_seller.sql — Fase 1 Drostig: POS listo
--
-- * Stock reservado (pos_products.reserved_stock) para comprometer
--   unidades del marketplace sin descontarlas hasta el despacho.
-- * La venta de mostrador, mermas, devoluciones a proveedor y conteos
--   respetan lo reservado y bloquean la fila del producto.
-- * RPC atómicas: pos_reserve_stock, pos_release_reserved_stock,
--   pos_dispatch_reserved_stock.
-- * Rol seller con acceso solo al POS de mostrador mediante RPC
--   (pos_seller_bootstrap, pos_sale_attach_meta), sin costos ni
--   acceso directo a tablas del CRM/POS.
-- * Capacidad manage_marketplace solo para owner/admin.
--
-- Requiere 170 (valor 'seller' del enum) aplicado antes en su propia
-- transacción. Idempotente. No depende de las tablas mkt_* (esas se
-- crean en 173).
-- ============================================================

-- ------------------------------------------------------------
-- 1. Membresía POS (incluye seller) y stock reservado
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION pos_is_member(p_account_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM profiles p
      JOIN account_members m
        ON m.user_id = p.user_id
       AND m.account_id = p.account_id
     WHERE p.user_id = auth.uid()
       AND p.account_id = p_account_id
  );
$$;

REVOKE ALL ON FUNCTION pos_is_member(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION pos_is_member(UUID) TO authenticated, service_role;

ALTER TABLE pos_products
  ADD COLUMN IF NOT EXISTS reserved_stock NUMERIC(14,3) NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'pos_products_reserved_stock_check'
       AND conrelid = 'public.pos_products'::regclass
  ) THEN
    ALTER TABLE pos_products
      ADD CONSTRAINT pos_products_reserved_stock_check
      CHECK (reserved_stock >= 0 AND reserved_stock <= stock);
  END IF;
END $$;

COMMENT ON COLUMN pos_products.reserved_stock IS
  'Stock comprometido (reservado para pedidos del marketplace); no disponible para venta de mostrador.';

-- ------------------------------------------------------------
-- 2. Funciones del POS que respetan el stock reservado
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION pos_create_sale(
  p_items JSONB,
  p_payments JSONB DEFAULT '[]'::jsonb,
  p_customer_id UUID DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_rate NUMERIC DEFAULT 0,
  p_discount_code TEXT DEFAULT NULL,
  p_surcharges JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_user UUID := auth.uid();
  v_iva NUMERIC := 16;
  v_igtf_rate NUMERIC := 3;
  v_iva_on BOOLEAN := TRUE;
  v_igtf_on BOOLEAN := TRUE;
  v_subtotal NUMERIC := 0;
  v_discount NUMERIC := 0;
  v_iva_total NUMERIC := 0;
  v_igtf_total NUMERIC := 0;
  v_surcharge_total NUMERIC := 0;
  v_total NUMERIC := 0;
  v_paid NUMERIC := 0;
  v_cost NUMERIC := 0;
  v_number INTEGER;
  v_sale UUID;
  v_item JSONB;
  v_pay JSONB;
  v_rate NUMERIC := p_rate;
  v_product RECORD;
  v_qty NUMERIC;
  v_price NUMERIC;
  v_discount_line NUMERIC;
  v_line NUMERIC;
  v_pay_usd NUMERIC;
  v_pay_amount NUMERIC;
  v_pay_igtf NUMERIC;
  v_currency TEXT;
  v_method TEXT;
  v_pay_account UUID;
  v_status TEXT;
  v_code TEXT;
  v_code_row RECORD;
  v_charge JSONB;
  v_charge_row RECORD;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  SELECT account_id INTO v_account
    FROM profiles WHERE user_id = v_user LIMIT 1;

  IF v_account IS NULL OR NOT pos_is_member(v_account) THEN
    RAISE EXCEPTION 'No autorizado';
  END IF;

  PERFORM pos_require_for(v_account, 'sell');

  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'La venta no tiene productos';
  END IF;

  SELECT iva_rate, igtf_rate, iva_enabled, igtf_enabled
    INTO v_iva, v_igtf_rate, v_iva_on, v_igtf_on
    FROM pos_settings WHERE account_id = v_account;

  IF v_iva IS NULL THEN
    v_iva := 16;
    v_igtf_rate := 3;
    v_iva_on := TRUE;
    v_igtf_on := TRUE;
    INSERT INTO pos_settings (account_id) VALUES (v_account)
      ON CONFLICT (account_id) DO NOTHING;
  END IF;

  IF v_rate IS NULL OR v_rate <= 0 THEN
    SELECT rate INTO v_rate
      FROM exchange_rates
     WHERE account_id = v_account
     ORDER BY rate_date DESC, created_at DESC
     LIMIT 1;
  END IF;
  v_rate := COALESCE(v_rate, 0);

  PERFORM pg_advisory_xact_lock(hashtext('pos_sale:' || v_account::text));
  SELECT COALESCE(MAX(number), 0) + 1 INTO v_number
    FROM pos_sales WHERE account_id = v_account;

  INSERT INTO pos_sales (
    account_id, number, customer_id, user_id, status,
    exchange_rate_used, notes
  ) VALUES (
    v_account, v_number, p_customer_id, v_user, 'paid',
    v_rate, p_notes
  ) RETURNING id INTO v_sale;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    SELECT * INTO v_product
      FROM pos_products
     WHERE id = (v_item->>'product_id')::uuid
       AND account_id = v_account
     FOR UPDATE;

    IF v_product.id IS NULL THEN
      RAISE EXCEPTION 'Producto no encontrado: %', v_item->>'product_id';
    END IF;

    v_qty := COALESCE((v_item->>'quantity')::numeric, 0);
    IF v_qty <= 0 THEN
      RAISE EXCEPTION 'Cantidad inválida para %', v_product.name;
    END IF;

    v_price := COALESCE((v_item->>'unit_price_usd')::numeric, v_product.price_usd);
    v_discount_line := COALESCE((v_item->>'discount_usd')::numeric, 0);
    v_line := ROUND(v_qty * v_price - v_discount_line, 2);

    IF v_line < 0 THEN
      RAISE EXCEPTION 'Descuento mayor que el precio en %', v_product.name;
    END IF;

    INSERT INTO pos_sale_items (
      sale_id, account_id, product_id, name, quantity,
      unit_cost_usd, unit_price_usd, discount_usd, taxable, line_total_usd
    ) VALUES (
      v_sale, v_account, v_product.id, v_product.name, v_qty,
      v_product.cost_usd, v_price, v_discount_line, v_product.taxable, v_line
    );

    v_subtotal := v_subtotal + v_line;
    v_discount := v_discount + v_discount_line;
    v_cost := v_cost + ROUND(v_qty * v_product.cost_usd, 2);

    IF v_product.taxable AND v_iva_on THEN
      v_iva_total := v_iva_total + ROUND(v_line * v_iva / 100, 2);
    END IF;

    IF v_product.kind = 'product' THEN
      IF (v_product.stock - COALESCE(v_product.reserved_stock, 0)) < v_qty THEN
        RAISE EXCEPTION 'Stock insuficiente de % (disponible %)',
          v_product.name,
          GREATEST(v_product.stock - COALESCE(v_product.reserved_stock, 0), 0);
      END IF;

      UPDATE pos_products
         SET stock = stock - v_qty,
             updated_at = NOW()
       WHERE id = v_product.id;

      INSERT INTO pos_inventory_movements (
        account_id, product_id, kind, quantity, unit_cost_usd, sale_id, created_by
      ) VALUES (
        v_account, v_product.id, 'sale', -v_qty, v_product.cost_usd, v_sale, v_user
      );
    END IF;
  END LOOP;

  IF v_discount > 0.005 THEN
    PERFORM pos_require_for(v_account, 'apply_discount');
  END IF;

  IF p_surcharges IS NOT NULL AND jsonb_array_length(p_surcharges) > 0 THEN
    PERFORM pos_require_for(v_account, 'apply_discount');
  END IF;

  -- Código de descuento: se valida, se cuenta el uso y se guarda.
  -- Los importes ya vienen repartidos por línea desde el POS.
  IF p_discount_code IS NOT NULL AND BTRIM(p_discount_code) <> '' THEN
    v_code := UPPER(BTRIM(p_discount_code));

    SELECT * INTO v_code_row
      FROM pos_discounts
     WHERE account_id = v_account AND code = v_code
     FOR UPDATE;

    IF v_code_row.id IS NULL THEN
      RAISE EXCEPTION 'El código de descuento no existe';
    END IF;
    IF NOT v_code_row.active THEN
      RAISE EXCEPTION 'El descuento % está inactivo', v_code;
    END IF;
    IF v_code_row.valid_from IS NOT NULL AND CURRENT_DATE < v_code_row.valid_from THEN
      RAISE EXCEPTION 'El descuento % todavía no está vigente', v_code;
    END IF;
    IF v_code_row.valid_to IS NOT NULL AND CURRENT_DATE > v_code_row.valid_to THEN
      RAISE EXCEPTION 'El descuento % venció', v_code;
    END IF;
    IF v_code_row.max_uses IS NOT NULL AND v_code_row.used_count >= v_code_row.max_uses THEN
      RAISE EXCEPTION 'El descuento % agotó sus usos', v_code;
    END IF;
    IF v_discount <= 0 THEN
      RAISE EXCEPTION 'El descuento % no se aplicó a ninguna línea', v_code;
    END IF;

    UPDATE pos_discounts
       SET used_count = used_count + 1
     WHERE id = v_code_row.id;
  END IF;

  -- Recargos elegidos: solo los activos y cobrables al cliente.
  IF p_surcharges IS NOT NULL THEN
    FOR v_charge IN SELECT * FROM jsonb_array_elements(p_surcharges)
    LOOP
      SELECT * INTO v_charge_row
        FROM pos_surcharges
       WHERE id = (v_charge #>> '{}')::uuid
         AND account_id = v_account
         AND active
         AND charge_customer;

      IF v_charge_row.id IS NULL THEN
        RAISE EXCEPTION 'Recargo no válido';
      END IF;

      v_surcharge_total := v_surcharge_total + CASE
        WHEN v_charge_row.kind = 'percent'
          THEN ROUND(v_subtotal * v_charge_row.value / 100, 2)
        ELSE v_charge_row.value
      END;
    END LOOP;
  END IF;

  FOR v_pay IN SELECT * FROM jsonb_array_elements(p_payments)
  LOOP
    v_method := COALESCE(v_pay->>'method', 'other');
    v_currency := COALESCE(v_pay->>'currency', 'USD');
    v_pay_usd := COALESCE((v_pay->>'amount_usd')::numeric, 0);
    v_pay_amount := COALESCE((v_pay->>'amount')::numeric, v_pay_usd);
    v_pay_account := NULLIF(v_pay->>'pos_account_id', '')::uuid;

    IF v_pay_usd <= 0 THEN
      RAISE EXCEPTION 'Pago inválido';
    END IF;

    v_pay_igtf := CASE WHEN v_currency = 'USD' AND v_igtf_on
      THEN ROUND(v_pay_usd * v_igtf_rate / 100, 2)
      ELSE 0 END;

    INSERT INTO pos_sale_payments (
      sale_id, account_id, method, currency, amount, amount_usd, rate,
      igtf_usd, reference, pos_account_id
    ) VALUES (
      v_sale, v_account, v_method, v_currency,
      v_pay_amount, v_pay_usd, v_rate, v_pay_igtf,
      v_pay->>'reference', v_pay_account
    );

    IF v_pay_account IS NOT NULL THEN
      INSERT INTO pos_transactions (
        account_id, pos_account_id, kind, category, description,
        amount, currency, amount_usd, rate, sale_id, created_by
      ) VALUES (
        v_account, v_pay_account, 'in', 'sale',
        'Venta #' || v_number,
        v_pay_amount + v_pay_igtf,
        v_currency,
        v_pay_usd + v_pay_igtf,
        v_rate, v_sale, v_user
      );
    END IF;

    v_paid := v_paid + v_pay_usd + v_pay_igtf;
    v_igtf_total := v_igtf_total + v_pay_igtf;
  END LOOP;

  v_total := ROUND(v_subtotal + v_iva_total + v_igtf_total + v_surcharge_total, 2);
  v_status := CASE WHEN v_paid + 0.005 >= v_total THEN 'paid' ELSE 'credit' END;

  UPDATE pos_sales
     SET subtotal_usd = ROUND(v_subtotal, 2),
         discount_usd = ROUND(v_discount, 2),
         discount_code = NULLIF(v_code, ''),
         surcharge_usd = ROUND(v_surcharge_total, 2),
         tax_iva_usd = ROUND(v_iva_total, 2),
         tax_igtf_usd = ROUND(v_igtf_total, 2),
         total_usd = v_total,
         paid_usd = ROUND(v_paid, 2),
         balance_usd = GREATEST(ROUND(v_total - v_paid, 2), 0),
         unit_cost_usd = ROUND(v_cost, 2),
         status = v_status
   WHERE id = v_sale;

  RETURN jsonb_build_object(
    'sale_id', v_sale,
    'number', v_number,
    'subtotal_usd', ROUND(v_subtotal, 2),
    'surcharge_usd', ROUND(v_surcharge_total, 2),
    'tax_iva_usd', ROUND(v_iva_total, 2),
    'tax_igtf_usd', ROUND(v_igtf_total, 2),
    'total_usd', v_total,
    'paid_usd', ROUND(v_paid, 2),
    'balance_usd', GREATEST(ROUND(v_total - v_paid, 2), 0),
    'status', v_status
  );
END;
$$;

CREATE OR REPLACE FUNCTION pos_sale_checkout(
  p_items JSONB,
  p_payments JSONB DEFAULT '[]'::jsonb,
  p_pos_customer_id UUID DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_rate NUMERIC DEFAULT 0,
  p_discount_code TEXT DEFAULT NULL,
  p_surcharges JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user UUID := auth.uid();
  v_account UUID;
  v_result JSONB;
  v_sale UUID;
  v_balance NUMERIC;
  v_customer_id UUID;
  v_debt NUMERIC := 0;
  v_available NUMERIC;
  v_limit NUMERIC;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  SELECT account_id INTO v_account
    FROM profiles
   WHERE user_id = v_user
   LIMIT 1;

  IF v_account IS NULL OR NOT pos_is_member(v_account) THEN
    RAISE EXCEPTION 'No autorizado';
  END IF;

  PERFORM pos_require_for(v_account, 'sell');

  IF p_pos_customer_id IS NOT NULL THEN
    SELECT id, credit_limit_usd
      INTO v_customer_id, v_limit
      FROM pos_customers
     WHERE id = p_pos_customer_id
       AND account_id = v_account
       AND active;

    IF v_customer_id IS NULL THEN
      RAISE EXCEPTION 'Cliente del POS no válido';
    END IF;
  END IF;

  -- Se conserva la RPC existente: aquí solo se añade el cliente del
  -- POS y las reglas de crédito. Así no se duplica el motor de ventas.
  v_result := pos_create_sale(
    p_items,
    p_payments,
    NULL,
    p_notes,
    p_rate,
    p_discount_code,
    p_surcharges
  );

  v_sale := (v_result ->> 'sale_id')::UUID;
  v_balance := COALESCE((v_result ->> 'balance_usd')::NUMERIC, 0);

  IF p_pos_customer_id IS NOT NULL THEN
    SELECT COALESCE(SUM(balance_usd), 0) INTO v_debt
      FROM pos_sales
     WHERE account_id = v_account
       AND pos_customer_id = p_pos_customer_id
       AND status = 'credit'
       AND id <> v_sale;
  END IF;

  IF v_balance > 0.005 THEN
    PERFORM pos_require_for(v_account, 'sell_credit');

    IF p_pos_customer_id IS NULL THEN
      RAISE EXCEPTION 'La venta a crédito requiere un cliente del POS';
    END IF;

    IF v_limit IS NOT NULL
       AND v_debt + v_balance > v_limit + 0.005 THEN
      v_available := GREATEST(ROUND(v_limit - v_debt, 2), 0);
      RAISE EXCEPTION
        'El cliente supera su límite de crédito. Límite: %, saldo usado: %, esta venta: %, disponible: %',
        v_limit,
        ROUND(v_debt, 2),
        ROUND(v_balance, 2),
        v_available;
    END IF;
  END IF;

  UPDATE pos_sales
     SET pos_customer_id = p_pos_customer_id
   WHERE id = v_sale;

  RETURN v_result || jsonb_build_object(
    'pos_customer_id', p_pos_customer_id,
    'credit_limit_usd', v_limit,
    'customer_debt_usd', ROUND(v_debt + v_balance, 2)
  );
END;
$$;

CREATE OR REPLACE FUNCTION pos_adjust_stock(
  p_product_id UUID,
  p_counted NUMERIC,
  p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_user UUID := auth.uid();
  v_product RECORD;
  v_diff NUMERIC;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  SELECT account_id INTO v_account FROM profiles WHERE user_id = v_user LIMIT 1;
  IF v_account IS NULL OR NOT pos_is_member(v_account) THEN
    RAISE EXCEPTION 'No autorizado';
  END IF;

  PERFORM pos_require_for(v_account, 'manage_inventory');

  IF p_counted IS NULL OR p_counted < 0 THEN
    RAISE EXCEPTION 'La existencia contada no puede ser negativa';
  END IF;

  SELECT * INTO v_product
    FROM pos_products
   WHERE id = p_product_id AND account_id = v_account
   FOR UPDATE;

  IF v_product.id IS NULL THEN
    RAISE EXCEPTION 'Producto no encontrado';
  END IF;
  IF v_product.kind = 'service' THEN
    RAISE EXCEPTION 'Un servicio no lleva inventario';
  END IF;

  IF p_counted < COALESCE(v_product.reserved_stock, 0) THEN
    RAISE EXCEPTION 'La existencia contada no puede ser menor que el stock reservado (%)',
      v_product.reserved_stock;
  END IF;

  v_diff := p_counted - v_product.stock;
  IF v_diff = 0 THEN
    RAISE EXCEPTION 'La existencia contada es igual a la actual';
  END IF;

  UPDATE pos_products
     SET stock = p_counted,
         updated_at = NOW()
   WHERE id = p_product_id;

  INSERT INTO pos_inventory_movements (
    account_id, product_id, kind, quantity, unit_cost_usd, note, created_by
  ) VALUES (
    v_account, p_product_id, 'adjustment', v_diff, v_product.cost_usd, p_note, v_user
  );

  RETURN jsonb_build_object(
    'product_id', p_product_id,
    'stock', p_counted,
    'difference', v_diff
  );
END;
$$;

CREATE OR REPLACE FUNCTION pos_register_loss(
  p_product_id UUID,
  p_quantity NUMERIC,
  p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_user UUID := auth.uid();
  v_product RECORD;
  v_new_stock NUMERIC;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  SELECT account_id INTO v_account FROM profiles WHERE user_id = v_user LIMIT 1;
  IF v_account IS NULL OR NOT pos_is_member(v_account) THEN
    RAISE EXCEPTION 'No autorizado';
  END IF;

  PERFORM pos_require_for(v_account, 'manage_inventory');

  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'La cantidad debe ser mayor que cero';
  END IF;

  SELECT * INTO v_product
    FROM pos_products
   WHERE id = p_product_id AND account_id = v_account
   FOR UPDATE;

  IF v_product.id IS NULL THEN
    RAISE EXCEPTION 'Producto no encontrado';
  END IF;
  IF (v_product.stock - COALESCE(v_product.reserved_stock, 0)) < p_quantity THEN
    RAISE EXCEPTION 'Stock insuficiente (disponible %)',
      GREATEST(v_product.stock - COALESCE(v_product.reserved_stock, 0), 0);
  END IF;

  v_new_stock := v_product.stock - p_quantity;

  UPDATE pos_products
     SET stock = v_new_stock,
         updated_at = NOW()
   WHERE id = p_product_id;

  INSERT INTO pos_inventory_movements (
    account_id, product_id, kind, quantity, unit_cost_usd, note, created_by
  ) VALUES (
    v_account, p_product_id, 'loss', -p_quantity, v_product.cost_usd, p_note, v_user
  );

  RETURN jsonb_build_object(
    'product_id', p_product_id,
    'stock', v_new_stock
  );
END;
$$;

CREATE OR REPLACE FUNCTION pos_create_return(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_user UUID := auth.uid();
  v_doc UUID;
  v_item JSONB;
  v_product RECORD;
  v_qty NUMERIC;
  v_cost NUMERIC;
  v_total NUMERIC := 0;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'No autenticado'; END IF;

  SELECT account_id INTO v_account FROM profiles WHERE user_id = v_user LIMIT 1;
  IF v_account IS NULL OR NOT pos_is_member(v_account) THEN
    RAISE EXCEPTION 'No autorizado';
  END IF;

  PERFORM pos_require_for(v_account, 'manage_inventory');

  IF p_payload->'items' IS NULL OR jsonb_array_length(p_payload->'items') = 0 THEN
    RAISE EXCEPTION 'La devolución no tiene líneas';
  END IF;

  INSERT INTO pos_inventory_docs (
    account_id, kind, doc_date, supplier_id, invoice_number, note, created_by
  ) VALUES (
    v_account, 'return',
    COALESCE((p_payload->>'doc_date')::date, CURRENT_DATE),
    NULLIF(p_payload->>'supplier_id', '')::uuid,
    p_payload->>'invoice_number',
    p_payload->>'note',
    v_user
  ) RETURNING id INTO v_doc;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_payload->'items')
  LOOP
    v_qty := COALESCE((v_item->>'quantity')::numeric, 0);
    v_cost := COALESCE((v_item->>'unit_cost_usd')::numeric, 0);
    IF v_qty <= 0 THEN RAISE EXCEPTION 'Cantidad inválida'; END IF;

    SELECT * INTO v_product
      FROM pos_products
     WHERE id = (v_item->>'product_id')::uuid
       AND account_id = v_account
       FOR UPDATE;

    IF v_product.id IS NULL THEN RAISE EXCEPTION 'Producto no encontrado'; END IF;
    IF (v_product.stock - COALESCE(v_product.reserved_stock, 0)) < v_qty THEN
      RAISE EXCEPTION 'Stock insuficiente de % (disponible %)',
        v_product.name,
        GREATEST(v_product.stock - COALESCE(v_product.reserved_stock, 0), 0);
    END IF;

    UPDATE pos_products
       SET stock = stock - v_qty, updated_at = NOW()
     WHERE id = v_product.id;

    INSERT INTO pos_inventory_doc_items (
      doc_id, account_id, product_id, quantity, unit_cost_usd, line_total_usd
    ) VALUES (
      v_doc, v_account, v_product.id, -v_qty, v_cost, ROUND(v_qty * v_cost, 2)
    );

    INSERT INTO pos_inventory_movements (
      account_id, product_id, kind, quantity, unit_cost_usd, doc_id, created_by
    ) VALUES (
      v_account, v_product.id, 'return', -v_qty, v_cost, v_doc, v_user
    );

    v_total := v_total + ROUND(v_qty * v_cost, 2);
  END LOOP;

  UPDATE pos_inventory_docs SET total_usd = v_total WHERE id = v_doc;
  RETURN jsonb_build_object('doc_id', v_doc, 'total_usd', v_total);
END;
$$;

CREATE OR REPLACE FUNCTION pos_create_adjustment(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_user UUID := auth.uid();
  v_doc UUID;
  v_type TEXT := COALESCE(p_payload->>'type', 'count');
  v_item JSONB;
  v_product RECORD;
  v_value NUMERIC;
  v_diff NUMERIC;
  v_kind TEXT;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'No autenticado'; END IF;

  SELECT account_id INTO v_account FROM profiles WHERE user_id = v_user LIMIT 1;
  IF v_account IS NULL OR NOT pos_is_member(v_account) THEN
    RAISE EXCEPTION 'No autorizado';
  END IF;

  PERFORM pos_require_for(v_account, 'manage_inventory');

  IF v_type NOT IN ('count', 'loss') THEN
    RAISE EXCEPTION 'Tipo de ajuste inválido';
  END IF;

  IF p_payload->'items' IS NULL OR jsonb_array_length(p_payload->'items') = 0 THEN
    RAISE EXCEPTION 'El ajuste no tiene líneas';
  END IF;

  INSERT INTO pos_inventory_docs (
    account_id, kind, adjustment_type, doc_date, note, created_by
  ) VALUES (
    v_account, 'adjustment', v_type,
    COALESCE((p_payload->>'doc_date')::date, CURRENT_DATE),
    p_payload->>'note',
    v_user
  ) RETURNING id INTO v_doc;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_payload->'items')
  LOOP
    v_value := COALESCE((v_item->>'value')::numeric, 0);
    IF v_value < 0 THEN RAISE EXCEPTION 'Valor inválido'; END IF;

    SELECT * INTO v_product
      FROM pos_products
     WHERE id = (v_item->>'product_id')::uuid
       AND account_id = v_account
       FOR UPDATE;

    IF v_product.id IS NULL THEN RAISE EXCEPTION 'Producto no encontrado'; END IF;
    IF v_product.kind = 'service' THEN
      RAISE EXCEPTION 'Un servicio no lleva inventario';
    END IF;

    IF v_type = 'count' THEN
      IF v_value < COALESCE(v_product.reserved_stock, 0) THEN
        RAISE EXCEPTION 'La existencia contada de % no puede ser menor que lo reservado (%)',
          v_product.name, v_product.reserved_stock;
      END IF;
      v_diff := v_value - v_product.stock;
      IF v_diff = 0 THEN CONTINUE; END IF;
    ELSE
      IF (v_product.stock - COALESCE(v_product.reserved_stock, 0)) < v_value THEN
        RAISE EXCEPTION 'Stock insuficiente de % (disponible %)',
          v_product.name,
          GREATEST(v_product.stock - COALESCE(v_product.reserved_stock, 0), 0);
      END IF;
      v_diff := -v_value;
    END IF;

    UPDATE pos_products
       SET stock = stock + v_diff, updated_at = NOW()
     WHERE id = v_product.id;

    INSERT INTO pos_inventory_doc_items (
      doc_id, account_id, product_id, quantity, unit_cost_usd, line_total_usd
    ) VALUES (
      v_doc, v_account, v_product.id, v_diff,
      v_product.cost_usd, ROUND(ABS(v_diff) * v_product.cost_usd, 2)
    );

    v_kind := CASE WHEN v_type = 'count' THEN 'adjustment' ELSE 'loss' END;

    INSERT INTO pos_inventory_movements (
      account_id, product_id, kind, quantity, unit_cost_usd, doc_id, created_by
    ) VALUES (
      v_account, v_product.id, v_kind, v_diff,
      v_product.cost_usd, v_doc, v_user
    );
  END LOOP;

  RETURN jsonb_build_object('doc_id', v_doc);
END;
$$;

-- ------------------------------------------------------------
-- 3. Permisos y capacidades del POS
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION pos_capability_keys()
RETURNS TEXT[]
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT ARRAY[
    'sell', 'sell_credit', 'apply_discount', 'collect_credit',
    'issue_returns', 'issue_invoices', 'void_sales', 'manage_customers',
    'manage_catalog', 'manage_inventory', 'manage_finance', 'view_reports',
    'manage_shifts', 'manage_settings', 'manage_users', 'view_audit',
    'manage_credit_limits', 'manage_marketplace'
  ]::TEXT[];
$$;

CREATE OR REPLACE FUNCTION pos_capability_label(p_capability TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_capability
    WHEN 'sell' THEN 'Vender'
    WHEN 'sell_credit' THEN 'Vender a crédito'
    WHEN 'apply_discount' THEN 'Aplicar descuentos y recargos'
    WHEN 'collect_credit' THEN 'Cobrar abonos de crédito'
    WHEN 'issue_returns' THEN 'Registrar devoluciones'
    WHEN 'issue_invoices' THEN 'Emitir facturas fiscales'
    WHEN 'void_sales' THEN 'Anular ventas'
    WHEN 'manage_customers' THEN 'Gestionar contactos'
    WHEN 'manage_catalog' THEN 'Gestionar catálogo y precios'
    WHEN 'manage_inventory' THEN 'Gestionar inventario y compras'
    WHEN 'manage_finance' THEN 'Gestionar cuentas y gastos'
    WHEN 'view_reports' THEN 'Ver informes'
    WHEN 'manage_shifts' THEN 'Abrir y cerrar turnos'
    WHEN 'manage_settings' THEN 'Editar ajustes del negocio'
    WHEN 'manage_users' THEN 'Administrar usuarios y permisos'
    WHEN 'view_audit' THEN 'Ver la bitácora'
    WHEN 'manage_credit_limits' THEN 'Asignar límites de crédito'
    WHEN 'manage_marketplace' THEN 'Gestionar marketplace'
    ELSE NULL
  END;
$$;

-- Defaults por rol. seller solo puede vender en mostrador; no hereda
-- catálogo, inventario, clientes, crédito, turnos ni CRM.
CREATE OR REPLACE FUNCTION pos_default_permission(
  p_role TEXT,
  p_capability TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_role IN ('owner', 'admin') THEN
      p_capability = ANY (pos_capability_keys())
    WHEN p_role IN ('agent', 'supervisor') THEN
      p_capability = ANY (ARRAY[
        'sell',
        'sell_credit',
        'apply_discount',
        'collect_credit',
        'issue_returns',
        'issue_invoices',
        'manage_customers',
        'manage_catalog',
        'manage_inventory',
        'manage_finance',
        'view_reports',
        'manage_shifts'
      ]::TEXT[])
    WHEN p_role = 'seller' THEN
      p_capability = 'sell'
    WHEN p_role = 'viewer' THEN
      p_capability = ANY (ARRAY['view_reports']::TEXT[])
    ELSE FALSE
  END;
$$;

GRANT EXECUTE ON FUNCTION pos_capability_keys() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION pos_capability_label(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION pos_default_permission(TEXT, TEXT) TO authenticated, service_role;

-- ------------------------------------------------------------
-- 4. RPC de stock reservado (marketplace -> POS)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION pos_reserve_stock(
  p_product_id UUID,
  p_quantity NUMERIC
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user UUID := auth.uid();
  v_account UUID;
  v_product RECORD;
  v_available NUMERIC;
  v_reserved NUMERIC;
BEGIN
  IF p_product_id IS NULL THEN
    RAISE EXCEPTION 'Producto no encontrado';
  END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'La cantidad a reservar debe ser mayor que cero';
  END IF;

  IF v_user IS NOT NULL THEN
    SELECT account_id INTO v_account
      FROM profiles WHERE user_id = v_user LIMIT 1;
    IF v_account IS NULL OR NOT pos_is_member(v_account) THEN
      RAISE EXCEPTION 'No autorizado';
    END IF;
    IF NOT (pos_can_for(v_account, 'manage_inventory')
            OR pos_can_for(v_account, 'manage_marketplace')) THEN
      RAISE EXCEPTION 'No tienes permiso para: Gestionar inventario y compras';
    END IF;
  END IF;

  SELECT * INTO v_product
    FROM pos_products
   WHERE id = p_product_id
     AND (v_account IS NULL OR account_id = v_account)
   FOR UPDATE;

  IF v_product.id IS NULL THEN
    RAISE EXCEPTION 'Producto no encontrado';
  END IF;
  IF v_product.kind <> 'product' THEN
    RAISE EXCEPTION 'Solo los productos llevan inventario';
  END IF;

  v_available := v_product.stock - COALESCE(v_product.reserved_stock, 0);
  IF v_available < p_quantity THEN
    RAISE EXCEPTION 'Stock insuficiente de % (disponible %)',
      v_product.name, GREATEST(v_available, 0);
  END IF;

  v_reserved := COALESCE(v_product.reserved_stock, 0) + p_quantity;

  UPDATE pos_products
     SET reserved_stock = v_reserved,
         updated_at = NOW()
   WHERE id = v_product.id;

  RETURN jsonb_build_object(
    'product_id', v_product.id,
    'quantity', p_quantity,
    'stock', v_product.stock,
    'reserved_stock', v_reserved,
    'available', v_product.stock - v_reserved
  );
END;
$$;

CREATE OR REPLACE FUNCTION pos_release_reserved_stock(
  p_product_id UUID,
  p_quantity NUMERIC
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user UUID := auth.uid();
  v_account UUID;
  v_product RECORD;
  v_reserved NUMERIC;
  v_new_reserved NUMERIC;
BEGIN
  IF p_product_id IS NULL THEN
    RAISE EXCEPTION 'Producto no encontrado';
  END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'La cantidad a liberar debe ser mayor que cero';
  END IF;

  IF v_user IS NOT NULL THEN
    SELECT account_id INTO v_account
      FROM profiles WHERE user_id = v_user LIMIT 1;
    IF v_account IS NULL OR NOT pos_is_member(v_account) THEN
      RAISE EXCEPTION 'No autorizado';
    END IF;
    IF NOT (pos_can_for(v_account, 'manage_inventory')
            OR pos_can_for(v_account, 'manage_marketplace')) THEN
      RAISE EXCEPTION 'No tienes permiso para: Gestionar inventario y compras';
    END IF;
  END IF;

  SELECT * INTO v_product
    FROM pos_products
   WHERE id = p_product_id
     AND (v_account IS NULL OR account_id = v_account)
   FOR UPDATE;

  IF v_product.id IS NULL THEN
    RAISE EXCEPTION 'Producto no encontrado';
  END IF;
  IF v_product.kind <> 'product' THEN
    RAISE EXCEPTION 'Solo los productos llevan inventario';
  END IF;

  v_reserved := COALESCE(v_product.reserved_stock, 0);
  IF v_reserved < p_quantity THEN
    RAISE EXCEPTION 'No hay stock reservado suficiente de % (reservado %)',
      v_product.name, v_reserved;
  END IF;

  v_new_reserved := v_reserved - p_quantity;

  UPDATE pos_products
     SET reserved_stock = v_new_reserved,
         updated_at = NOW()
   WHERE id = v_product.id;

  RETURN jsonb_build_object(
    'product_id', v_product.id,
    'quantity', p_quantity,
    'stock', v_product.stock,
    'reserved_stock', v_new_reserved,
    'available', v_product.stock - v_new_reserved
  );
END;
$$;

CREATE OR REPLACE FUNCTION pos_dispatch_reserved_stock(
  p_product_id UUID,
  p_quantity NUMERIC,
  p_sale_id UUID DEFAULT NULL,
  p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user UUID := auth.uid();
  v_account UUID;
  v_product RECORD;
  v_reserved NUMERIC;
  v_new_reserved NUMERIC;
  v_new_stock NUMERIC;
BEGIN
  IF p_product_id IS NULL THEN
    RAISE EXCEPTION 'Producto no encontrado';
  END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'La cantidad a despachar debe ser mayor que cero';
  END IF;

  IF v_user IS NOT NULL THEN
    SELECT account_id INTO v_account
      FROM profiles WHERE user_id = v_user LIMIT 1;
    IF v_account IS NULL OR NOT pos_is_member(v_account) THEN
      RAISE EXCEPTION 'No autorizado';
    END IF;
    IF NOT (pos_can_for(v_account, 'manage_inventory')
            OR pos_can_for(v_account, 'manage_marketplace')) THEN
      RAISE EXCEPTION 'No tienes permiso para: Gestionar inventario y compras';
    END IF;
  END IF;

  SELECT * INTO v_product
    FROM pos_products
   WHERE id = p_product_id
     AND (v_account IS NULL OR account_id = v_account)
   FOR UPDATE;

  IF v_product.id IS NULL THEN
    RAISE EXCEPTION 'Producto no encontrado';
  END IF;
  IF v_product.kind <> 'product' THEN
    RAISE EXCEPTION 'Solo los productos llevan inventario';
  END IF;

  v_reserved := COALESCE(v_product.reserved_stock, 0);
  IF v_reserved < p_quantity THEN
    RAISE EXCEPTION 'No hay stock reservado suficiente de % (reservado %)',
      v_product.name, v_reserved;
  END IF;
  IF v_product.stock < p_quantity THEN
    RAISE EXCEPTION 'Stock físico insuficiente de % (stock %)',
      v_product.name, v_product.stock;
  END IF;

  IF p_sale_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pos_sales
     WHERE id = p_sale_id AND account_id = v_product.account_id
  ) THEN
    RAISE EXCEPTION 'Venta no encontrada';
  END IF;

  v_new_stock := v_product.stock - p_quantity;
  v_new_reserved := v_reserved - p_quantity;

  UPDATE pos_products
     SET stock = v_new_stock,
         reserved_stock = v_new_reserved,
         updated_at = NOW()
   WHERE id = v_product.id;

  INSERT INTO pos_inventory_movements (
    account_id, product_id, kind, quantity, unit_cost_usd, note, sale_id, created_by
  ) VALUES (
    v_product.account_id, v_product.id, 'sale', -p_quantity,
    v_product.cost_usd,
    COALESCE(p_note, 'Despacho de reserva marketplace'),
    p_sale_id, v_user
  );

  RETURN jsonb_build_object(
    'product_id', v_product.id,
    'quantity', p_quantity,
    'stock', v_new_stock,
    'reserved_stock', v_new_reserved,
    'available', v_new_stock - v_new_reserved
  );
END;
$$;

REVOKE ALL ON FUNCTION pos_reserve_stock(UUID, NUMERIC) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION pos_release_reserved_stock(UUID, NUMERIC) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION pos_dispatch_reserved_stock(UUID, NUMERIC, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION pos_reserve_stock(UUID, NUMERIC) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION pos_release_reserved_stock(UUID, NUMERIC) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION pos_dispatch_reserved_stock(UUID, NUMERIC, UUID, TEXT) TO authenticated, service_role;

-- ------------------------------------------------------------
-- 5. Metadatos de venta (lista de precios, canal, vuelto)
--    El seller no puede hacer UPDATE directo a pos_sales.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION pos_sale_attach_meta(
  p_sale_id UUID,
  p_price_list_id UUID DEFAULT NULL,
  p_sale_channel_id UUID DEFAULT NULL,
  p_change_usd NUMERIC DEFAULT NULL,
  p_change_bs NUMERIC DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user UUID := auth.uid();
  v_account UUID;
  v_role TEXT;
  v_sale RECORD;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;
  IF p_sale_id IS NULL THEN
    RAISE EXCEPTION 'Venta no encontrada';
  END IF;

  SELECT account_id, account_role::text INTO v_account, v_role
    FROM profiles WHERE user_id = v_user LIMIT 1;
  IF v_account IS NULL OR NOT pos_is_member(v_account) THEN
    RAISE EXCEPTION 'No autorizado';
  END IF;
  PERFORM pos_require_for(v_account, 'sell');

  IF p_change_usd IS NOT NULL AND p_change_usd < 0 THEN
    RAISE EXCEPTION 'El vuelto en dólares no puede ser negativo';
  END IF;
  IF p_change_bs IS NOT NULL AND p_change_bs < 0 THEN
    RAISE EXCEPTION 'El vuelto en bolívares no puede ser negativo';
  END IF;

  SELECT * INTO v_sale
    FROM pos_sales
   WHERE id = p_sale_id AND account_id = v_account
   FOR UPDATE;
  IF v_sale.id IS NULL THEN
    RAISE EXCEPTION 'Venta no encontrada';
  END IF;
  IF v_role = 'seller' AND v_sale.user_id IS DISTINCT FROM v_user THEN
    RAISE EXCEPTION 'No autorizado';
  END IF;

  IF p_price_list_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pos_price_lists
     WHERE id = p_price_list_id AND account_id = v_account
  ) THEN
    RAISE EXCEPTION 'Lista de precios no válida';
  END IF;
  IF p_sale_channel_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pos_sale_channels
     WHERE id = p_sale_channel_id AND account_id = v_account
  ) THEN
    RAISE EXCEPTION 'Canal de venta no válido';
  END IF;

  UPDATE pos_sales
     SET price_list_id = COALESCE(p_price_list_id, price_list_id),
         sale_channel_id = COALESCE(p_sale_channel_id, sale_channel_id),
         change_usd = COALESCE(p_change_usd, change_usd, 0),
         change_bs = COALESCE(p_change_bs, change_bs, 0)
   WHERE id = v_sale.id;

  RETURN jsonb_build_object('sale_id', v_sale.id);
END;
$$;

REVOKE ALL ON FUNCTION pos_sale_attach_meta(UUID, UUID, UUID, NUMERIC, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION pos_sale_attach_meta(UUID, UUID, UUID, NUMERIC, NUMERIC) TO authenticated, service_role;

-- ------------------------------------------------------------
-- 6. Catálogo seguro para el rol seller
--    Devuelve solo lo necesario para vender y nunca costos.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION pos_seller_bootstrap()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_user UUID := auth.uid();
  v_account UUID;
  v_products JSONB;
  v_accounts JSONB;
  v_customers JSONB;
  v_surcharges JSONB;
  v_price_lists JSONB;
  v_product_prices JSONB;
  v_sale_channels JSONB;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;
  SELECT account_id INTO v_account
    FROM profiles WHERE user_id = v_user LIMIT 1;
  IF v_account IS NULL OR NOT pos_is_member(v_account) THEN
    RAISE EXCEPTION 'No autorizado';
  END IF;
  IF NOT pos_can_for(v_account, 'sell') THEN
    RAISE EXCEPTION 'No tienes permiso para: Vender';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', p.id, 'name', p.name, 'sku', p.sku, 'barcode', p.barcode,
      'kind', p.kind, 'unit', p.unit, 'price_usd', p.price_usd,
      'stock', GREATEST(p.stock - COALESCE(p.reserved_stock, 0), 0),
      'taxable', p.taxable, 'is_parent', p.is_parent
    ) ORDER BY p.name), '[]'::jsonb)
    INTO v_products
    FROM pos_products p
   WHERE p.account_id = v_account
     AND p.active
     AND p.kind <> 'supply'
     AND p.is_parent = FALSE;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', a.id, 'name', a.name, 'currency', a.currency
    ) ORDER BY a.name), '[]'::jsonb)
    INTO v_accounts
    FROM pos_accounts a
   WHERE a.account_id = v_account AND a.active;

  IF pos_can_for(v_account, 'manage_customers')
     OR pos_can_for(v_account, 'sell_credit') THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', c.id, 'name', c.name, 'document', c.document,
        'credit_limit_usd', c.credit_limit_usd
      ) ORDER BY c.name), '[]'::jsonb)
      INTO v_customers
      FROM pos_customers c
     WHERE c.account_id = v_account AND c.active;
  ELSE
    v_customers := '[]'::jsonb;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', s.id, 'name', s.name, 'kind', s.kind, 'value', s.value
    ) ORDER BY s.name), '[]'::jsonb)
    INTO v_surcharges
    FROM pos_surcharges s
   WHERE s.account_id = v_account AND s.active AND s.charge_customer;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', l.id, 'name', l.name, 'is_default', l.is_default
    ) ORDER BY l.is_default DESC, l.name), '[]'::jsonb)
    INTO v_price_lists
    FROM pos_price_lists l
   WHERE l.account_id = v_account AND l.active;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'product_id', pp.product_id, 'price_list_id', pp.price_list_id,
      'price_usd', pp.price_usd
    )), '[]'::jsonb)
    INTO v_product_prices
    FROM pos_product_prices pp
   WHERE pp.account_id = v_account;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', ch.id, 'name', ch.name, 'is_default', ch.is_default
    ) ORDER BY ch.is_default DESC, ch.name), '[]'::jsonb)
    INTO v_sale_channels
    FROM pos_sale_channels ch
   WHERE ch.account_id = v_account AND ch.active;

  RETURN jsonb_build_object(
    'products', v_products,
    'accounts', v_accounts,
    'customers', v_customers,
    'surcharges', v_surcharges,
    'price_lists', v_price_lists,
    'product_prices', v_product_prices,
    'sale_channels', v_sale_channels
  );
END;
$$;

REVOKE ALL ON FUNCTION pos_seller_bootstrap() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION pos_seller_bootstrap() TO authenticated, service_role;

-- ------------------------------------------------------------
-- 7. La tasa de cambio es legible por quien vende
-- ------------------------------------------------------------
DROP POLICY IF EXISTS exchange_rates_select_pos_sell ON exchange_rates;
CREATE POLICY exchange_rates_select_pos_sell ON exchange_rates
  FOR SELECT USING (pos_can_for(account_id, 'sell'));


NOTIFY pgrst, 'reload schema';
