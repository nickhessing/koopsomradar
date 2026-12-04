-- =============================================================================
-- 0010_parcel_woz_value.sql
-- Voegt gedeelde WOZ-waarde kolommen toe aan `parcels`, zodat de officiële
-- WOZ-waarde éénmalig wordt opgehaald zodra een woning gevolgd of gekocht wordt
-- en daarna centraal hergebruikt wordt voor alle gebruikers.
-- =============================================================================

ALTER TABLE parcels
  ADD COLUMN IF NOT EXISTS woz_waarde_euro INTEGER,
  ADD COLUMN IF NOT EXISTS woz_peildatum DATE,
  ADD COLUMN IF NOT EXISTS woz_fetched_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_parcels_woz_fetched_at
  ON parcels (woz_fetched_at);
