-- ============================================================
-- 174_drostig_auto_catalog.sql — Drostig: inventario POS al catálogo
--
-- Objetivo:
--   Cualquier producto ('kind = product') que una tienda cargue en su
--   inventario del POS aparece automáticamente en el catálogo público
--   de Drostig, sin esperar aprobación manual por cada pieza.
--
-- Reglas:
--   * Se crea la tienda (mkt_stores) si la cuenta aún no tiene una;
--     el nombre público inicial es el nombre de la cuenta/negocio y
--     la tienda puede editarlo después en /pos/marketplace.
--   * Se crea el listing (mkt_listings) con:
--       base_price_usd = pos_products.price_usd (precio base de la tienda)
--       public_price_usd = base_price_usd * 1.04 (columna generada)
--       is_published_store = TRUE
--       is_published_admin = TRUE (publicación automática)
--   * NO se toca pos_products.cost_usd.
--   * El catálogo público sigue ocultando automáticamente lo que no
--     tenga stock disponible (stock - reserved_stock > 0), esté
--     inactivo, tenga precio 0 o la tienda esté inactiva.
--   * La tienda puede ocultar su listing desde /pos/marketplace.
--   * Admin conserva el botón "Retirar aprobación" como moderación:
--     si retira un listing, las actualizaciones posteriores del
--     producto NO lo vuelven a publicar automáticamente.
--   * Los listings pendientes que nunca fueron rechazados por Admin
--     se publican en el backfill (incluye los ya importados con la
--     plantilla Drostig que esperaban aprobación).
--   * La doble llave se mantiene (columnas y trigger), pero la llave
--     de Admin se activa en la creación automática con un indicador
--     local de transacción que ningún cliente autenticado puede fijar.
--
-- Requiere 173 aplicado. Idempotente.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Permitir que el sincronizador interno publique en nombre de Admin
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION mkt_guard_listing_admin_publish()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Solo el sincronizador de inventario (SECURITY DEFINER) activa
  -- este indicador local dentro de su propia transacción.
  IF current_setting('mkt.auto_publish', true) = 'on' THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.is_published_admin := FALSE;
    NEW.published_at := NULL;
    NEW.published_by := NULL;
    RETURN NEW;
  END IF;

  IF NEW.is_published_admin IS DISTINCT FROM OLD.is_published_admin
     OR NEW.published_at IS DISTINCT FROM OLD.published_at
     OR NEW.published_by IS DISTINCT FROM OLD.published_by THEN
    RAISE EXCEPTION 'Solo el RPC de servicio puede cambiar la publicación de Admin'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

-- ------------------------------------------------------------
-- 2. Sincronizador pos_products -> mkt_listings
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION mkt_sync_pos_product_listing()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_store UUID;
  v_listing mkt_listings;
  v_account_name TEXT;
  v_base NUMERIC(14,2);
  v_name TEXT;
BEGIN
  -- Solo repuestos vendibles (no servicios, insumos ni padres de variantes).
  IF NEW.kind IS DISTINCT FROM 'product'
     OR COALESCE(NEW.is_parent, FALSE) THEN
    RETURN NEW;
  END IF;

  -- Tienda de la cuenta (se crea una sola vez por cuenta).
  SELECT id INTO v_store
    FROM mkt_stores
   WHERE account_id = NEW.account_id
   LIMIT 1;

  IF v_store IS NULL THEN
    SELECT NULLIF(BTRIM(COALESCE(name, '')), '')
      INTO v_account_name
      FROM accounts
     WHERE id = NEW.account_id;
    IF v_account_name IS NULL OR length(v_account_name) < 2 THEN
      v_account_name := 'Mi tienda';
    END IF;

    INSERT INTO mkt_stores (account_id, display_name, created_by)
    VALUES (NEW.account_id, v_account_name, auth.uid())
    ON CONFLICT (account_id) DO NOTHING;

    SELECT id INTO v_store
      FROM mkt_stores
     WHERE account_id = NEW.account_id
     LIMIT 1;
  END IF;

  IF v_store IS NULL THEN
    RETURN NEW;
  END IF;

  v_name := BTRIM(COALESCE(NEW.name, ''));
  v_base := ROUND(GREATEST(COALESCE(NEW.price_usd, 0), 0), 2);

  IF TG_OP = 'INSERT' THEN
    IF length(v_name) < 2 THEN
      RETURN NEW;
    END IF;

    PERFORM set_config('mkt.auto_publish', 'on', true);
    INSERT INTO mkt_listings (
      account_id, store_id, pos_product_id, sku, name,
      base_price_usd, is_active, is_published_store,
      is_published_admin, published_at, created_by, updated_by
    ) VALUES (
      NEW.account_id, v_store, NEW.id, NEW.sku, v_name,
      v_base, TRUE, TRUE,
      TRUE, NOW(), auth.uid(), auth.uid()
    )
    ON CONFLICT (store_id, pos_product_id) DO NOTHING;
    PERFORM set_config('mkt.auto_publish', 'off', true);

    RETURN NEW;
  END IF;

  -- UPDATE: buscar el listing existente (sin bloquear si aún no existe).
  SELECT * INTO v_listing
    FROM mkt_listings
   WHERE store_id = v_store
     AND pos_product_id = NEW.id
   FOR UPDATE;

  IF v_listing.id IS NULL THEN
    -- El producto pasó a ser vendible (p. ej. cambió de tipo o dejó
    -- de ser padre de variantes): se crea y publica automáticamente.
    IF length(v_name) < 2 THEN
      RETURN NEW;
    END IF;

    PERFORM set_config('mkt.auto_publish', 'on', true);
    INSERT INTO mkt_listings (
      account_id, store_id, pos_product_id, sku, name,
      base_price_usd, is_active, is_published_store,
      is_published_admin, published_at, created_by, updated_by
    ) VALUES (
      NEW.account_id, v_store, NEW.id, NEW.sku, v_name,
      v_base, TRUE, TRUE,
      TRUE, NOW(), auth.uid(), auth.uid()
    )
    ON CONFLICT (store_id, pos_product_id) DO NOTHING;
    PERFORM set_config('mkt.auto_publish', 'off', true);

    RETURN NEW;
  END IF;

  -- Solo se sincronizan los campos que el POS edita del producto.
  -- No se toca is_published_store, is_published_admin ni is_active:
  -- así se respeta lo que la tienda o Admin hayan decidido.
  IF NEW.name IS DISTINCT FROM OLD.name
     OR NEW.sku IS DISTINCT FROM OLD.sku
     OR NEW.price_usd IS DISTINCT FROM OLD.price_usd THEN
    UPDATE mkt_listings
       SET name = CASE
             WHEN NEW.name IS DISTINCT FROM OLD.name AND length(v_name) >= 2
               THEN v_name
             ELSE name
           END,
           sku = CASE
             WHEN NEW.sku IS DISTINCT FROM OLD.sku THEN NEW.sku
             ELSE sku
           END,
           base_price_usd = CASE
             WHEN NEW.price_usd IS DISTINCT FROM OLD.price_usd THEN v_base
             ELSE base_price_usd
           END,
           updated_by = COALESCE(auth.uid(), updated_by)
     WHERE id = v_listing.id;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION mkt_sync_pos_product_listing() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS mkt_sync_pos_product_listing ON pos_products;
