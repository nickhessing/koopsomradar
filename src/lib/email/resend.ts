import { Resend } from "resend";
import { getAppUrl, getResendConfig } from "@/lib/env";
import { formatEuroExactFromCents } from "@/lib/billing/products";
import { formatDutchDate } from "@/lib/utils";
import type { InvoiceRecord } from "@/lib/billing/types";

export interface EmailDispatchResult {
  sent: boolean;
  messageId?: string;
  reason?: string;
}

export interface DigestMutationItem {
  kadastraleAanduiding: string;
  bagAdres: string | null;
  actualiteitRechtensituatie: string | null;
}

/**
 * Verstuurt automatisch de gegenereerde B2B PDF-factuur als bijlage via Resend.
 */
export async function sendInvoiceEmail(params: {
  to: string;
  invoice: InvoiceRecord;
  pdfBuffer: Buffer;
}): Promise<EmailDispatchResult> {
  const cfg = getResendConfig();
  if (!cfg.configured || !cfg.apiKey) {
    return { sent: false, reason: "resend_unconfigured" };
  }

  const resend = new Resend(cfg.apiKey);
  const { invoice } = params;

  try {
    const response = await resend.emails.send({
      from: cfg.fromEmail,
      to: [params.to],
      subject: `Factuur ${invoice.invoiceNumber} — KoopsomRadar`,
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; color: #0f172a;">
          <h2 style="margin-bottom: 8px; font-size: 20px;">Bedankt voor je bestelling bij KoopsomRadar</h2>
          <p style="color: #475569; font-size: 14px; line-height: 1.6;">
            In de bijlage vind je de officiële B2B PDF-factuur <strong>${invoice.invoiceNumber}</strong> voor:
          </p>
          <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px 16px; margin: 16px 0;">
            <div style="font-size: 14px; font-weight: 600;">${invoice.description}</div>
            <div style="margin-top: 8px; font-size: 13px; color: #475569;">
              Excl. btw: ${formatEuroExactFromCents(invoice.amountExclVat)} ·
              21% btw: ${formatEuroExactFromCents(invoice.vatAmount)} ·
              <strong>Totaal incl. btw: ${formatEuroExactFromCents(invoice.amountInclVat)}</strong>
            </div>
          </div>
          <p style="color: #475569; font-size: 13px; line-height: 1.6;">
            Je credits zijn direct bijgeschreven in je account en je factuur blijft altijd beschikbaar onder <em>Mijn Omgeving → Facturen</em>.
          </p>
          <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 20px 0;" />
          <p style="color: #94a3b8; font-size: 11px; line-height: 1.5;">
            KoopsomRadar is een onafhankelijke commerciële dienst en maakt geen onderdeel uit van het Kadaster.
          </p>
        </div>
      `,
      attachments: [
        {
          filename: `${invoice.invoiceNumber}.pdf`,
          content: params.pdfBuffer,
        },
      ],
    });

    if (response.error) {
      return { sent: false, reason: response.error.message };
    }

    return { sent: true, messageId: response.data?.id };
  } catch (err) {
    return { sent: false, reason: (err as Error).message };
  }
}

/**
 * Bouwt de AVG- & Kadaster-compliant dagelijkse verzamelmail (Digest Alert).
 * Gebruikt uitsluitend de neutrale formulering "Nieuwe kadastrale mutatie / transactie geregistreerd"
 * zonder enige eigenaarsnamen of persoonsgegevens.
 */
export function buildMutationDigestHtml(params: {
  recipientName?: string | null;
  mutations: DigestMutationItem[];
  appUrl?: string;
}): string {
  const baseUrl = (params.appUrl ?? getAppUrl()).replace(/\/$/, "");
  const count = params.mutations.length;

  const rowsHtml = params.mutations
    .map(
      (m) => `
        <tr>
          <td style="padding: 10px 12px; border-bottom: 1px solid #e2e8f0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 600; font-size: 12px; color: #0f172a;">
            ${m.kadastraleAanduiding}
          </td>
          <td style="padding: 10px 12px; border-bottom: 1px solid #e2e8f0; font-size: 13px; color: #334155;">
            ${m.bagAdres ?? "Kadastraal perceel"}
          </td>
          <td style="padding: 10px 12px; border-bottom: 1px solid #e2e8f0; font-size: 12px; color: #b45309; font-weight: 600; white-space: nowrap;">
            ${formatDutchDate(m.actualiteitRechtensituatie)}
          </td>
        </tr>
      `
    )
    .join("");

  return `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; color: #0f172a; background: #ffffff; padding: 24px;">
      <div style="border-bottom: 1px solid #e2e8f0; padding-bottom: 14px; margin-bottom: 20px;">
        <span style="font-size: 18px; font-weight: 700; color: #0f172a;">Koopsom<span style="color: #2563eb;">Radar</span></span>
        <span style="margin-left: 8px; font-size: 11px; color: #64748b; text-transform: uppercase; letter-spacing: 0.05em;">Dagelijkse Mutatie-Digest</span>
      </div>

      <h2 style="margin: 0 0 8px 0; font-size: 18px; color: #0f172a;">
        ${count} ${count === 1 ? "nieuwe kadastrale mutatie" : "nieuwe kadastrale mutaties"} geregistreerd
      </h2>
      <p style="margin: 0 0 18px 0; font-size: 14px; line-height: 1.6; color: #475569;">
        ${params.recipientName ? `Beste ${params.recipientName},` : "Beste gebruiker,"}
        voor onderstaande gevolgde ${count === 1 ? "perceel" : "percelen"} in jouw portefeuille is een
        <strong>nieuwe kadastrale mutatie / transactie geregistreerd</strong>. Open Mijn Omgeving om de actuele koopsom met 1 klik op te halen (1 credit per perceel).
      </p>

      <table style="width: 100%; border-collapse: collapse; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden;">
        <thead>
          <tr style="background: #f8fafc;">
            <th style="padding: 8px 12px; text-align: left; font-size: 11px; color: #64748b; text-transform: uppercase;">Perceel</th>
            <th style="padding: 8px 12px; text-align: left; font-size: 11px; color: #64748b; text-transform: uppercase;">Locatie</th>
            <th style="padding: 8px 12px; text-align: left; font-size: 11px; color: #64748b; text-transform: uppercase;">Mutatiedatum</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
      </table>

      <div style="margin-top: 22px;">
        <a href="${baseUrl}/dashboard" style="display: inline-block; background: #2563eb; color: #ffffff; text-decoration: none; font-size: 14px; font-weight: 600; padding: 11px 18px; border-radius: 8px;">
          Bekijk mutaties op de portefeuillekaart →
        </a>
      </div>

      <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 24px 0 14px 0;" />
      <p style="margin: 0; font-size: 11px; line-height: 1.5; color: #94a3b8;">
        KoopsomRadar is een onafhankelijke commerciële dienst en maakt geen onderdeel uit van het Kadaster.
        Kaartgegevens: © Kadaster (CC-BY) | BAG. In overeenstemming met de AVG worden geen namen van natuurlijke personen of eigenaren opgeslagen of verzonden.
      </p>
    </div>
  `;
}

/**
 * Verstuurt één gegroepeerde dagelijkse verzamelmail (Digest Alert) per gebruiker via Resend.
 */
export async function sendMutationDigestEmail(params: {
  to: string;
  recipientName?: string | null;
  mutations: DigestMutationItem[];
  appUrl?: string;
}): Promise<EmailDispatchResult & { htmlPreview: string }> {
  const htmlPreview = buildMutationDigestHtml({
    recipientName: params.recipientName,
    mutations: params.mutations,
    appUrl: params.appUrl,
  });

  const cfg = getResendConfig();
  if (!cfg.configured || !cfg.apiKey) {
    return { sent: false, reason: "resend_unconfigured", htmlPreview };
  }

  const resend = new Resend(cfg.apiKey);
  const count = params.mutations.length;

  try {
    const response = await resend.emails.send({
      from: cfg.fromEmail,
      to: [params.to],
      subject: `KoopsomRadar Digest: ${count} nieuwe kadastrale ${
        count === 1 ? "mutatie" : "mutaties"
      } geregistreerd`,
      html: htmlPreview,
    });

    if (response.error) {
      return { sent: false, reason: response.error.message, htmlPreview };
    }

    return { sent: true, messageId: response.data?.id, htmlPreview };
  } catch (err) {
    return { sent: false, reason: (err as Error).message, htmlPreview };
  }
}
