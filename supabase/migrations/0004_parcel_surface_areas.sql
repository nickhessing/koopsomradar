-- =============================================================================
-- KoopsomRadar — Perceeloppervlakte (BRK) & Binnenruimte / Woonoppervlakte (BAG)
-- =============================================================================

ALTER TABLE parcels
  ADD COLUMN IF NOT EXISTS perceel_oppervlakte_m2 INTEGER,
  ADD COLUMN IF NOT EXISTS woon_oppervlakte_m2 INTEGER;

COMMENT ON COLUMN parcels.perceel_oppervlakte_m2 IS
  'Kadastrale perceeloppervlakte in m² (Kadaster BRK kadastrale_grootte_waarde)';

COMMENT ON COLUMN parcels.woon_oppervlakte_m2 IS
  'Gebruiksoppervlakte / binnenruimte in m² (BAG verblijfsobject oppervlakte)';
