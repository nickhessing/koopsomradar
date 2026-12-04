-- =============================================================================
-- 0012_data_platform_architecture.sql
-- Professionele datastromen: per-bron watermarks & refresh-scheduling,
-- onveranderlijke CDC-historie (parcel_events), slimme meldingsvoorkeuren,
-- exactly-once transactional outbox (notification_deliveries) en persistente
-- pipeline-observability (pipeline_runs).
--
-- Volledig kale PostgreSQL 16 (geen PostGIS) en 100% idempotent.
-- =============================================================================

-- 1. Per-bron watermarks, content-hash (CDC) & adaptieve refresh-scheduling
CREATE TABLE IF NOT EXISTS public.parcel_source_state (
  parcel_id            UUID NOT NULL REFERENCES public.parcels(id) ON DELETE CASCADE,
  source               TEXT NOT NULL,
  last_fetched_at      TIMESTAMPTZ,
  last_changed_at      TIMESTAMPTZ,
  next_refresh_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  content_hash         TEXT,
  status               TEXT NOT NULL DEFAULT 'ok',
  consecutive_failures INT NOT NULL DEFAULT 0,
  last_error           TEXT,
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (parcel_id, source),
  CONSTRAINT chk_parcel_source_state_source
    CHECK (source IN ('altum_ping', 'altum_woz', 'pdok_bag', 'ep_online')),
  CONSTRAINT chk_parcel_source_state_status
    CHECK (status IN ('ok', 'not_found', 'rate_limited', 'error', 'disabled'))
);

CREATE INDEX IF NOT EXISTS idx_parcel_source_state_due
  ON public.parcel_source_state (source, next_refresh_at)
  WHERE status <> 'disabled';

-- 2. Onveranderlijke domein-events / Change Data Capture (historie & notificatiebron)
CREATE TABLE IF NOT EXISTS public.parcel_events (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parcel_id      UUID NOT NULL REFERENCES public.parcels(id) ON DELETE CASCADE,
  event_type     TEXT NOT NULL,
  event_date     DATE NOT NULL,
  dedupe_key     TEXT NOT NULL,
  previous_value JSONB,
  new_value      JSONB NOT NULL,
  source         TEXT NOT NULL,
  detected_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_parcel_events_dedupe_key UNIQUE (dedupe_key),
  CONSTRAINT chk_parcel_events_type
    CHECK (event_type IN (
      'transaction_detected',
      'woz_updated',
      'energielabel_changed',
      'surface_area_changed'
    ))
);

CREATE INDEX IF NOT EXISTS idx_parcel_events_parcel_detected
  ON public.parcel_events (parcel_id, detected_at DESC);

CREATE INDEX IF NOT EXISTS idx_parcel_events_detected
  ON public.parcel_events (detected_at DESC);

-- 3. Meldingsvoorkeuren per gebruiker (cadans, event-filters, WOZ-drempel, stille uren)
CREATE TABLE IF NOT EXISTS public.notification_preferences (
  user_id                     UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  in_app_enabled              BOOLEAN NOT NULL DEFAULT true,
  email_cadence               TEXT NOT NULL DEFAULT 'daily_digest',
  notify_transactions         BOOLEAN NOT NULL DEFAULT true,
  notify_woz_updates          BOOLEAN NOT NULL DEFAULT true,
  notify_energielabel_changes BOOLEAN NOT NULL DEFAULT false,
  notify_followed_areas       BOOLEAN NOT NULL DEFAULT true,
  min_woz_change_pct          DOUBLE PRECISION NOT NULL DEFAULT 0,
  quiet_hours_start           SMALLINT,
  quiet_hours_end             SMALLINT,
  digest_hour_cet             SMALLINT NOT NULL DEFAULT 7,
  updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_notification_preferences_cadence
    CHECK (email_cadence IN ('instant', 'daily_digest', 'weekly_digest', 'off'))
);

