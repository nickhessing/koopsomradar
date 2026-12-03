import { headers } from "next/headers";

/**
 * Standaard demo-gebruiker (UUID v4) zolang Supabase Auth nog niet verplicht is
 * gekoppeld in lokale/preview modus. In productie leest deze helper de
 * geauthenticeerde gebruikers-ID uit de sessie/middleware.
 */
export const DEMO_USER_ID = "00000000-0000-4000-8000-000000000001";

export async function getCurrentUserId(): Promise<string> {
  try {
    const hdrs = await headers();
    const headerUserId = hdrs.get("x-user-id");
    if (headerUserId && /^[0-9a-f-]{36}$/i.test(headerUserId)) {
      return headerUserId;
    }
  } catch {
    // Buiten request-context terugvallen op demo-gebruiker
  }
  return DEMO_USER_ID;
}
