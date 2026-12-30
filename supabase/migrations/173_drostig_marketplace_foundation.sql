-- ============================================================
-- 173_drostig_marketplace_foundation.sql — Fase 1 Drostig
--
-- Esquema base del marketplace separado del POS (mkt_*):
--   * mkt_stores + documentos KYC de la tienda.
--   * mkt_listings con public_price_usd = base_price_usd * 1.04
--     y doble llave de publicación (tienda + Admin).
--   * Compatibilidad de motos normalizada.
--   * Reservas con SLA de 15 minutos (sin cancelación automática).
--   * RPCs de tienda, catálogo público sin datos del proveedor,
--     importación Drostig y RPCs de servicio (Admin).
--
-- La llave de Admin (is_published_admin) NO se puede cambiar desde
-- una sesión autenticada: solo el RPC de servicio con auth.uid() NULL.
-- La tienda nunca recibe datos del cliente final ni precio final:
-- mkt_reservations ni siquiera almacena esos datos.
--
-- Requiere: 170 (seller), 171 (reserved_stock / pos_is_member),
-- pos_can_for con manage_marketplace. Idempotente.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Utilidades
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION mkt_hash_pin(p_pin TEXT)
RETURNS TEXT
LANGUAGE plpgsql
VOLATILE
SET search_path = public
AS $$
DECLARE
  v_clean TEXT := btrim(COALESCE(p_pin, ''));
  v_salt TEXT := replace(gen_random_uuid()::text, '-', '');
BEGIN
  IF v_clean = '' THEN
    RETURN NULL;
  END IF;
  RETURN 'sha256$' || v_salt || '$' ||
    encode(sha256(convert_to(v_clean || ':' || v_salt, 'UTF8')), 'hex');
END;
$$;

REVOKE ALL ON FUNCTION mkt_hash_pin(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION mkt_hash_pin(TEXT) TO service_role;

CREATE OR REPLACE FUNCTION mkt_touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

-- ------------------------------------------------------------
-- 2. Tiendas y KYC
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS mkt_stores (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL CHECK (length(btrim(display_name)) >= 2),
  legal_name TEXT,
  rif TEXT,
  representative_name TEXT,
  representative_document TEXT,
  private_phone TEXT,
  pickup_address TEXT,
  pickup_zone TEXT,
  kyc_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (kyc_status IN ('pending', 'submitted', 'verified', 'rejected')),
  kyc_reviewed_at TIMESTAMPTZ,
  kyc_reviewed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mkt_stores_account ON mkt_stores(account_id);

CREATE TABLE IF NOT EXISTS mkt_store_kyc_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  store_id UUID NOT NULL REFERENCES mkt_stores(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN (
    'rif', 'representative_id', 'storefront_photo', 'counter_photo', 'other'
  )),
  storage_path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  uploaded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  reviewed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mkt_store_kyc_store
  ON mkt_store_kyc_documents(store_id, kind);

-- ------------------------------------------------------------
-- 3. Listings y compatibilidad de motos
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS mkt_listings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  store_id UUID NOT NULL REFERENCES mkt_stores(id) ON DELETE CASCADE,
  pos_product_id UUID NOT NULL REFERENCES pos_products(id) ON DELETE CASCADE,
  sku TEXT,
  name TEXT NOT NULL CHECK (length(btrim(name)) >= 2),
  synonyms TEXT,
  shelf_location TEXT,
  is_electrical BOOLEAN NOT NULL DEFAULT FALSE,
  base_price_usd NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (base_price_usd >= 0),
  public_price_usd NUMERIC(14,2)
    GENERATED ALWAYS AS (ROUND(base_price_usd * 1.04, 2)) STORED,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_published_store BOOLEAN NOT NULL DEFAULT FALSE,
  is_published_admin BOOLEAN NOT NULL DEFAULT FALSE,
  published_at TIMESTAMPTZ,
  published_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT mkt_listings_store_product_key UNIQUE (store_id, pos_product_id)
);

CREATE INDEX IF NOT EXISTS idx_mkt_listings_account
  ON mkt_listings(account_id, is_active);
CREATE INDEX IF NOT EXISTS idx_mkt_listings_product
  ON mkt_listings(pos_product_id);
CREATE INDEX IF NOT EXISTS idx_mkt_listings_public
  ON mkt_listings(is_active, is_published_store, is_published_admin);

CREATE TABLE IF NOT EXISTS mkt_listing_compatibilities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  listing_id UUID NOT NULL REFERENCES mkt_listings(id) ON DELETE CASCADE,
  brand TEXT NOT NULL CHECK (length(btrim(brand)) >= 1),
  model TEXT,
  year_from INTEGER CHECK (year_from IS NULL OR year_from BETWEEN 1950 AND 2100),
  year_to INTEGER CHECK (year_to IS NULL OR year_to BETWEEN 1950 AND 2100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT mkt_compat_year_range_check
    CHECK (year_from IS NULL OR year_to IS NULL OR year_to >= year_from)
);

CREATE INDEX IF NOT EXISTS idx_mkt_compat_listing
  ON mkt_listing_compatibilities(listing_id);
CREATE INDEX IF NOT EXISTS idx_mkt_compat_vehicle
  ON mkt_listing_compatibilities(lower(brand), lower(model));
CREATE INDEX IF NOT EXISTS idx_mkt_compat_account
  ON mkt_listing_compatibilities(account_id);

-- ------------------------------------------------------------
-- 4. Reservas de stock (SLA 15 min, sin cancelación automática)
--
-- No guarda nombre/teléfono/dirección del cliente, precio final ni
-- factura: la tienda no tiene esos datos ni por consulta directa.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS mkt_reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  store_id UUID NOT NULL REFERENCES mkt_stores(id) ON DELETE CASCADE,
  listing_id UUID NOT NULL REFERENCES mkt_listings(id) ON DELETE RESTRICT,
  pos_product_id UUID NOT NULL REFERENCES pos_products(id) ON DELETE RESTRICT,
  sub_order_id UUID NOT NULL,
  quantity NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
  base_unit_price_usd NUMERIC(14,2) NOT NULL CHECK (base_unit_price_usd >= 0),
  base_total_usd NUMERIC(14,2)
    GENERATED ALWAYS AS (ROUND(quantity * base_unit_price_usd, 2)) STORED,
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'RESERVED', 'OUT_OF_STOCK', 'CANCELLED', 'DISPATCHED')),
  pin_1_hash TEXT,
  pin_1_used_at TIMESTAMPTZ,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sla_deadline TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '15 minutes'),
  responded_at TIMESTAMPTZ,
  responded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  reserved_at TIMESTAMPTZ,
  released_at TIMESTAMPTZ,
  dispatched_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  resolution TEXT CHECK (resolution IS NULL OR resolution IN ('REFUND', 'STORE_CREDIT', 'OTHER')),
  admin_alerted_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT mkt_reservations_suborder_listing_key UNIQUE (sub_order_id, listing_id)
);

