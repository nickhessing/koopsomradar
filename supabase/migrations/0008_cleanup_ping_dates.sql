-- =============================================================================
-- 0008_cleanup_ping_dates.sql
-- Ruimt eventuele onterecht opgeslagen Altum `/v2/transaction/ping` peildatums
-- (waarbij `latest_transactiedatum` gelijk was aan `last_checked_at::date` ± 2 dagen
-- op niet-ontgrendelde percelen) netjes op, zodat alleen echte verkoopdatums overblijven.
-- =============================================================================

UPDATE parcels p
SET
  latest_transactiedatum = NULL,
  omschrijving = CASE
    WHEN p.omschrijving IS NOT NULL THEN
      NULLIF(
        BTRIM(
          REGEXP_REPLACE(
            p.omschrijving,
            '\s*Laatste geregistreerde verkoopdatum:\s*[^.]+\.',
            '',
            'g'
          )
        ),
        ''
      )
    ELSE NULL
  END,
  last_checked_at = NULL
WHERE p.latest_transactiedatum IS NOT NULL
  AND p.last_checked_at IS NOT NULL
  AND ABS(p.latest_transactiedatum - (p.last_checked_at AT TIME ZONE 'UTC')::date) <= 2
  AND NOT EXISTS (
    SELECT 1
    FROM user_parcel_unlocks u
    WHERE u.parcel_id = p.id
  )
  AND NOT EXISTS (
    SELECT 1
    FROM parcel_price_history h
    WHERE h.parcel_id = p.id
  );
