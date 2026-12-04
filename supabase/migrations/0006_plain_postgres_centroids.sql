-- =============================================================================
-- Migration 0006: Native PostgreSQL EPSG:3857 centroid_x / centroid_y kolommen
-- =============================================================================
-- Zorgt dat zowel bestaande PostGIS-databases (met legacy `centroid`-kolom) als
-- standaard PostgreSQL-databases (Prisma Postgres, Neon, Vercel Postgres) zonder
-- PostGIS-extensie identiek werken met snelle B-Tree bounding-box indexering.
-- =============================================================================

ALTER TABLE parcels
  ADD COLUMN IF NOT EXISTS centroid_x DOUBLE PRECISION NOT NULL DEFAULT 544764.2,
  ADD COLUMN IF NOT EXISTS centroid_y DOUBLE PRECISION NOT NULL DEFAULT 6867782.4;

CREATE INDEX IF NOT EXISTS idx_parcels_centroid_xy
  ON parcels (centroid_x, centroid_y);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'parcels'
      AND column_name = 'centroid'
  ) THEN
    -- Maak legacy PostGIS centroid-kolom nullable zodat inserts zonder ST_MakePoint slagen
    EXECUTE 'ALTER TABLE parcels ALTER COLUMN centroid DROP NOT NULL';

    -- Vul centroid_x / centroid_y vanuit bestaande PostGIS-punten als PostGIS actief is
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis') THEN
      EXECUTE '
        UPDATE parcels
        SET centroid_x = ST_X(centroid),
            centroid_y = ST_Y(centroid)
        WHERE centroid IS NOT NULL
          AND centroid_x = 544764.2
          AND centroid_y = 6867782.4
      ';
    END IF;
  END IF;
END $$;