CREATE INDEX IF NOT EXISTS idx_mkt_reservations_account_status
  ON mkt_reservations(account_id, status, sla_deadline);
CREATE INDEX IF NOT EXISTS idx_mkt_reservations_store
  ON mkt_reservations(store_id, status);
CREATE INDEX IF NOT EXISTS idx_mkt_reservations_product
  ON mkt_reservations(pos_product_id);
CREATE INDEX IF NOT EXISTS idx_mkt_reservations_sla
  ON mkt_reservations(sla_deadline)
  WHERE status = 'PENDING' AND admin_alerted_at IS NULL;

-- ------------------------------------------------------------
-- 5. Bitácora de aprobación/rechazo de Admin
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS mkt_admin_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  listing_id UUID NOT NULL REFERENCES mkt_listings(id) ON DELETE CASCADE,
  reviewer_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected')),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mkt_admin_reviews_listing
  ON mkt_admin_reviews(listing_id, created_at DESC);

-- ------------------------------------------------------------
-- 6. Triggers de integridad, doble llave y auditoría
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION mkt_guard_listing_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.account_id IS DISTINCT FROM OLD.account_id THEN
      RAISE EXCEPTION 'El negocio del listing no se puede cambiar';
    END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM mkt_stores s
     WHERE s.id = NEW.store_id AND s.account_id = NEW.account_id
  ) THEN
    RAISE EXCEPTION 'La tienda no pertenece al negocio del listing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pos_products p
     WHERE p.id = NEW.pos_product_id AND p.account_id = NEW.account_id
  ) THEN
    RAISE EXCEPTION 'El producto no pertenece al negocio del listing';
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.created_by := COALESCE(NEW.created_by, auth.uid());
  END IF;
  NEW.updated_by := COALESCE(auth.uid(), NEW.updated_by);
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

-- La tienda puede activar/desactivar su lado (is_active,
-- is_published_store) pero nunca la llave de Admin. Solo una llamada
-- sin JWT (service_role / RPC de servicio) puede tocar la llave.
CREATE OR REPLACE FUNCTION mkt_guard_listing_admin_publish()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.is_published_admin := FALSE;
    NEW.published_at := NULL;
    NEW.published_by := NULL;
  ELSIF NEW.is_published_admin IS DISTINCT FROM OLD.is_published_admin
     OR NEW.published_at IS DISTINCT FROM OLD.published_at
     OR NEW.published_by IS DISTINCT FROM OLD.published_by THEN
    RAISE EXCEPTION 'Solo el RPC de servicio puede cambiar la publicación de Admin'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION mkt_guard_compat_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
BEGIN
  SELECT account_id INTO v_account
    FROM mkt_listings WHERE id = NEW.listing_id;

  IF v_account IS NULL OR v_account <> NEW.account_id THEN
    RAISE EXCEPTION 'La compatibilidad no pertenece al listing';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION mkt_guard_store_documents()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM mkt_stores s
     WHERE s.id = NEW.store_id AND s.account_id = NEW.account_id
  ) THEN
    RAISE EXCEPTION 'El documento no pertenece a la tienda';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS mkt_listings_integrity ON mkt_listings;
CREATE TRIGGER mkt_listings_integrity
  BEFORE INSERT OR UPDATE ON mkt_listings
  FOR EACH ROW EXECUTE FUNCTION mkt_guard_listing_integrity();

DROP TRIGGER IF EXISTS mkt_listings_admin_publish ON mkt_listings;
CREATE TRIGGER mkt_listings_admin_publish
  BEFORE INSERT OR UPDATE ON mkt_listings
  FOR EACH ROW EXECUTE FUNCTION mkt_guard_listing_admin_publish();

DROP TRIGGER IF EXISTS mkt_listings_touch ON mkt_listings;
CREATE TRIGGER mkt_listings_touch
  BEFORE UPDATE ON mkt_listings
  FOR EACH ROW EXECUTE FUNCTION mkt_touch_updated_at();

DROP TRIGGER IF EXISTS mkt_stores_touch ON mkt_stores;
CREATE TRIGGER mkt_stores_touch
  BEFORE UPDATE ON mkt_stores
  FOR EACH ROW EXECUTE FUNCTION mkt_touch_updated_at();

DROP TRIGGER IF EXISTS mkt_reservations_touch ON mkt_reservations;
CREATE TRIGGER mkt_reservations_touch
  BEFORE UPDATE ON mkt_reservations
  FOR EACH ROW EXECUTE FUNCTION mkt_touch_updated_at();

DROP TRIGGER IF EXISTS mkt_compat_integrity ON mkt_listing_compatibilities;
CREATE TRIGGER mkt_compat_integrity
  BEFORE INSERT OR UPDATE ON mkt_listing_compatibilities
  FOR EACH ROW EXECUTE FUNCTION mkt_guard_compat_integrity();

