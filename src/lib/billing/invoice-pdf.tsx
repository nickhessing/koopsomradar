import React from "react";
import {
  Document,
  Page,
  StyleSheet,
  Text,
  View,
  renderToBuffer,
} from "@react-pdf/renderer";
import { formatEuroExactFromCents } from "./products";
import type { InvoiceRecord } from "./types";

const styles = StyleSheet.create({
  page: {
    fontFamily: "Helvetica",
    fontSize: 10,
    color: "#0f172a",
    paddingTop: 44,
    paddingBottom: 52,
    paddingHorizontal: 44,
    backgroundColor: "#ffffff",
  },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    paddingBottom: 22,
    borderBottomWidth: 1,
    borderBottomColor: "#e2e8f0",
  },
  brandTitle: {
    fontSize: 20,
    fontFamily: "Helvetica-Bold",
    color: "#0f172a",
    letterSpacing: -0.4,
  },
  brandAccent: {
    color: "#2563eb",
  },
  brandSub: {
    fontSize: 8.5,
    color: "#64748b",
    marginTop: 3,
    textTransform: "uppercase",
    letterSpacing: 0.8,
  },
  invoiceMetaBox: {
    alignItems: "flex-end",
  },
  invoiceHeading: {
    fontSize: 16,
    fontFamily: "Helvetica-Bold",
    color: "#0f172a",
    letterSpacing: 0.5,
  },
  paidBadge: {
    marginTop: 6,
    backgroundColor: "#dcfce7",
    color: "#166534",
    fontSize: 8,
    fontFamily: "Helvetica-Bold",
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderRadius: 4,
  },
  twoColSection: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 22,
    marginBottom: 24,
  },
  colLeft: {
    width: "52%",
  },
  colRight: {
    width: "44%",
  },
  sectionLabel: {
    fontSize: 8,
    fontFamily: "Helvetica-Bold",
    color: "#64748b",
    textTransform: "uppercase",
    letterSpacing: 0.7,
    marginBottom: 6,
  },
  customerName: {
    fontSize: 11,
    fontFamily: "Helvetica-Bold",
    color: "#0f172a",
    marginBottom: 3,
  },
  mutedLine: {
    fontSize: 9.5,
    color: "#334155",
    lineHeight: 1.45,
  },
  metaRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  metaKey: {
    fontSize: 9,
    color: "#64748b",
  },
  metaVal: {
    fontSize: 9,
    fontFamily: "Helvetica-Bold",
    color: "#0f172a",
  },
  table: {
    marginTop: 6,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    borderRadius: 4,
    overflow: "hidden",
  },
  tableHeader: {
    flexDirection: "row",
    backgroundColor: "#f8fafc",
    borderBottomWidth: 1,
    borderBottomColor: "#e2e8f0",
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  tableRow: {
    flexDirection: "row",
    paddingVertical: 10,
    paddingHorizontal: 10,
    alignItems: "center",
  },
  colDesc: { width: "54%" },
  colQty: { width: "10%", textAlign: "right" },
  colExcl: { width: "18%", textAlign: "right" },
  colVat: { width: "18%", textAlign: "right" },
  thText: {
    fontSize: 8,
    fontFamily: "Helvetica-Bold",
    color: "#475569",
    textTransform: "uppercase",
  },
  tdText: {
    fontSize: 9.5,
    color: "#0f172a",
  },
  totalsWrap: {
    marginTop: 16,
    alignItems: "flex-end",
  },
  totalsBox: {
    width: "48%",
    borderTopWidth: 1,
    borderTopColor: "#e2e8f0",
    paddingTop: 10,
  },
  totalRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 5,
  },
  grandTotalRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 6,
    paddingTop: 8,
    borderTopWidth: 1.5,
    borderTopColor: "#0f172a",
  },
  grandTotalLabel: {
    fontSize: 11,
    fontFamily: "Helvetica-Bold",
    color: "#0f172a",
  },
  grandTotalValue: {
    fontSize: 11,
    fontFamily: "Helvetica-Bold",
    color: "#15803d",
  },
  paymentNote: {
    marginTop: 26,
    backgroundColor: "#f8fafc",
    borderWidth: 1,
    borderColor: "#e2e8f0",
    borderRadius: 4,
    padding: 12,
  },
  paymentNoteTitle: {
    fontSize: 9,
    fontFamily: "Helvetica-Bold",
    color: "#0f172a",
    marginBottom: 3,
  },
  paymentNoteText: {
    fontSize: 8.5,
    color: "#475569",
    lineHeight: 1.45,
  },
  footer: {
    position: "absolute",
    bottom: 24,
    left: 44,
    right: 44,
    borderTopWidth: 1,
    borderTopColor: "#e2e8f0",
    paddingTop: 8,
  },
  footerText: {
    fontSize: 7.5,
    color: "#64748b",
    lineHeight: 1.4,
  },
});

function formatNlInvoiceDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("nl-NL", {
    day: "2-digit",
    month: "long",
    year: "numeric",
  }).format(d);
}

function InvoicePdfDocument({ invoice }: { invoice: InvoiceRecord }) {
  const snap = invoice.billingSnapshot;
  const displayCustomer =
    snap.companyName || snap.customerName || snap.billingEmail;
  const cityLine = [snap.postalCode, snap.city].filter(Boolean).join(" ");

  return (
    <Document
      title={`Factuur ${invoice.invoiceNumber}`}
      author="KoopsomRadar B.V."
      subject={`B2B Factuur ${invoice.invoiceNumber}`}
    >
      <Page size="A4" style={styles.page}>
        {/* Header */}
        <View style={styles.headerRow}>
          <View>
            <Text style={styles.brandTitle}>
              Koopsom<Text style={styles.brandAccent}>Radar</Text>
            </Text>
            <Text style={styles.brandSub}>Kadastrale Koopsommen & Monitoring</Text>
          </View>
          <View style={styles.invoiceMetaBox}>
            <Text style={styles.invoiceHeading}>FACTUUR</Text>
            <Text style={styles.paidBadge}>BETAALD VIA MOLLIE</Text>
          </View>
        </View>

        {/* Klant-snapshot (links) + Factuurgegevens (rechts) */}
        <View style={styles.twoColSection}>
          <View style={styles.colLeft}>
            <Text style={styles.sectionLabel}>Factuuradres (onveranderlijke snapshot)</Text>
            <Text style={styles.customerName}>{displayCustomer}</Text>
            {snap.companyName && snap.customerName ? (
              <Text style={styles.mutedLine}>t.a.v. {snap.customerName}</Text>
            ) : null}
            {snap.streetAddress ? (
              <Text style={styles.mutedLine}>{snap.streetAddress}</Text>
            ) : null}
            {cityLine ? (
              <Text style={styles.mutedLine}>
                {cityLine}
                {snap.country ? `, ${snap.country}` : ""}
              </Text>
            ) : null}
            {snap.billingEmail ? (
              <Text style={styles.mutedLine}>{snap.billingEmail}</Text>
            ) : null}
            {snap.kvkNumber ? (
              <Text style={styles.mutedLine}>KvK: {snap.kvkNumber}</Text>
            ) : null}
            {snap.vatNumber ? (
              <Text style={styles.mutedLine}>BTW-nr: {snap.vatNumber}</Text>
            ) : null}
          </View>

          <View style={styles.colRight}>
            <Text style={styles.sectionLabel}>Factuurgegevens</Text>
            <View style={styles.metaRow}>
              <Text style={styles.metaKey}>Factuurnummer</Text>
              <Text style={styles.metaVal}>{invoice.invoiceNumber}</Text>
            </View>
            <View style={styles.metaRow}>
              <Text style={styles.metaKey}>Factuurdatum</Text>
              <Text style={styles.metaVal}>{formatNlInvoiceDate(invoice.createdAt)}</Text>
            </View>
            <View style={styles.metaRow}>
              <Text style={styles.metaKey}>Mollie kenmerk</Text>
              <Text style={styles.metaVal}>{invoice.molliePaymentId}</Text>
            </View>
            <View style={styles.metaRow}>
              <Text style={styles.metaKey}>Leverancier</Text>
              <Text style={styles.metaVal}>KoopsomRadar B.V.</Text>
            </View>
            <View style={styles.metaRow}>
              <Text style={styles.metaKey}>BTW-tarief</Text>
              <Text style={styles.metaVal}>21% (NL hoog tarief)</Text>
            </View>
          </View>
        </View>

        {/* Factuurregels */}
        <View style={styles.table}>
          <View style={styles.tableHeader}>
            <Text style={[styles.thText, styles.colDesc]}>Omschrijving</Text>
            <Text style={[styles.thText, styles.colQty]}>Aantal</Text>
            <Text style={[styles.thText, styles.colExcl]}>Excl. btw</Text>
            <Text style={[styles.thText, styles.colVat]}>21% btw</Text>
          </View>
          <View style={styles.tableRow}>
            <Text style={[styles.tdText, styles.colDesc]}>{invoice.description}</Text>
            <Text style={[styles.tdText, styles.colQty]}>1</Text>
            <Text style={[styles.tdText, styles.colExcl]}>
              {formatEuroExactFromCents(invoice.amountExclVat)}
            </Text>
            <Text style={[styles.tdText, styles.colVat]}>
              {formatEuroExactFromCents(invoice.vatAmount)}
            </Text>
          </View>
        </View>

        {/* Totalen */}
        <View style={styles.totalsWrap}>
          <View style={styles.totalsBox}>
            <View style={styles.totalRow}>
              <Text style={styles.metaKey}>Subtotaal excl. btw</Text>
              <Text style={styles.tdText}>
                {formatEuroExactFromCents(invoice.amountExclVat)}
              </Text>
            </View>
            <View style={styles.totalRow}>
              <Text style={styles.metaKey}>BTW (21%)</Text>
              <Text style={styles.tdText}>
                {formatEuroExactFromCents(invoice.vatAmount)}
              </Text>
            </View>
            <View style={styles.grandTotalRow}>
              <Text style={styles.grandTotalLabel}>Totaal incl. btw</Text>
              <Text style={styles.grandTotalValue}>
                {formatEuroExactFromCents(invoice.amountInclVat)}
              </Text>
            </View>
          </View>
        </View>

        {/* Betaalbevestiging */}
        <View style={styles.paymentNote}>
          <Text style={styles.paymentNoteTitle}>Betaling voldaan</Text>
          <Text style={styles.paymentNoteText}>
            Deze factuur is volledig voldaan via Mollie ({invoice.molliePaymentId}).
            De bijbehorende credits en/of abonnementsrechten zijn direct aan je account
            toegevoegd. Je kunt deze factuur op elk moment opnieuw downloaden onder
            Mijn Omgeving → Facturen.
          </Text>
        </View>

        {/* Juridische footer */}
        <View style={styles.footer} fixed>
          <Text style={styles.footerText}>
            KoopsomRadar B.V. · Onafhankelijke commerciële dienst — maakt geen onderdeel
            uit van het Kadaster. Kaartgegevens: © Kadaster (CC-BY) | BAG.
          </Text>
          <Text style={styles.footerText}>
            AVG-compliant platform: geen opslag of verwerking van eigenaarsnamen van
            natuurlijke personen. Factuurnummer {invoice.invoiceNumber}.
          </Text>
        </View>
      </Page>
    </Document>
  );
}

/**
 * Genereert server-side een B2B PDF-factuur als Buffer via `@react-pdf/renderer`.
 */
export async function renderInvoicePdfBuffer(
  invoice: InvoiceRecord
): Promise<Buffer> {
  const buffer = await renderToBuffer(InvoicePdfDocument({ invoice }));
  return Buffer.from(buffer);
}
