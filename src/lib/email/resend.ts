import { Resend } from "resend";
import { getResendConfig } from "@/lib/env";
import { formatEuroExactFromCents } from "@/lib/billing/products";
import type { InvoiceRecord } from "@/lib/billing/types";

export interface EmailDispatchResult {
  sent: boolean;
  messageId?: string;
  reason?: string;
}

/**
 * Verstuurt automatisch de gegenereerde B2B PDF-factuur als bijlage via Resend.
 * Valt veilig terug op logging wanneer `RESEND_API_KEY` nog niet is ingesteld.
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