DROP TRIGGER IF EXISTS mkt_store_documents_integrity ON mkt_store_kyc_documents;
CREATE TRIGGER mkt_store_documents_integrity
  BEFORE INSERT OR UPDATE ON mkt_store_kyc_documents
  FOR EACH ROW EXECUTE FUNCTION mkt_guard_store_documents();

-- Auditoría genérica (041/066). Todas las tablas tienen account_id e id.
DROP TRIGGER IF EXISTS audit_mkt_stores ON mkt_stores;
CREATE TRIGGER audit_mkt_stores
  AFTER INSERT OR UPDATE OR DELETE ON mkt_stores
  FOR EACH ROW EXECUTE FUNCTION public.audit_row();

DROP TRIGGER IF EXISTS audit_mkt_store_kyc_documents ON mkt_store_kyc_documents;
CREATE TRIGGER audit_mkt_store_kyc_documents
  AFTER INSERT OR UPDATE OR DELETE ON mkt_store_kyc_documents
  FOR EACH ROW EXECUTE FUNCTION public.audit_row();

DROP TRIGGER IF EXISTS audit_mkt_listings ON mkt_listings;
CREATE TRIGGER audit_mkt_listings
  AFTER INSERT OR UPDATE OR DELETE ON mkt_listings
  FOR EACH ROW EXECUTE FUNCTION public.audit_row();

DROP TRIGGER IF EXISTS audit_mkt_listing_compatibilities ON mkt_listing_compatibilities;
CREATE TRIGGER audit_mkt_listing_compatibilities
  AFTER INSERT OR UPDATE OR DELETE ON mkt_listing_compatibilities
  FOR EACH ROW EXECUTE FUNCTION public.audit_row();

DROP TRIGGER IF EXISTS audit_mkt_reservations ON mkt_reservations;
CREATE TRIGGER audit_mkt_reservations
  AFTER INSERT OR UPDATE OR DELETE ON mkt_reservations
  FOR EACH ROW EXECUTE FUNCTION public.audit_row();

DROP TRIGGER IF EXISTS audit_mkt_admin_reviews ON mkt_admin_reviews;
CREATE TRIGGER audit_mkt_admin_reviews
  AFTER INSERT OR UPDATE OR DELETE ON mkt_admin_reviews
  FOR EACH ROW EXECUTE FUNCTION public.audit_row();

-- ------------------------------------------------------------
-- 7. RLS: solo owner/admin de la tienda (manage_marketplace)
--    y lectura de reservas. Sin políticas de escritura directa en
--    reservas ni en la bitácora de Admin.
-- ------------------------------------------------------------
ALTER TABLE mkt_stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE mkt_store_kyc_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE mkt_listings ENABLE ROW LEVEL SECURITY;
ALTER TABLE mkt_listing_compatibilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE mkt_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE mkt_admin_reviews ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS mkt_stores_select ON mkt_stores;
DROP POLICY IF EXISTS mkt_stores_insert ON mkt_stores;
DROP POLICY IF EXISTS mkt_stores_update ON mkt_stores;
DROP POLICY IF EXISTS mkt_stores_delete ON mkt_stores;
CREATE POLICY mkt_stores_select ON mkt_stores
  FOR SELECT USING (pos_can_for(account_id, 'manage_marketplace'));
CREATE POLICY mkt_stores_insert ON mkt_stores
  FOR INSERT WITH CHECK (pos_can_for(account_id, 'manage_marketplace'));
CREATE POLICY mkt_stores_update ON mkt_stores
  FOR UPDATE USING (pos_can_for(account_id, 'manage_marketplace'))
  WITH CHECK (pos_can_for(account_id, 'manage_marketplace'));
CREATE POLICY mkt_stores_delete ON mkt_stores
  FOR DELETE USING (pos_can_for(account_id, 'manage_marketplace'));

DROP POLICY IF EXISTS mkt_store_kyc_select ON mkt_store_kyc_documents;
DROP POLICY IF EXISTS mkt_store_kyc_insert ON mkt_store_kyc_documents;
DROP POLICY IF EXISTS mkt_store_kyc_update ON mkt_store_kyc_documents;
DROP POLICY IF EXISTS mkt_store_kyc_delete ON mkt_store_kyc_documents;
CREATE POLICY mkt_store_kyc_select ON mkt_store_kyc_documents
  FOR SELECT USING (pos_can_for(account_id, 'manage_marketplace'));
CREATE POLICY mkt_store_kyc_insert ON mkt_store_kyc_documents
  FOR INSERT WITH CHECK (pos_can_for(account_id, 'manage_marketplace'));
CREATE POLICY mkt_store_kyc_update ON mkt_store_kyc_documents
  FOR UPDATE USING (pos_can_for(account_id, 'manage_marketplace'))
  WITH CHECK (pos_can_for(account_id, 'manage_marketplace'));
CREATE POLICY mkt_store_kyc_delete ON mkt_store_kyc_documents
  FOR DELETE USING (pos_can_for(account_id, 'manage_marketplace'));

DROP POLICY IF EXISTS mkt_listings_select ON mkt_listings;
DROP POLICY IF EXISTS mkt_listings_insert ON mkt_listings;
DROP POLICY IF EXISTS mkt_listings_update ON mkt_listings;
DROP POLICY IF EXISTS mkt_listings_delete ON mkt_listings;
CREATE POLICY mkt_listings_select ON mkt_listings
  FOR SELECT USING (pos_can_for(account_id, 'manage_marketplace'));
CREATE POLICY mkt_listings_insert ON mkt_listings
  FOR INSERT WITH CHECK (pos_can_for(account_id, 'manage_marketplace'));
CREATE POLICY mkt_listings_update ON mkt_listings
  FOR UPDATE USING (pos_can_for(account_id, 'manage_marketplace'))
  WITH CHECK (pos_can_for(account_id, 'manage_marketplace'));
CREATE POLICY mkt_listings_delete ON mkt_listings
  FOR DELETE USING (pos_can_for(account_id, 'manage_marketplace'));

