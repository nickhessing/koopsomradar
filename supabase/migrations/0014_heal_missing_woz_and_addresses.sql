-- =============================================================================
-- 0014_heal_missing_woz_and_addresses.sql
-- Eenmalige zelfhelende opschoning voor bestaande gevolgde/gekochte percelen
-- waarvan de WOZ-waarde eerder leeg bleef (bijv. door ontbrekend postcode/huisnummer
-- uit BAG-centroid fallback of korte API-timeout).
--
-- Zet `woz_fetched_at = NULL` (en `enriched_at = NULL` indien adres ontbreekt) zodat
-- de slimme achtergrondwachtrij deze percelen direct en beleefd herstelt.
-- Volledig kale PostgreSQL 16 en 100% idempotent.
-- =============================================================================

UPDATE public.parcels p
SET
  woz_fetched_at = NULL,
  enriched_at = CASE
    WHEN p.postcode IS NULL OR p.huisnummer IS NULL THEN NULL
    ELSE p.enriched_at
  END
WHERE p.woz_waarde_euro IS NULL
  AND p.woz_fetched_at IS NOT NULL
  AND (
    EXISTS (SELECT 1 FROM public.followed_parcels fp WHERE fp.parcel_id = p.id)
    OR EXISTS (SELECT 1 FROM public.user_parcel_unlocks upu WHERE upu.parcel_id = p.id)
  );

UPDATE public.parcel_source_state pss
SET
  next_refresh_at = NOW(),
  status = 'ok',
  consecutive_failures = 0,
  updated_at = NOW()
WHERE pss.source = 'altum_woz'
  AND EXISTS (
    SELECT 1
    FROM public.parcels p
    WHERE p.id = pss.parcel_id
      AND p.woz_waarde_euro IS NULL
      AND (
        EXISTS (SELECT 1 FROM public.followed_parcels fp WHERE fp.parcel_id = p.id)
        OR EXISTS (SELECT 1 FROM public.user_parcel_unlocks upu WHERE upu.parcel_id = p.id)
      )
  );
