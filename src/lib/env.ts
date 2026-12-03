/**
 * Centrale environment-resolver voor Vercel (Production & Preview) en lokale ontwikkeling.
 * Ondersteunt zowel standaard KoopsomRadar env-namen als Vercel Marketplace / Supabase varianten.
 */

function cleanEnv(value?: string): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (trimmed.includes("[PROJECT-REF]") || trimmed.includes("....")) {
    return undefined;
  }
  return trimmed;
}

/**
 * Geeft de beste runtime database-URL terug voor serverless (voorkeur voor pooled PgBouncer/Supavisor).
 */
export function getRuntimeDatabaseUrl(): string | undefined {
  return (
    cleanEnv(process.env.DATABASE_URL_POOLED) ??
    cleanEnv(process.env.DATABASE_URL) ??
    cleanEnv(process.env.POSTGRES_URL) ??
    cleanEnv(process.env.PRISMA_DATABASE_URL)
  );
}

/**
 * Geeft de directe (non-pooled) database-URL terug voor migraties.
 */
export function getDirectDatabaseUrl(): string | undefined {
  return (
    cleanEnv(process.env.DIRECT_URL) ??
    cleanEnv(process.env.POSTGRES_URL) ??
    cleanEnv(process.env.DATABASE_URL)
  );
}

export function getSupabaseConfig() {
  const url =
    cleanEnv(process.env.NEXT_PUBLIC_SUPABASE_URL) ??
    cleanEnv(process.env.SUPABASE_URL);

  const publishableKey =
    cleanEnv(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) ??
    cleanEnv(process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) ??
    cleanEnv(process.env.supabase_Publishable_key);

  const secretKey =
    cleanEnv(process.env.SUPABASE_SERVICE_ROLE_KEY) ??
    cleanEnv(process.env.SUPABASE_SECRET_KEY) ??
    cleanEnv(process.env.supabase_Secret_keys);

  return {
    url,
    publishableKey,
    secretKey,
    hasClientPublicKey: Boolean(
      cleanEnv(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) ??
        cleanEnv(process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)
    ),
  };
}

export function getUpstashRedisConfig() {
  const url = cleanEnv(process.env.UPSTASH_REDIS_REST_URL);
  const token = cleanEnv(process.env.UPSTASH_REDIS_REST_TOKEN);
  return {
    url,
    token,
    configured: Boolean(url && token),
  };
}