DROP POLICY IF EXISTS mkt_compat_select ON mkt_listing_compatibilities;
DROP POLICY IF EXISTS mkt_compat_insert ON mkt_listing_compatibilities;
DROP POLICY IF EXISTS mkt_compat_update ON mkt_listing_compatibilities;
DROP POLICY IF EXISTS mkt_compat_delete ON mkt_listing_compatibilities;
CREATE POLICY mkt_compat_select ON mkt_listing_compatibilities
  FOR SELECT USING (pos_can_for(account_id, 'manage_marketplace'));
CREATE POLICY mkt_compat_insert ON mkt_listing_compatibilities
  FOR INSERT WITH CHECK (pos_can_for(account_id, 'manage_marketplace'));
CREATE POLICY mkt_compat_update ON mkt_listing_compatibilities
  FOR UPDATE USING (pos_can_for(account_id, 'manage_marketplace'))
  WITH CHECK (pos_can_for(account_id, 'manage_marketplace'));
CREATE POLICY mkt_compat_delete ON mkt_listing_compatibilities
  FOR DELETE USING (pos_can_for(account_id, 'manage_marketplace'));

DROP POLICY IF EXISTS mkt_reservations_select ON mkt_reservations;
CREATE POLICY mkt_reservations_select ON mkt_reservations
  FOR SELECT USING (pos_can_for(account_id, 'manage_marketplace'));

DROP POLICY IF EXISTS mkt_admin_reviews_select ON mkt_admin_reviews;
CREATE POLICY mkt_admin_reviews_select ON mkt_admin_reviews
  FOR SELECT USING (pos_can_for(account_id, 'manage_marketplace'));

-- ------------------------------------------------------------
-- 8. Permisos de tablas
-- ------------------------------------------------------------
REVOKE ALL ON TABLE
  public.mkt_stores,
  public.mkt_store_kyc_documents,
  public.mkt_listings,
  public.mkt_listing_compatibilities,
  public.mkt_reservations,
  public.mkt_admin_reviews
FROM PUBLIC, anon;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.mkt_stores,
  public.mkt_store_kyc_documents,
  public.mkt_listings,
  public.mkt_listing_compatibilities
TO authenticated;

GRANT SELECT ON TABLE
  public.mkt_reservations,
  public.mkt_admin_reviews
TO authenticated;

GRANT ALL ON TABLE
  public.mkt_stores,
  public.mkt_store_kyc_documents,
  public.mkt_listings,
  public.mkt_listing_compatibilities,
  public.mkt_reservations,
  public.mkt_admin_reviews
TO service_role;

-- ------------------------------------------------------------
-- 9. RPC de tienda: bandeja de reservas y listings
--    Solo devuelve datos permitidos a la tienda: ítems, cantidades,
--    monto base, estado, SLA y si PIN 1 está configurado. No existe
--    ningún campo de cliente, precio final ni factura en las tablas
--    consultadas.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION mkt_store_dashboard()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_user UUID := auth.uid();
  v_account UUID;
  v_store JSONB;
  v_listings JSONB;
  v_reservations JSONB;
  v_summary JSONB;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  SELECT account_id INTO v_account
    FROM profiles WHERE user_id = v_user LIMIT 1;
  IF v_account IS NULL OR NOT pos_is_member(v_account) THEN
    RAISE EXCEPTION 'No autorizado';
  END IF;
  PERFORM pos_require_for(v_account, 'manage_marketplace');

  SELECT jsonb_build_object(
      'id', s.id,
      'display_name', s.display_name,
      'rif', s.rif,
      'kyc_status', s.kyc_status,
      'pickup_zone', s.pickup_zone,
      'pickup_address', s.pickup_address,
      'is_active', s.is_active
    )
    INTO v_store
    FROM mkt_stores s
   WHERE s.account_id = v_account
   LIMIT 1;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', l.id,
      'pos_product_id', l.pos_product_id,
      'sku', l.sku,
      'name', l.name,
      'synonyms', l.synonyms,
      'shelf_location', l.shelf_location,
      'is_electrical', l.is_electrical,
      'base_price_usd', l.base_price_usd,
      'public_price_usd', l.public_price_usd,
      'is_active', l.is_active,
      'is_published_store', l.is_published_store,
      'is_published_admin', l.is_published_admin,
      'published_at', l.published_at,
      'starter_stock', p.stock,
      'reserved_stock', COALESCE(p.reserved_stock, 0),
      'available_stock', GREATEST(p.stock - COALESCE(p.reserved_stock, 0), 0),
      'product_active', p.active,
      'compatibilities', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'brand', c.brand,
          'model', c.model,
          'year_from', c.year_from,
          'year_to', c.year_to
        ) ORDER BY c.brand, c.model, c.year_from)
        FROM mkt_listing_compatibilities c
        WHERE c.listing_id = l.id
      ), '[]'::jsonb)
    ) ORDER BY l.name), '[]'::jsonb)
    INTO v_listings
    FROM mkt_listings l
    JOIN pos_products p ON p.id = l.pos_product_id
   WHERE l.account_id = v_account;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', r.id,
      'sub_order_id', r.sub_order_id,
      'listing_id', r.listing_id,
      'sku', l.sku,
      'name', l.name,
      'quantity', r.quantity,
      'base_unit_price_usd', r.base_unit_price_usd,
      'base_total_usd', r.base_total_usd,
      'status', r.status,
      'requested_at', r.requested_at,
      'sla_deadline', r.sla_deadline,
      'responded_at', r.responded_at,
      'reserved_at', r.reserved_at,
      'overdue', (r.status = 'PENDING' AND r.sla_deadline < NOW()),
      'pin_1_configured', (r.pin_1_hash IS NOT NULL)
    ) ORDER BY
        CASE WHEN r.status = 'PENDING' THEN 0 ELSE 1 END,
        r.sla_deadline ASC,
        r.created_at DESC),
    '[]'::jsonb)
    INTO v_reservations
    FROM mkt_reservations r
    LEFT JOIN mkt_listings l ON l.id = r.listing_id
   WHERE r.account_id = v_account;

  SELECT jsonb_build_object(
      'pending', COUNT(*) FILTER (WHERE status = 'PENDING'),
      'reserved', COUNT(*) FILTER (WHERE status = 'RESERVED'),
      'out_of_stock', COUNT(*) FILTER (WHERE status = 'OUT_OF_STOCK'),
      'overdue', COUNT(*) FILTER (
        WHERE status = 'PENDING' AND sla_deadline < NOW()
      ),
      'total', COUNT(*)
    )
    INTO v_summary
    FROM mkt_reservations
   WHERE account_id = v_account;

  RETURN jsonb_build_object(
    'store', v_store,
    'listings', v_listings,
    'reservations', v_reservations,
    'summary', v_summary
  );
