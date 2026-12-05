-- =============================================================================
-- 0013_ep_online_bulk_mirror.sql
-- Compacte lokale mirror voor RVO EP-Online energielabels (`ep_energy_labels`)
-- plus synchronisatie-watermark (`ep_sync_state`) voor dagelijkse mutatiebestanden
-- (~350 KB/dag) en optionele maandelijkse bulk-import (regionaal of landelijk).
--
-- Bewust compact ontworpen (~65 bytes/rij i.p.v. ~600 bytes/rij door alleen
-- de 7 relevante kernkolommen op te slaan). Volledig kale PostgreSQL 16 & idempotent.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.ep_energy_labels (
  lookup_key             TEXT PRIMARY KEY,
  bag_verblijfsobject_id TEXT,
  postcode               TEXT,
  huisnummer             TEXT,
  energielabel           TEXT NOT NULL,
  geldig_tot             DATE,
  woningtype             TEXT,
  registratiedatum       DATE,
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ep_energy_labels_vbo
  ON public.ep_energy_labels (bag_verblijfsobject_id)
  WHERE bag_verblijfsobject_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_ep_energy_labels_postcode_hnr
  ON public.ep_energy_labels (postcode, huisnummer)
  WHERE postcode IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.ep_sync_state (
  id                     TEXT PRIMARY KEY DEFAULT 'default',
  last_mutation_date     DATE,
  last_mutation_seq      BIGINT,
  last_total_file        TEXT,
  rows_indexed           BIGINT NOT NULL DEFAULT 0,
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.ep_sync_state (id)
VALUES ('default')
ON CONFLICT (id) DO NOTHING;
