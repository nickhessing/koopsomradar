-- =============================================================================
-- Migration 0005: Gedeelde perceelverrijking (BAG, RVO EP-Online, samenvatting)
-- =============================================================================
-- Slaat gratis openbare gebouwkenmerken (bouwjaar, gebruiksdoel, woningtype,
-- energielabel, gegenereerde samenvattingstekst en BAG verblijfsobject-ID)
-- eenmalig centraal op in `parcels` zodat herhaalde opvragingen door dezelfde
-- of andere gebruikers direct uit PostgreSQL worden geserveerd (0 externe calls).
-- =============================================================================

ALTER TABLE parcels
  ADD COLUMN IF NOT EXISTS bag_verblijfsobject_id TEXT,
  ADD COLUMN IF NOT EXISTS bouwjaar INTEGER,
  ADD COLUMN IF NOT EXISTS gebruiksdoel TEXT,
  ADD COLUMN IF NOT EXISTS woningtype TEXT,
  ADD COLUMN IF NOT EXISTS energielabel TEXT,
  ADD COLUMN IF NOT EXISTS energielabel_geldig_tot DATE,
  ADD COLUMN IF NOT EXISTS omschrijving TEXT,
  ADD COLUMN IF NOT EXISTS enriched_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_parcels_enriched_at ON parcels (enriched_at);
