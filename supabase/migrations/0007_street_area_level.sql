-- =============================================================================
-- Migration 0007: Ondersteuning voor straat-niveau ('straat') in followed_areas
-- =============================================================================

ALTER TABLE followed_areas
  DROP CONSTRAINT IF EXISTS followed_areas_area_level_check;

ALTER TABLE followed_areas
  ADD CONSTRAINT followed_areas_area_level_check
  CHECK (area_level IN ('gemeente', 'wijk', 'buurt', 'postcode4', 'postcode6', 'straat'));
