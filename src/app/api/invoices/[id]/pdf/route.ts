import { NextRequest, NextResponse } from "next/server";
import { getCurrentUserId } from "@/lib/auth/session";
import { getBillingRepository } from "@/lib/billing/repository";
import { renderInvoicePdfBuffer } from "@/lib/billing/invoice-pdf";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const userId = await getCurrentUserId();
    const repo = await getBillingRepository();
    const invoice = await repo.getInvoiceById(userId, id);

    if (!invoice) {
      return NextResponse.json(
        { error: "Factuur niet gevonden" },
        { status: 404 }
      );
    }

    const pdfBuffer = await renderInvoicePdfBuffer(invoice);
    const shouldDownload = request.nextUrl.searchParams.get("download") === "1";

    return new NextResponse(new Uint8Array(pdfBuffer), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${shouldDownload ? "attachment" : "inline"}; filename="${invoice.invoiceNumber}.pdf"`,
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch (err) {
    console.error("[Invoice PDF] Genereren mislukt:", err);
    return NextResponse.json(
      { error: "Kon PDF-factuur niet genereren" },
      { status: 500 }
    );
  }
}
