-- =============================================================================
-- KoopsomRadar — Initial PostgreSQL & SaaS Schema (Fase 1)
-- Target: PostgreSQL 14+ (Prisma Postgres / Supabase / Neon / Docker)
-- Uniform Spatial Projection: EPSG:3857 (Web Mercator) via centroid_x / centroid_y
-- =============================================================================

DO $$ BEGIN
  CREATE EXTENSION IF NOT EXISTS pgcrypto;
EXCEPTION
  WHEN OTHERS THEN NULL;
END $$;

-- -----------------------------------------------------------------------------
-- Enums
-- -----------------------------------------------------------------------------
DO $$ BEGIN
  CREATE TYPE subscription_tier AS ENUM ('free', 'pro');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE credit_transaction_type AS ENUM (
    'bundle_purchase',
    'subscription_grant',
    'lookup',
    'refund'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- -----------------------------------------------------------------------------
-- 1. users
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email                  TEXT NOT NULL UNIQUE,
  name                   TEXT,
  credits_balance        INTEGER NOT NULL DEFAULT 0 CHECK (credits_balance >= 0),
  subscription_tier      subscription_tier NOT NULL DEFAULT 'free',
  mollie_customer_id     TEXT UNIQUE,
  mollie_subscription_id TEXT UNIQUE,
  subscription_status    TEXT,
  current_period_end     TIMESTAMPTZ,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- -----------------------------------------------------------------------------
-- 2. billing_profiles (B2B facturatieprofiel)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS billing_profiles (
  user_id        UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  company_name   TEXT,
  kvk_number     TEXT,
  vat_number     TEXT,
  street_address TEXT,
  postal_code    TEXT,
  city           TEXT,
  country        TEXT NOT NULL DEFAULT 'NL',
  billing_email  TEXT
);

-- -----------------------------------------------------------------------------
-- 3. invoices (Oplopende factuurnummers INV-YYYY-XXXX & JSONB snapshot)
-- -----------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS invoice_number_seq START WITH 1 INCREMENT BY 1;

CREATE TABLE IF NOT EXISTS invoices (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number    TEXT NOT NULL UNIQUE,
  user_id           UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  mollie_payment_id TEXT NOT NULL UNIQUE,
  description       TEXT NOT NULL,
  amount_excl_vat   INTEGER NOT NULL CHECK (amount_excl_vat >= 0),
  vat_amount        INTEGER NOT NULL CHECK (vat_amount >= 0),
  amount_incl_vat   INTEGER NOT NULL CHECK (amount_incl_vat >= 0),
  billing_snapshot  JSONB NOT NULL,
  pdf_url           TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_invoices_user_id ON invoices(user_id);

-- -----------------------------------------------------------------------------
-- 4. parcels (Lichtgewicht spatial opslag: EPSG:3857 centroid_x/centroid_y + B-Tree)
--    Geen zware polygonen (PDOK BRK Vector Tiles renderen geometrie client-side)
--    Geen eigenaarsnamen of persoonsgegevens (AVG & Kadaster Voorwaarden)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS parcels (
  id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kadastrale_aanduiding       TEXT NOT NULL UNIQUE,
  bag_adres                   TEXT,
  postcode                    TEXT,
  huisnummer                  TEXT,
  centroid_x                  DOUBLE PRECISION NOT NULL DEFAULT 544764.2,
  centroid_y                  DOUBLE PRECISION NOT NULL DEFAULT 6867782.4,
  latest_koopsom              BIGINT,
  latest_transactiedatum      DATE,
  actualiteit_rechtensituatie TIMESTAMPTZ,
  last_checked_at             TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_parcels_centroid_xy
  ON parcels (centroid_x, centroid_y);

CREATE INDEX IF NOT EXISTS idx_parcels_last_checked_at
  ON parcels (last_checked_at);

-- -----------------------------------------------------------------------------
-- 5. parcel_price_history (Dataminimalisatie: geen ruwe API-dumps/eigenaren)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS parcel_price_history (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parcel_id             UUID NOT NULL REFERENCES parcels(id) ON DELETE CASCADE,
  koopsom               BIGINT NOT NULL CHECK (koopsom >= 0),
  transactiedatum       DATE NOT NULL,
  rechtensituatie_datum DATE NOT NULL,
  fetched_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_parcel_price_history_parcel_rechtensituatie
    UNIQUE (parcel_id, rechtensituatie_datum)
);

CREATE INDEX IF NOT EXISTS idx_parcel_price_history_parcel_id
  ON parcel_price_history(parcel_id);

-- -----------------------------------------------------------------------------
-- 6. user_parcel_unlocks (Gebruikersgebonden ontgrendeling)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_parcel_unlocks (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parcel_id        UUID NOT NULL REFERENCES parcels(id) ON DELETE CASCADE,
  price_history_id UUID NOT NULL REFERENCES parcel_price_history(id) ON DELETE CASCADE,
  unlocked_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_user_parcel_unlocks_user_price_history
    UNIQUE (user_id, price_history_id)
);

CREATE INDEX IF NOT EXISTS idx_user_parcel_unlocks_user_parcel
  ON user_parcel_unlocks(user_id, parcel_id);

-- -----------------------------------------------------------------------------
-- 7. followed_parcels (+ Partial Index voor ongelezen mutaties)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS followed_parcels (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parcel_id           UUID NOT NULL REFERENCES parcels(id) ON DELETE CASCADE,
  has_unread_mutation BOOLEAN NOT NULL DEFAULT FALSE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_followed_parcels_user_parcel
    UNIQUE (user_id, parcel_id)
);

CREATE INDEX IF NOT EXISTS idx_unread_mutations
  ON followed_parcels(user_id)
  WHERE has_unread_mutation = true;

CREATE INDEX IF NOT EXISTS idx_followed_parcels_parcel_id
  ON followed_parcels(parcel_id);

-- -----------------------------------------------------------------------------
-- 8. credit_transactions (Audit trail van credit mutaties)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS credit_transactions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount      INTEGER NOT NULL,
  type        credit_transaction_type NOT NULL,
  invoice_id  UUID REFERENCES invoices(id) ON DELETE SET NULL,
  description TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_credit_transactions_user_id
  ON credit_transactions(user_id);

-- -----------------------------------------------------------------------------
-- 9. notifications (In-app mutatie- en systeemmeldingen zonder persoonsgegevens)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notifications (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parcel_id  UUID REFERENCES parcels(id) ON DELETE SET NULL,
  title      TEXT NOT NULL,
  message    TEXT NOT NULL,
  is_read    BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_id
  ON notifications(user_id);
