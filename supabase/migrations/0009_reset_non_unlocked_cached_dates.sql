-- =============================================================================
-- 0009_reset_non_unlocked_cached_dates.sql
-- Ruimt eerder in mock- of overgangsmodus opgeslagen `latest_transactiedatum`
-- waarden op voor percelen zonder geverifieerde ontgrendeling, zodat de volgende
-- opvraging direct de echte live datum bij Altum AI / Kadaster ophaalt.
-- =============================================================================

UPDATE parcels p
SET
  latest_transactiedatum = NULL,
  last_checked_at = NULL,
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
  END
WHERE p.latest_transactiedatum IS NOT NULL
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
