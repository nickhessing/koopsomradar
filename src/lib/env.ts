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

export function getAppUrl(fallbackOrigin?: string): string {
  const envUrl = cleanEnv(process.env.NEXT_PUBLIC_APP_URL);
  if (envUrl) return envUrl.replace(/\/$/, "");
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL.replace(/^https?:\/\//, "").replace(/\/$/, "")}`;
  }
  return (fallbackOrigin ?? "http://localhost:3000").replace(/\/$/, "");
}

export function getMollieConfig() {
  const apiKey = cleanEnv(process.env.MOLLIE_API_KEY);
  const isValidKey = Boolean(
    apiKey && (apiKey.startsWith("test_") || apiKey.startsWith("live_")) && apiKey.length > 10
  );
  return {
    apiKey: isValidKey ? apiKey : undefined,
    webhookUrl: cleanEnv(process.env.MOLLIE_WEBHOOK_URL),
    mode: isValidKey
      ? apiKey!.startsWith("live_")
        ? ("live" as const)
        : ("test" as const)
      : ("demo" as const),
  };
}

export function getResendConfig() {
  const apiKey = cleanEnv(process.env.RESEND_API_KEY);
  const isValidKey = Boolean(apiKey && apiKey.startsWith("re_") && apiKey.length > 8);
  return {
    apiKey: isValidKey ? apiKey : undefined,
    fromEmail:
      cleanEnv(process.env.RESEND_FROM_EMAIL) ??
      "KoopsomRadar <facturen@koopsomradar.nl>",
    configured: isValidKey,
  };
}

export function getQStashConfig() {
  const token = cleanEnv(process.env.QSTASH_TOKEN);
  const currentSigningKey = cleanEnv(process.env.QSTASH_CURRENT_SIGNING_KEY);
  const nextSigningKey = cleanEnv(process.env.QSTASH_NEXT_SIGNING_KEY);
  const cronSecret = cleanEnv(process.env.CRON_SECRET);
  const isTokenValid = Boolean(token && !token.startsWith("eyJ...") && token.length > 12);

  return {
    url: cleanEnv(process.env.QSTASH_URL) ?? "https://qstash.upstash.io",
    token: isTokenValid ? token : undefined,
    currentSigningKey,
    nextSigningKey,
    cronSecret,
    configured: isTokenValid,
    canVerifySignatures: Boolean(currentSigningKey && nextSigningKey),
  };
}