CREATE TRIGGER mkt_sync_pos_product_listing
  AFTER INSERT OR UPDATE OF name, sku, price_usd, kind, is_parent
  ON pos_products
  FOR EACH ROW EXECUTE FUNCTION mkt_sync_pos_product_listing();

-- ------------------------------------------------------------
-- 3. Catálogo público: excluir también padres de variantes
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
    AND COALESCE(p.is_parent, FALSE) = FALSE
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
-- 4. Backfill de inventario ya cargado
-- ------------------------------------------------------------

-- 4.1 Crear tienda para toda cuenta con productos inventariables.
INSERT INTO mkt_stores (account_id, display_name)
SELECT a.id,
       CASE
         WHEN length(BTRIM(COALESCE(a.name, ''))) >= 2 THEN BTRIM(a.name)
         ELSE 'Mi tienda'
       END
  FROM accounts a
 WHERE EXISTS (
         SELECT 1
           FROM pos_products p
          WHERE p.account_id = a.id
            AND p.kind = 'product'
            AND COALESCE(p.is_parent, FALSE) = FALSE
       )
   AND NOT EXISTS (
         SELECT 1 FROM mkt_stores s WHERE s.account_id = a.id
       )
ON CONFLICT (account_id) DO NOTHING;

-- 4.2 Crear listings faltantes y publicarlos automáticamente.
SELECT set_config('mkt.auto_publish', 'on', true);

INSERT INTO mkt_listings (
  account_id, store_id, pos_product_id, sku, name,
  base_price_usd, is_active, is_published_store,
  is_published_admin, published_at
)
SELECT p.account_id,
       s.id,
       p.id,
       p.sku,
       CASE
         WHEN length(BTRIM(COALESCE(p.name, ''))) >= 2 THEN BTRIM(p.name)
         ELSE 'Producto ' || left(p.id::text, 4)
       END,
       ROUND(GREATEST(COALESCE(p.price_usd, 0), 0), 2),
       TRUE,
       TRUE,
       TRUE,
       NOW()
  FROM pos_products p
  JOIN mkt_stores s ON s.account_id = p.account_id
 WHERE p.kind = 'product'
   AND COALESCE(p.is_parent, FALSE) = FALSE
ON CONFLICT (store_id, pos_product_id) DO NOTHING;

-- 4.3 Publicar listings existentes que esperaban aprobación de Admin.
--     Los que Admin retiró (decisión 'rejected') se respetan.
UPDATE mkt_listings l
   SET is_published_admin = TRUE,
       published_at = COALESCE(l.published_at, NOW())
 WHERE l.is_published_admin = FALSE
   AND NOT EXISTS (
         SELECT 1
           FROM mkt_admin_reviews r
          WHERE r.listing_id = l.id
            AND r.decision = 'rejected'
       );

SELECT set_config('mkt.auto_publish', 'off', true);

NOTIFY pgrst, 'reload schema';
