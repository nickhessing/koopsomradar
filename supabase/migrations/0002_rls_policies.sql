-- =============================================================================
-- KoopsomRadar — Row Level Security (RLS) Policies (Supabase EU / AVG)
-- =============================================================================
-- Opmerking: Prisma server-side queries gebruiken de database-rol / service role
-- voor geautoriseerde backend operaties (transacties, webhooks, cron workers).
-- Deze RLS policies beschermen directe Supabase client/PostgREST toegang zodat
-- gebruikers uitsluitend hun eigen data en ontgrendelde koopsommen kunnen zien.
-- =============================================================================

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE parcels ENABLE ROW LEVEL SECURITY;
ALTER TABLE parcel_price_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_parcel_unlocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE followed_parcels ENABLE ROW LEVEL SECURITY;
ALTER TABLE credit_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'auth' AND p.proname = 'uid'
  ) AND EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'authenticated'
  ) THEN
    -- 1. users: eigen profiel lezen en beperkt bijwerken (geen credits/tier muteren)
    DROP POLICY IF EXISTS "users_select_own" ON users;
    CREATE POLICY "users_select_own"
      ON users FOR SELECT
      USING (auth.uid() = id);

    DROP POLICY IF EXISTS "users_update_own_profile" ON users;
    CREATE POLICY "users_update_own_profile"
      ON users FOR UPDATE
      USING (auth.uid() = id)
      WITH CHECK (auth.uid() = id);

    -- 2. billing_profiles: volledige controle over eigen B2B facturatieprofiel
    DROP POLICY IF EXISTS "billing_profiles_select_own" ON billing_profiles;
    CREATE POLICY "billing_profiles_select_own"
      ON billing_profiles FOR SELECT
      USING (auth.uid() = user_id);

    DROP POLICY IF EXISTS "billing_profiles_insert_own" ON billing_profiles;
    CREATE POLICY "billing_profiles_insert_own"
      ON billing_profiles FOR INSERT
      WITH CHECK (auth.uid() = user_id);

    DROP POLICY IF EXISTS "billing_profiles_update_own" ON billing_profiles;
    CREATE POLICY "billing_profiles_update_own"
      ON billing_profiles FOR UPDATE
      USING (auth.uid() = user_id)
      WITH CHECK (auth.uid() = user_id);

    -- 3. invoices: alleen-lezen voor eigen facturen (creatie uitsluitend server-side)
    DROP POLICY IF EXISTS "invoices_select_own" ON invoices;
    CREATE POLICY "invoices_select_own"
      ON invoices FOR SELECT
      USING (auth.uid() = user_id);

    -- 4. parcels: publieke basisgegevens leesbaar voor geauthenticeerde gebruikers
    --    (NB: koopsom-historie zelf wordt afgeschermd via user_parcel_unlocks)
    DROP POLICY IF EXISTS "parcels_select_authenticated" ON parcels;
    CREATE POLICY "parcels_select_authenticated"
      ON parcels FOR SELECT
      TO authenticated
      USING (true);

    -- 5. parcel_price_history: uitsluitend leesbaar indien gebruiker deze heeft ontgrendeld
    DROP POLICY IF EXISTS "parcel_price_history_select_unlocked" ON parcel_price_history;
    CREATE POLICY "parcel_price_history_select_unlocked"
      ON parcel_price_history FOR SELECT
      USING (
        EXISTS (
          SELECT 1
          FROM user_parcel_unlocks u
          WHERE u.price_history_id = parcel_price_history.id
            AND u.user_id = auth.uid()
        )
      );

    -- 6. user_parcel_unlocks: alleen eigen ontgrendelingen zichtbaar
    DROP POLICY IF EXISTS "user_parcel_unlocks_select_own" ON user_parcel_unlocks;
    CREATE POLICY "user_parcel_unlocks_select_own"
      ON user_parcel_unlocks FOR SELECT
      USING (auth.uid() = user_id);

    -- 7. followed_parcels: gebruiker beheert eigen gevolgde percelen
    DROP POLICY IF EXISTS "followed_parcels_select_own" ON followed_parcels;
    CREATE POLICY "followed_parcels_select_own"
      ON followed_parcels FOR SELECT
      USING (auth.uid() = user_id);

    DROP POLICY IF EXISTS "followed_parcels_insert_own" ON followed_parcels;
    CREATE POLICY "followed_parcels_insert_own"
      ON followed_parcels FOR INSERT
      WITH CHECK (auth.uid() = user_id);

    DROP POLICY IF EXISTS "followed_parcels_update_own" ON followed_parcels;
    CREATE POLICY "followed_parcels_update_own"
      ON followed_parcels FOR UPDATE
      USING (auth.uid() = user_id)
      WITH CHECK (auth.uid() = user_id);

    DROP POLICY IF EXISTS "followed_parcels_delete_own" ON followed_parcels;
    CREATE POLICY "followed_parcels_delete_own"
      ON followed_parcels FOR DELETE
      USING (auth.uid() = user_id);

    -- 8. credit_transactions: alleen-lezen audit log voor eigen account
    DROP POLICY IF EXISTS "credit_transactions_select_own" ON credit_transactions;
    CREATE POLICY "credit_transactions_select_own"
      ON credit_transactions FOR SELECT
      USING (auth.uid() = user_id);

    -- 9. notifications: eigen meldingen lezen en als gelezen markeren
    DROP POLICY IF EXISTS "notifications_select_own" ON notifications;
    CREATE POLICY "notifications_select_own"
      ON notifications FOR SELECT
      USING (auth.uid() = user_id);

    DROP POLICY IF EXISTS "notifications_update_own" ON notifications;
    CREATE POLICY "notifications_update_own"
      ON notifications FOR UPDATE
      USING (auth.uid() = user_id)
      WITH CHECK (auth.uid() = user_id);
  END IF;
END $$;
