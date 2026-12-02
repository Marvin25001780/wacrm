-- ============================================================
-- 139_collection_bank_reconciliation.sql — conciliación bancaria
--
-- Cierra el ciclo de los enlaces de pago: el deudor reporta un
-- comprobante y el administrador lo aprueba a mano. Con esto puede
-- importar el estado de cuenta del banco (CSV/Excel), cruzar cada
-- movimiento por referencia + monto + fecha contra los comprobantes
-- pendientes y aprobar en lote solo los que coinciden.
--
-- * Un estado de cuenta = una fila en collection_bank_statements.
-- * Cada movimiento vive en collection_bank_movements con su huella
--   única para no duplicar al reimportar el mismo archivo.
-- * El estado del movimiento es explícito: pending (sin match),
--   matched (listo para aprobar), ambiguous, duplicate, approved,
--   ignored o error. Nunca se aprueba nada sin revisión.
--
-- Idempotente.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.collection_bank_statements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  bank TEXT,
  file_name TEXT NOT NULL,
  imported_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  row_count INTEGER NOT NULL DEFAULT 0,
  matched_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.collection_bank_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  statement_id UUID NOT NULL REFERENCES public.collection_bank_statements(id) ON DELETE CASCADE,
  movement_date DATE NOT NULL,
  reference TEXT,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL DEFAULT 'USD',
  bank TEXT,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'matched', 'ambiguous', 'duplicate', 'approved', 'ignored', 'error')),
  receipt_id UUID REFERENCES public.collection_receipts(id) ON DELETE SET NULL,
  matched_receipt_ids UUID[] NOT NULL DEFAULT '{}',
  note TEXT,
  fingerprint TEXT NOT NULL,
  raw JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Reimportar el mismo estado de cuenta no duplica movimientos.
CREATE UNIQUE INDEX IF NOT EXISTS idx_collection_bank_movements_fingerprint
  ON public.collection_bank_movements(account_id, fingerprint);
CREATE INDEX IF NOT EXISTS idx_collection_bank_movements_status
  ON public.collection_bank_movements(account_id, status, movement_date DESC);
CREATE INDEX IF NOT EXISTS idx_collection_bank_movements_statement
  ON public.collection_bank_movements(statement_id);
CREATE INDEX IF NOT EXISTS idx_collection_bank_movements_receipt
  ON public.collection_bank_movements(receipt_id)
  WHERE receipt_id IS NOT NULL;

ALTER TABLE public.collection_bank_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.collection_bank_movements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS collection_bank_statements_select ON public.collection_bank_statements;
DROP POLICY IF EXISTS collection_bank_statements_insert ON public.collection_bank_statements;
DROP POLICY IF EXISTS collection_bank_statements_update ON public.collection_bank_statements;
DROP POLICY IF EXISTS collection_bank_statements_delete ON public.collection_bank_statements;

CREATE POLICY collection_bank_statements_select ON public.collection_bank_statements
  FOR SELECT USING (public.is_account_member(account_id));
CREATE POLICY collection_bank_statements_insert ON public.collection_bank_statements
  FOR INSERT WITH CHECK (public.is_account_member(account_id, 'admin'));
CREATE POLICY collection_bank_statements_update ON public.collection_bank_statements
  FOR UPDATE USING (public.is_account_member(account_id, 'admin'));
CREATE POLICY collection_bank_statements_delete ON public.collection_bank_statements
  FOR DELETE USING (public.is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS collection_bank_movements_select ON public.collection_bank_movements;
DROP POLICY IF EXISTS collection_bank_movements_insert ON public.collection_bank_movements;
DROP POLICY IF EXISTS collection_bank_movements_update ON public.collection_bank_movements;
DROP POLICY IF EXISTS collection_bank_movements_delete ON public.collection_bank_movements;

CREATE POLICY collection_bank_movements_select ON public.collection_bank_movements
  FOR SELECT USING (public.is_account_member(account_id));
CREATE POLICY collection_bank_movements_insert ON public.collection_bank_movements
  FOR INSERT WITH CHECK (public.is_account_member(account_id, 'admin'));
CREATE POLICY collection_bank_movements_update ON public.collection_bank_movements
  FOR UPDATE USING (public.is_account_member(account_id, 'admin'));
CREATE POLICY collection_bank_movements_delete ON public.collection_bank_movements
  FOR DELETE USING (public.is_account_member(account_id, 'admin'));

DROP TRIGGER IF EXISTS set_updated_at ON public.collection_bank_statements;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.collection_bank_statements
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

DROP TRIGGER IF EXISTS set_updated_at ON public.collection_bank_movements;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.collection_bank_movements
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

GRANT SELECT, INSERT, UPDATE, DELETE ON public.collection_bank_statements TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.collection_bank_movements TO authenticated;
GRANT ALL ON public.collection_bank_statements TO service_role;
GRANT ALL ON public.collection_bank_movements TO service_role;

NOTIFY pgrst, 'reload schema';