END;
$$;

REVOKE ALL ON FUNCTION mkt_store_dashboard() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION mkt_store_dashboard() TO authenticated, service_role;

-- La tienda confirma RESERVE (reserva stock real con pos_reserve_stock)
-- u OUT_OF_STOCK (no toca stock). Si el SLA venció, el Admin ya fue
-- alertado; la tienda todavía puede responder y nunca se cancela sola.
CREATE OR REPLACE FUNCTION mkt_confirm_reservation(
  p_reservation_id UUID,
  p_decision TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user UUID := auth.uid();
  v_account UUID;
  v_decision TEXT := UPPER(BTRIM(COALESCE(p_decision, '')));
  v_res mkt_reservations;
  v_reserve JSONB;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  SELECT account_id INTO v_account
    FROM profiles WHERE user_id = v_user LIMIT 1;
  IF v_account IS NULL OR NOT pos_is_member(v_account) THEN
    RAISE EXCEPTION 'No autorizado';
  END IF;
  PERFORM pos_require_for(v_account, 'manage_marketplace');

  IF v_decision NOT IN ('RESERVE', 'OUT_OF_STOCK') THEN
    RAISE EXCEPTION 'Decisión inválida: use RESERVE u OUT_OF_STOCK';
  END IF;

  SELECT * INTO v_res
    FROM mkt_reservations
   WHERE id = p_reservation_id
     AND account_id = v_account
   FOR UPDATE;

  IF v_res.id IS NULL THEN
    RAISE EXCEPTION 'Reserva no encontrada';
  END IF;

  -- Idempotencia: repetir la misma decisión no vuelve a tocar stock.
  IF v_res.status = 'RESERVED' AND v_decision = 'RESERVE' THEN
    RETURN jsonb_build_object(
      'reservation_id', v_res.id,
      'status', v_res.status,
      'idempotent', TRUE
    );
  END IF;
  IF v_res.status = 'OUT_OF_STOCK' AND v_decision = 'OUT_OF_STOCK' THEN
    RETURN jsonb_build_object(
      'reservation_id', v_res.id,
      'status', v_res.status,
      'idempotent', TRUE
    );
  END IF;
  IF v_res.status <> 'PENDING' THEN
    RAISE EXCEPTION 'La reserva ya está en estado %', v_res.status;
  END IF;

  IF v_decision = 'RESERVE' THEN
    v_reserve := pos_reserve_stock(v_res.pos_product_id, v_res.quantity);

    UPDATE mkt_reservations
       SET status = 'RESERVED',
           responded_at = NOW(),
           responded_by = v_user,
           reserved_at = NOW()
     WHERE id = v_res.id;

    RETURN jsonb_build_object(
      'reservation_id', v_res.id,
      'status', 'RESERVED',
      'idempotent', FALSE,
      'stock', v_reserve
    );
  END IF;

  UPDATE mkt_reservations
     SET status = 'OUT_OF_STOCK',
         responded_at = NOW(),
         responded_by = v_user
   WHERE id = v_res.id;

  RETURN jsonb_build_object(
    'reservation_id', v_res.id,
    'status', 'OUT_OF_STOCK',
    'idempotent', FALSE
  );
END;
$$;

REVOKE ALL ON FUNCTION mkt_confirm_reservation(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION mkt_confirm_reservation(UUID, TEXT) TO authenticated, service_role;

-- ------------------------------------------------------------
-- 10. Catálogo público (sin datos de la tienda ni del proveedor)
--     No usar tablas mkt_* con la llave anónima: solo esta RPC.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION mkt_public_catalog(
  p_search TEXT DEFAULT NULL,
  p_brand TEXT DEFAULT NULL,
  p_model TEXT DEFAULT NULL,
  p_year INTEGER DEFAULT NULL
)
RETURNS TABLE (
  listing_id UUID,
  name TEXT,
  synonyms TEXT,
  sku TEXT,
  is_electrical BOOLEAN,
  price_usd NUMERIC(14,2),
  in_stock BOOLEAN,
  compatibilities JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_search TEXT := NULLIF(BTRIM(COALESCE(p_search, '')), '');
  v_brand TEXT := NULLIF(BTRIM(COALESCE(p_brand, '')), '');
  v_model TEXT := NULLIF(BTRIM(COALESCE(p_model, '')), '');
  v_has_vehicle_filter BOOLEAN :=
    v_brand IS NOT NULL OR v_model IS NOT NULL OR p_year IS NOT NULL;
BEGIN
  RETURN QUERY
  SELECT
    l.id AS listing_id,
    l.name,
    l.synonyms,
    l.sku,
    l.is_electrical,
    l.public_price_usd AS price_usd,
    TRUE AS in_stock,
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'brand', c.brand,
        'model', c.model,
        'year_from', c.year_from,
        'year_to', c.year_to
      ) ORDER BY c.brand, c.model, c.year_from)
      FROM mkt_listing_compatibilities c
      WHERE c.listing_id = l.id
    ), '[]'::jsonb) AS compatibilities
  FROM mkt_listings l
  JOIN mkt_stores s ON s.id = l.store_id
  JOIN pos_products p ON p.id = l.pos_product_id
  WHERE l.is_active
    AND l.is_published_store
    AND l.is_published_admin
    AND l.base_price_usd > 0
    AND s.is_active
    AND p.active
    AND p.kind = 'product'
    AND (p.stock - COALESCE(p.reserved_stock, 0)) > 0
    AND (
      v_search IS NULL
      OR l.name ILIKE '%' || v_search || '%'
      OR COALESCE(l.synonyms, '') ILIKE '%' || v_search || '%'
      OR COALESCE(l.sku, '') ILIKE '%' || v_search || '%'
      OR EXISTS (
        SELECT 1 FROM mkt_listing_compatibilities sc
         WHERE sc.listing_id = l.id
           AND (sc.brand ILIKE '%' || v_search || '%'
                OR COALESCE(sc.model, '') ILIKE '%' || v_search || '%')
      )
    )
    AND (
      NOT v_has_vehicle_filter
      OR EXISTS (
        SELECT 1 FROM mkt_listing_compatibilities fc
         WHERE fc.listing_id = l.id
           AND (v_brand IS NULL OR lower(fc.brand) = lower(v_brand))
           AND (v_model IS NULL OR lower(COALESCE(fc.model, '')) = lower(v_model))
           AND (
             p_year IS NULL
             OR (
               (fc.year_from IS NULL OR p_year >= fc.year_from)
               AND (fc.year_to IS NULL OR p_year <= fc.year_to)
             )
           )
      )
    )
  ORDER BY l.name;
