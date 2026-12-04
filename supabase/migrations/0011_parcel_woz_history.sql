-- =============================================================================
-- KoopsomRadar — Historische WOZ-waarden per perceel (tijdreeks + ophaaldatum)
-- =============================================================================
-- Slaat alle bekende jaarlijkse gemeentelijke WOZ-waarden per perceel op zodat:
-- 1. De volledige WOZ-ontwikkeling over tijd centraal in PostgreSQL + Redis
--    gecached is (gedeeld tussen gebruikers, zonder dubbele Altum API-calls).
-- 2. De kaart en tijdsfilter/Play-functie per peiljaar de exacte historische
--    WOZ-waarde kunnen tonen voor de percelen die in beeld zijn.
-- 3. `fetched_at` (en `parcels.woz_fetched_at`) altijd de exacte ophaaldatum
--    vastlegt.
-- =============================================================================

CREATE TABLE IF NOT EXISTS parcel_woz_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parcel_id UUID NOT NULL REFERENCES parcels(id) ON DELETE CASCADE,
  peildatum DATE NOT NULL,
  woz_waarde_euro INTEGER NOT NULL CHECK (woz_waarde_euro > 0),
  source TEXT NOT NULL DEFAULT 'altum',
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_parcel_woz_history_parcel_peildatum UNIQUE (parcel_id, peildatum)
);

CREATE INDEX IF NOT EXISTS idx_parcel_woz_history_parcel_peildatum
  ON parcel_woz_history (parcel_id, peildatum DESC);

-- Eenmalige backfill-trigger: bestaande percelen die vóór deze migratie alleen
-- de laatste WOZ-waarde hadden (0 rijen in `parcel_woz_history`) krijgen
-- `woz_fetched_at = NULL`, zodat de achtergrond-batchwachtrij hun volledige
-- WOZ-historie eenmalig ophaalt terwijl de laatste bekende WOZ zichtbaar blijft.
UPDATE parcels p
SET woz_fetched_at = NULL
WHERE p.woz_waarde_euro IS NOT NULL
  AND p.woz_fetched_at IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM parcel_woz_history wh
    WHERE wh.parcel_id = p.id
  );

ALTER TABLE parcel_woz_history ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'auth' AND p.proname = 'uid'
  ) AND EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'authenticated'
  ) THEN
    DROP POLICY IF EXISTS "parcel_woz_history_select_followed_or_unlocked" ON parcel_woz_history;
    CREATE POLICY "parcel_woz_history_select_followed_or_unlocked"
      ON parcel_woz_history FOR SELECT
      TO authenticated
      USING (
        EXISTS (
          SELECT 1
          FROM followed_parcels fp
          WHERE fp.parcel_id = parcel_woz_history.parcel_id
            AND fp.user_id = auth.uid()
        )
        OR EXISTS (
          SELECT 1
          FROM user_parcel_unlocks u
          WHERE u.parcel_id = parcel_woz_history.parcel_id
            AND u.user_id = auth.uid()
        )
      );
  END IF;
END $$;
