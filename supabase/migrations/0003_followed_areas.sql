-- =============================================================================
-- KoopsomRadar — Migratie 0003: Gevolgde Gebieden (CBS / BAG Hiërarchie)
-- =============================================================================
-- Ondersteunt het volgen van volledige steden/gemeenten (GM), wijken (WK),
-- buurten (BU), postcode 4 (PC4) en postcode 6 (PC6) gebieden.
-- =============================================================================

CREATE TABLE IF NOT EXISTS followed_areas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  area_code TEXT NOT NULL,
  area_level TEXT NOT NULL CHECK (area_level IN ('gemeente', 'wijk', 'buurt', 'postcode4', 'postcode6')),
  name TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  parent_code TEXT,
  parent_name TEXT,
  gemeente_code TEXT,
  gemeente_name TEXT,
  centroid_lng DOUBLE PRECISION NOT NULL,
  centroid_lat DOUBLE PRECISION NOT NULL,
  bbox_json JSONB NOT NULL,
  geometry_json JSONB,
  stats_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_followed_areas_user_code UNIQUE (user_id, area_code)
);

CREATE INDEX IF NOT EXISTS idx_followed_areas_user_id ON followed_areas (user_id);
CREATE INDEX IF NOT EXISTS idx_followed_areas_level ON followed_areas (area_level);

ALTER TABLE followed_areas ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'auth' AND p.proname = 'uid'
  ) AND NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'followed_areas' AND policyname = 'followed_areas_owner_all'
  ) THEN
    CREATE POLICY followed_areas_owner_all ON followed_areas
      FOR ALL
      USING (auth.uid() = user_id)
      WITH CHECK (auth.uid() = user_id);
  END IF;
END $$;