END;
$$;

REVOKE ALL ON FUNCTION mkt_public_catalog(TEXT, TEXT, TEXT, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mkt_public_catalog(TEXT, TEXT, TEXT, INTEGER)
  TO anon, authenticated, service_role;

-- ------------------------------------------------------------
-- 11. Importación Drostig (CSV/Excel mapeado en el cliente)
--
-- Columnas de la plantilla:
--   SKU | Nombre_Pieza | Sinonimos | Marca_Moto | Modelo_Año |
--   Ubicacion_Estante | Costo_Base_USD | Stock_Actual |
--   Stock_Minimo | Es_Parte_Electrica
--
-- Costo_Base_USD se guarda en mkt_listings.base_price_usd y NUNCA
-- pisa pos_products.cost_usd. Para productos nuevos cost_usd = 0 y
-- price_usd = precio base. El listing nace con la llave de tienda
-- activa y la llave de Admin en FALSE (se aprueba con RPC de servicio).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION mkt_import_drostig(p_rows JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user UUID := auth.uid();
  v_account UUID;
  v_account_name TEXT;
  v_store UUID;
  v_row JSONB;
  v_idx INTEGER := 0;
  v_sku TEXT;
  v_name TEXT;
  v_brand TEXT;
  v_model TEXT;
  v_yf INTEGER;
  v_yt INTEGER;
  v_base NUMERIC;
  v_stock NUMERIC;
  v_min NUMERIC;
  v_electrical BOOLEAN;
  v_product_id UUID;
  v_existing RECORD;
  v_listing_id UUID;
  v_created INTEGER := 0;
  v_updated INTEGER := 0;
  v_listings INTEGER := 0;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  SELECT account_id, name INTO v_account, v_account_name
    FROM profiles WHERE user_id = v_user LIMIT 1;
  IF v_account IS NULL OR NOT pos_is_member(v_account) THEN
    RAISE EXCEPTION 'No autorizado';
  END IF;
  PERFORM pos_require_for(v_account, 'manage_marketplace');

  IF p_rows IS NULL
     OR jsonb_typeof(p_rows) <> 'array'
     OR jsonb_array_length(p_rows) = 0 THEN
    RAISE EXCEPTION 'No hay filas para importar';
  END IF;

  SELECT id INTO v_store
    FROM mkt_stores WHERE account_id = v_account LIMIT 1;
  IF v_store IS NULL THEN
    INSERT INTO mkt_stores (account_id, display_name, created_by)
    VALUES (v_account, COALESCE(NULLIF(BTRIM(v_account_name), ''), 'Mi tienda'), v_user)
    RETURNING id INTO v_store;
  END IF;

  FOR v_row IN SELECT * FROM jsonb_array_elements(p_rows)
  LOOP
    v_idx := v_idx + 1;

    v_name := NULLIF(BTRIM(COALESCE(v_row->>'name', '')), '');
    v_sku := NULLIF(BTRIM(COALESCE(v_row->>'sku', '')), '');
    v_brand := NULLIF(BTRIM(COALESCE(v_row->>'brand', '')), '');
    v_model := NULLIF(BTRIM(COALESCE(v_row->>'model', '')), '');
    v_yf := NULLIF(v_row->>'year_from', '')::INTEGER;
    v_yt := NULLIF(v_row->>'year_to', '')::INTEGER;
    v_base := COALESCE(NULLIF(v_row->>'base_price_usd', '')::NUMERIC, -1);
    v_stock := COALESCE(NULLIF(v_row->>'stock', '')::NUMERIC, 0);
    v_min := COALESCE(NULLIF(v_row->>'min_stock', '')::NUMERIC, 0);
    v_electrical := COALESCE((v_row->>'is_electrical')::BOOLEAN, FALSE);

    IF v_name IS NULL OR length(v_name) < 2 THEN
      RAISE EXCEPTION 'Fila %: falta el nombre de la pieza', v_idx;
    END IF;
    IF v_base < 0 THEN
      RAISE EXCEPTION 'Fila %: Costo_Base_USD inválido', v_idx;
    END IF;
    IF v_stock < 0 OR v_min < 0 THEN
      RAISE EXCEPTION 'Fila %: stock inválido', v_idx;
    END IF;
    IF v_yf IS NOT NULL AND (v_yf < 1950 OR v_yf > 2100) THEN
      RAISE EXCEPTION 'Fila %: año desde inválido', v_idx;
    END IF;
    IF v_yt IS NOT NULL AND (v_yt < 1950 OR v_yt > 2100) THEN
      RAISE EXCEPTION 'Fila %: año hasta inválido', v_idx;
    END IF;
    IF v_yf IS NOT NULL AND v_yt IS NOT NULL AND v_yt < v_yf THEN
      RAISE EXCEPTION 'Fila %: el año hasta es menor que el año desde', v_idx;
    END IF;

    v_product_id := NULL;

    IF v_sku IS NOT NULL THEN
      SELECT id, cost_usd, price_usd, stock, reserved_stock, name, kind
        INTO v_existing
        FROM pos_products
       WHERE account_id = v_account AND sku = v_sku
       FOR UPDATE;

      IF FOUND THEN
        IF v_existing.kind <> 'product' THEN
          RAISE EXCEPTION 'Fila %: el SKU % no es un producto inventariable',
            v_idx, v_sku;
        END IF;
        IF v_stock < COALESCE(v_existing.reserved_stock, 0) THEN
          RAISE EXCEPTION 'Fila %: el stock (%) es menor que lo reservado (%)',
            v_idx, v_stock, v_existing.reserved_stock;
        END IF;

        v_product_id := v_existing.id;

        -- No se tocan cost_usd ni price_usd existentes.
        UPDATE pos_products
           SET stock = v_stock,
               min_stock = v_min,
               updated_at = NOW()
         WHERE id = v_product_id;

        v_updated := v_updated + 1;
      END IF;
    END IF;

    IF v_product_id IS NULL THEN
      BEGIN
        INSERT INTO pos_products (
          account_id, sku, name, kind, unit, cost_usd, price_usd,
          stock, min_stock, taxable, active
        ) VALUES (
          v_account, v_sku, v_name, 'product', 'unidad', 0, v_base,
          v_stock, v_min, TRUE, TRUE
        ) RETURNING id INTO v_product_id;
        v_created := v_created + 1;
      EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION 'Fila %: el SKU % ya existe', v_idx, v_sku;
      END;
    END IF;

    INSERT INTO mkt_listings (
      account_id, store_id, pos_product_id, sku, name, synonyms,
      shelf_location, is_electrical, base_price_usd, is_active,
      is_published_store, created_by, updated_by
    ) VALUES (
      v_account, v_store, v_product_id, v_sku, v_name,
      NULLIF(BTRIM(COALESCE(v_row->>'synonyms', '')), ''),
      NULLIF(BTRIM(COALESCE(v_row->>'shelf_location', '')), ''),
      v_electrical,
      v_base,
      TRUE,
      TRUE,
      v_user,
      v_user
    )
    ON CONFLICT (store_id, pos_product_id) DO UPDATE
      SET sku = EXCLUDED.sku,
          name = EXCLUDED.name,
          synonyms = EXCLUDED.synonyms,
          shelf_location = EXCLUDED.shelf_location,
          is_electrical = EXCLUDED.is_electrical,
          base_price_usd = EXCLUDED.base_price_usd,
          is_active = TRUE,
          is_published_store = TRUE,
          updated_by = v_user,
          updated_at = NOW()
    RETURNING id INTO v_listing_id;

    DELETE FROM mkt_listing_compatibilities
     WHERE listing_id = v_listing_id;

    IF v_brand IS NOT NULL OR v_model IS NOT NULL
       OR v_yf IS NOT NULL OR v_yt IS NOT NULL THEN
      INSERT INTO mkt_listing_compatibilities (
        account_id, listing_id, brand, model, year_from, year_to
      ) VALUES (
        v_account, v_listing_id, COALESCE(v_brand, 'Universal'),
        v_model, v_yf, v_yt
      );
    END IF;

    v_listings := v_listings + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'store_id', v_store,
    'created_products', v_created,
    'updated_products', v_updated,
    'listings', v_listings
  );
END;
$$;

REVOKE ALL ON FUNCTION mkt_import_drostig(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION mkt_import_drostig(JSONB) TO authenticated, service_role;

-- ------------------------------------------------------------
-- 12. RPCs de servicio / Admin (auth.uid() NULL)
--
-- Se revocan a anon/authenticated y solo se conceden a service_role.
-- Se invocan desde una ruta de servidor que primero valida al Admin.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION mkt_admin_set_publish(
  p_listing_id UUID,
  p_publish BOOLEAN,
  p_note TEXT DEFAULT NULL,
  p_reviewer_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_listing mkt_listings;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'Solo el RPC de servicio puede cambiar la publicación de Admin'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_listing
    FROM mkt_listings
   WHERE id = p_listing_id
   FOR UPDATE;

  IF v_listing.id IS NULL THEN
    RAISE EXCEPTION 'Listing no encontrado';
  END IF;

  UPDATE mkt_listings
     SET is_published_admin = COALESCE(p_publish, FALSE),
         published_at = CASE WHEN COALESCE(p_publish, FALSE) THEN NOW() ELSE NULL END,
         published_by = CASE WHEN COALESCE(p_publish, FALSE) THEN p_reviewer_id ELSE NULL END
   WHERE id = v_listing.id;

  INSERT INTO mkt_admin_reviews (
    account_id, listing_id, reviewer_id, decision, note
  ) VALUES (
    v_listing.account_id,
    v_listing.id,
    p_reviewer_id,
    CASE WHEN COALESCE(p_publish, FALSE) THEN 'approved' ELSE 'rejected' END,
    NULLIF(BTRIM(COALESCE(p_note, '')), '')
  );

  RETURN jsonb_build_object(
    'listing_id', v_listing.id,
    'is_published_admin', COALESCE(p_publish, FALSE)
  );
END;
$$;

REVOKE ALL ON FUNCTION mkt_admin_set_publish(UUID, BOOLEAN, TEXT, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION mkt_admin_set_publish(UUID, BOOLEAN, TEXT, UUID)
  TO service_role;

CREATE OR REPLACE FUNCTION mkt_admin_create_reservation(
  p_sub_order_id UUID,
  p_pos_product_id UUID,
  p_quantity NUMERIC,
  p_pin_1 TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_listing RECORD;
  v_existing mkt_reservations;
  v_res mkt_reservations;
  v_deadline TIMESTAMPTZ := NOW() + INTERVAL '15 minutes';
BEGIN
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'Solo el RPC de servicio puede crear reservas'
      USING ERRCODE = '42501';
  END IF;
  IF p_sub_order_id IS NULL OR p_pos_product_id IS NULL THEN
    RAISE EXCEPTION 'Faltan datos de la reserva';
  END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'La cantidad a reservar debe ser mayor que cero';
  END IF;

  SELECT l.id, l.account_id, l.store_id, l.base_price_usd
    INTO v_listing
    FROM mkt_listings l
   WHERE l.pos_product_id = p_pos_product_id
   ORDER BY l.is_active DESC, l.created_at ASC
   LIMIT 1;

  IF v_listing.id IS NULL THEN
    RAISE EXCEPTION 'El producto no tiene listing en el marketplace';
  END IF;

  SELECT * INTO v_existing
    FROM mkt_reservations
   WHERE sub_order_id = p_sub_order_id
     AND listing_id = v_listing.id;

  IF v_existing.id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'reservation_id', v_existing.id,
      'status', v_existing.status,
      'sla_deadline', v_existing.sla_deadline,
      'idempotent', TRUE
    );
  END IF;

  INSERT INTO mkt_reservations (
    account_id, store_id, listing_id, pos_product_id, sub_order_id,
    quantity, base_unit_price_usd, sla_deadline, pin_1_hash
  ) VALUES (
    v_listing.account_id,
    v_listing.store_id,
    v_listing.id,
    p_pos_product_id,
    p_sub_order_id,
    p_quantity,
    v_listing.base_price_usd,
    v_deadline,
    mkt_hash_pin(p_pin_1)
  ) RETURNING * INTO v_res;

  RETURN jsonb_build_object(
    'reservation_id', v_res.id,
    'status', v_res.status,
    'sla_deadline', v_res.sla_deadline,
    'base_total_usd', v_res.base_total_usd,
    'idempotent', FALSE
  );
END;
$$;

REVOKE ALL ON FUNCTION mkt_admin_create_reservation(UUID, UUID, NUMERIC, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION mkt_admin_create_reservation(UUID, UUID, NUMERIC, TEXT)
  TO service_role;

CREATE OR REPLACE FUNCTION mkt_admin_cancel_reservation(
  p_reservation_id UUID,
  p_resolution TEXT DEFAULT 'REFUND',
  p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_resolution TEXT := UPPER(BTRIM(COALESCE(p_resolution, 'REFUND')));
  v_res mkt_reservations;
  v_released JSONB;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'Solo el RPC de servicio puede cancelar reservas'
      USING ERRCODE = '42501';
  END IF;

  IF v_resolution NOT IN ('REFUND', 'STORE_CREDIT', 'OTHER') THEN
    RAISE EXCEPTION 'Resolución inválida';
  END IF;

  SELECT * INTO v_res
    FROM mkt_reservations
   WHERE id = p_reservation_id
   FOR UPDATE;

  IF v_res.id IS NULL THEN
    RAISE EXCEPTION 'Reserva no encontrada';
  END IF;

  IF v_res.status = 'CANCELLED' THEN
    RETURN jsonb_build_object(
      'reservation_id', v_res.id,
      'status', v_res.status,
      'idempotent', TRUE
    );
  END IF;

  IF v_res.status = 'DISPATCHED' THEN
    RAISE EXCEPTION 'Una reserva despachada no se cancela con este RPC';
  END IF;

  IF v_res.status = 'RESERVED' THEN
    v_released := pos_release_reserved_stock(v_res.pos_product_id, v_res.quantity);
    UPDATE mkt_reservations
       SET released_at = NOW()
     WHERE id = v_res.id;
  END IF;

  UPDATE mkt_reservations
     SET status = 'CANCELLED',
         resolution = v_resolution,
         cancelled_at = NOW(),
         notes = COALESCE(NULLIF(BTRIM(COALESCE(p_note, '')), ''), notes)
   WHERE id = v_res.id;

  RETURN jsonb_build_object(
    'reservation_id', v_res.id,
    'status', 'CANCELLED',
    'resolution', v_resolution,
    'idempotent', FALSE,
    'released', v_released
  );
END;
$$;

REVOKE ALL ON FUNCTION mkt_admin_cancel_reservation(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION mkt_admin_cancel_reservation(UUID, TEXT, TEXT)
  TO service_role;

-- Marca las reservas PENDING vencidas para alertar al Admin. No
-- cancela ni libera nada: el Admin decide después.
CREATE OR REPLACE FUNCTION mkt_flag_overdue_reservations()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rows JSONB;
  v_count INTEGER := 0;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'Solo el RPC de servicio puede alertar reservas vencidas'
      USING ERRCODE = '42501';
  END IF;

  WITH flagged AS (
    UPDATE mkt_reservations
       SET admin_alerted_at = NOW()
     WHERE status = 'PENDING'
       AND sla_deadline < NOW()
       AND admin_alerted_at IS NULL
    RETURNING id, account_id, store_id, sub_order_id, listing_id, sla_deadline
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'reservation_id', f.id,
      'account_id', f.account_id,
      'store_id', f.store_id,
      'sub_order_id', f.sub_order_id,
      'listing_id', f.listing_id,
      'sla_deadline', f.sla_deadline
    )), '[]'::jsonb),
    COUNT(*)
    INTO v_rows, v_count
    FROM flagged f;

  RETURN jsonb_build_object('flagged', v_count, 'reservations', v_rows);
END;
$$;

REVOKE ALL ON FUNCTION mkt_flag_overdue_reservations()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION mkt_flag_overdue_reservations() TO service_role;

NOTIFY pgrst, 'reload schema';