-- 4. Transactional Outbox voor gegarandeerde exactly-once aflevering (e-mail & in-app)
CREATE TABLE IF NOT EXISTS public.notification_deliveries (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  event_id            UUID REFERENCES public.parcel_events(id) ON DELETE CASCADE,
  parcel_id           UUID REFERENCES public.parcels(id) ON DELETE SET NULL,
  channel             TEXT NOT NULL,
  dedupe_key          TEXT NOT NULL,
  status              TEXT NOT NULL DEFAULT 'pending',
  attempts            INT NOT NULL DEFAULT 0,
  scheduled_for       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at             TIMESTAMPTZ,
  provider_message_id TEXT,
  last_error          TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_notification_deliveries_dedupe_key UNIQUE (dedupe_key),
  CONSTRAINT chk_notification_deliveries_channel
    CHECK (channel IN ('in_app', 'email_instant', 'email_digest')),
  CONSTRAINT chk_notification_deliveries_status
    CHECK (status IN ('pending', 'sent', 'skipped', 'failed'))
);

CREATE INDEX IF NOT EXISTS idx_notification_deliveries_pending
  ON public.notification_deliveries (channel, scheduled_for)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_notification_deliveries_user_created
  ON public.notification_deliveries (user_id, created_at DESC);

-- 5. Persistente Pipeline-runs (overleeft serverless cold starts)
CREATE TABLE IF NOT EXISTS public.pipeline_runs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pipeline_name   TEXT NOT NULL,
  trigger_source  TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'running',
  items_scanned   INT NOT NULL DEFAULT 0,
  items_updated   INT NOT NULL DEFAULT 0,
  events_emitted  INT NOT NULL DEFAULT 0,
  deliveries_sent INT NOT NULL DEFAULT 0,
  error_count     INT NOT NULL DEFAULT 0,
  metrics_json    JSONB NOT NULL DEFAULT '{}'::jsonb,
  started_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at     TIMESTAMPTZ,
  CONSTRAINT chk_pipeline_runs_status
    CHECK (status IN ('running', 'completed', 'partial', 'failed'))
);

CREATE INDEX IF NOT EXISTS idx_pipeline_runs_name_started
  ON public.pipeline_runs (pipeline_name, started_at DESC);

-- 6. Verrijk bestaande notifications-tabel met event_type, event_id en idempotente dedupe_key
ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS event_type TEXT NOT NULL DEFAULT 'transaction_detected';

ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS event_id UUID REFERENCES public.parcel_events(id) ON DELETE SET NULL;

ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS dedupe_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_dedupe_key
  ON public.notifications (dedupe_key)
  WHERE dedupe_key IS NOT NULL;

-- 7. Backfill initiële source-watermarks voor bestaande verrijkte percelen (idempotent)
INSERT INTO public.parcel_source_state (
  parcel_id, source, last_fetched_at, next_refresh_at, status, updated_at
)
SELECT
  p.id,
  'altum_ping',
  p.last_checked_at,
  COALESCE(p.last_checked_at + INTERVAL '24 hours', NOW()),
  'ok',
  NOW()
FROM public.parcels p
WHERE p.last_checked_at IS NOT NULL
ON CONFLICT (parcel_id, source) DO NOTHING;

INSERT INTO public.parcel_source_state (
  parcel_id, source, last_fetched_at, next_refresh_at, status, updated_at
)
SELECT
  p.id,
  'altum_woz',
  p.woz_fetched_at,
  COALESCE(p.woz_fetched_at + INTERVAL '180 days', NOW()),
  'ok',
  NOW()
FROM public.parcels p
WHERE p.woz_fetched_at IS NOT NULL
ON CONFLICT (parcel_id, source) DO NOTHING;

INSERT INTO public.parcel_source_state (
  parcel_id, source, last_fetched_at, next_refresh_at, status, updated_at
)
SELECT
  p.id,
  'pdok_bag',
  p.enriched_at,
  COALESCE(p.enriched_at + INTERVAL '180 days', NOW()),
  'ok',
  NOW()
FROM public.parcels p
WHERE p.enriched_at IS NOT NULL
ON CONFLICT (parcel_id, source) DO NOTHING;
