import type { InvoiceDocument } from "../types.js";

const PAGE_W = 595.28; // A4 width in pt
const PAGE_H = 841.89; // A4 height in pt
const MARGIN_X = 48;

function currencySymbol(code: InvoiceDocument["currency"]): string {
  switch (code) {
    case "AUD":
      return "A$";
    case "EUR":
      return "EUR ";
    case "GBP":
      return "GBP ";
    default:
      return "$";
  }
}

function fmtMoney(amount: number, currency: InvoiceDocument["currency"]): string {
  return `${currencySymbol(currency)}${amount.toFixed(2)}`;
}

/**
 * Escapes printable ASCII text for PDF literal strings (Helvetica WinAnsi safe).
 */
function pdfText(input: string): string {
  const ascii = input
    .replace(/[\u2014\u2013]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[^\x20-\x7e]/g, " ");
  return ascii.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function approxTextWidth(text: string, fontSize: number, bold = false): number {
  const factor = bold ? 0.56 : 0.52;
  return text.length * fontSize * factor;
}

function wrapText(text: string, maxChars: number): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if (!cur) {
      cur = w;
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur += ` ${w}`;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines.length > 0 ? lines : [""];
}

class PdfPageBuilder {
  private ops: string[] = [];

  fillRect(x: number, y: number, w: number, h: number, r: number, g: number, b: number): void {
    this.ops.push(`q ${r} ${g} ${b} rg ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f Q`);
  }

  line(x1: number, y1: number, x2: number, y2: number, r = 0.85, g = 0.87, b = 0.9, width = 0.75): void {
    this.ops.push(
      `q ${width} w ${r} ${g} ${b} RG ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S Q`,
    );
  }

  text(
    str: string,
    x: number,
    y: number,
    opts?: { size?: number; bold?: boolean; color?: [number, number, number]; align?: "left" | "right" },
  ): void {
    const size = opts?.size ?? 10;
    const bold = opts?.bold ?? false;
    const [r, g, b] = opts?.color ?? [0.1, 0.12, 0.16];
    const font = bold ? "F2" : "F1";
    const safe = pdfText(str);
    const drawX =
      opts?.align === "right" ? x - approxTextWidth(str, size, bold) : x;
    this.ops.push(
      `BT /${font} ${size} Tf ${r} ${g} ${b} rg 1 0 0 1 ${drawX.toFixed(2)} ${y.toFixed(2)} Tm (${safe}) Tj ET`,
    );
  }

  buildStream(): string {
    return this.ops.join("\n");
  }
}

/**
 * Generates a valid, self-contained PDF 1.4 binary buffer with zero external dependencies.
 */
export function generateInvoicePdf(doc: InvoiceDocument): Buffer {
  const pages: PdfPageBuilder[] = [];
  const p1 = new PdfPageBuilder();
  pages.push(p1);

  const rightX = PAGE_W - MARGIN_X;

  // Top accent bar
  p1.fillRect(0, PAGE_H - 10, PAGE_W, 10, 0.09, 0.36, 0.76);

  // Header: Seller (left) & INVOICE title (right)
  p1.text(doc.seller.name || "Independent Software Studio", MARGIN_X, PAGE_H - 52, {
    size: 16,
    bold: true,
    color: [0.07, 0.09, 0.14],
  });
  let sellerY = PAGE_H - 70;
  if (doc.seller.email) {
    p1.text(doc.seller.email, MARGIN_X, sellerY, { size: 9, color: [0.35, 0.4, 0.48] });
    sellerY -= 13;
  }
  if (doc.seller.taxId) {
    p1.text(`Tax ID / ABN: ${doc.seller.taxId}`, MARGIN_X, sellerY, { size: 9, color: [0.35, 0.4, 0.48] });
    sellerY -= 13;
  }
  if (doc.seller.address) {
    for (const line of wrapText(doc.seller.address, 48)) {
      p1.text(line, MARGIN_X, sellerY, { size: 9, color: [0.35, 0.4, 0.48] });
      sellerY -= 12;
    }
  }

  p1.text("INVOICE", rightX, PAGE_H - 52, {
    size: 22,
    bold: true,
    color: [0.09, 0.36, 0.76],
    align: "right",
  });
  p1.text(`Invoice #: ${doc.invoiceNumber}`, rightX, PAGE_H - 72, {
    size: 9.5,
    bold: true,
    align: "right",
  });
  p1.text(`Issued: ${doc.issueDate}`, rightX, PAGE_H - 86, {
    size: 9,
    color: [0.35, 0.4, 0.48],
    align: "right",
  });
  p1.text(`Due: ${doc.dueDate}`, rightX, PAGE_H - 99, {
    size: 9,
    color: [0.35, 0.4, 0.48],
    align: "right",
  });
  p1.text(`Period: ${doc.periodLabel}`, rightX, PAGE_H - 112, {
    size: 8.5,
    color: [0.42, 0.47, 0.54],
    align: "right",
  });

  // Divider
  let y = Math.min(sellerY - 12, PAGE_H - 132);
  p1.line(MARGIN_X, y, rightX, y);
  y -= 22;

  // Bill To block
  p1.text("BILL TO", MARGIN_X, y, { size: 8.5, bold: true, color: [0.42, 0.47, 0.54] });
  p1.text("AMOUNT DUE", rightX, y, { size: 8.5, bold: true, color: [0.42, 0.47, 0.54], align: "right" });
  y -= 16;

  p1.text(doc.client.company || doc.client.name, MARGIN_X, y, { size: 12, bold: true });
  p1.text(fmtMoney(doc.total, doc.currency), rightX, y - 2, {
    size: 16,
    bold: true,
    color: [0.09, 0.36, 0.76],
    align: "right",
  });
  y -= 15;
  if (doc.client.company && doc.client.name) {
    p1.text(`Attn: ${doc.client.name}`, MARGIN_X, y, { size: 9.5, color: [0.25, 0.3, 0.38] });
    y -= 13;
  }
  if (doc.client.email) {
    p1.text(doc.client.email, MARGIN_X, y, { size: 9, color: [0.35, 0.4, 0.48] });
    y -= 13;
  }
  if (doc.client.address) {
    for (const line of wrapText(doc.client.address, 54)) {
      p1.text(line, MARGIN_X, y, { size: 9, color: [0.35, 0.4, 0.48] });
      y -= 12;
    }
  }

  y -= 18;

  // Table header
  p1.fillRect(MARGIN_X, y - 6, rightX - MARGIN_X, 22, 0.95, 0.96, 0.98);
  p1.text("DESCRIPTION", MARGIN_X + 8, y + 2, { size: 8.5, bold: true, color: [0.25, 0.3, 0.38] });
  p1.text("QTY / USAGE", rightX - 115, y + 2, { size: 8.5, bold: true, color: [0.25, 0.3, 0.38], align: "right" });
  p1.text("AMOUNT", rightX - 12, y + 2, { size: 8.5, bold: true, color: [0.25, 0.3, 0.38], align: "right" });
  y -= 24;

  // Line items
  for (const item of doc.lineItems) {
    if (y < 175) break;
    p1.text(item.description.slice(0, 62), MARGIN_X + 8, y, { size: 10, bold: true });
    p1.text(item.quantity, rightX - 115, y, { size: 9, color: [0.3, 0.35, 0.42], align: "right" });
    p1.text(fmtMoney(item.amount, doc.currency), rightX - 8, y, { size: 10, bold: true, align: "right" });
    y -= 13;
    if (item.detail) {
      p1.text(item.detail.slice(0, 82), MARGIN_X + 8, y, { size: 8.5, color: [0.42, 0.47, 0.54] });
      y -= 12;
    }
    p1.line(MARGIN_X, y + 3, rightX, y + 3, 0.92, 0.93, 0.95, 0.5);
    y -= 12;
  }

  // Totals box
  y -= 8;
  const sumLabelX = rightX - 165;
  p1.text("Subtotal", sumLabelX, y, { size: 9.5, color: [0.35, 0.4, 0.48] });
  p1.text(fmtMoney(doc.subtotal, doc.currency), rightX - 8, y, { size: 9.5, align: "right" });
  y -= 16;

  if (doc.taxPercent > 0) {
    p1.text(`${doc.taxLabel} (${doc.taxPercent}%)`, sumLabelX, y, { size: 9.5, color: [0.35, 0.4, 0.48] });
    p1.text(fmtMoney(doc.taxAmount, doc.currency), rightX - 8, y, { size: 9.5, align: "right" });
    y -= 18;
  }

  y -= 10;
  p1.fillRect(sumLabelX - 8, y - 7, rightX - sumLabelX + 8, 24, 0.93, 0.96, 1.0);
  p1.text(`TOTAL (${doc.currency})`, sumLabelX, y + 1, { size: 11, bold: true, color: [0.09, 0.36, 0.76] });
  p1.text(fmtMoney(doc.total, doc.currency), rightX - 8, y + 1, {
    size: 11,
    bold: true,
    color: [0.09, 0.36, 0.76],
    align: "right",
  });
  y -= 36;

  // Payment details & Notes
  if (doc.seller.paymentDetails) {
    p1.text("PAYMENT DETAILS", MARGIN_X, y, { size: 8.5, bold: true, color: [0.42, 0.47, 0.54] });
    y -= 14;
    for (const line of wrapText(doc.seller.paymentDetails, 86)) {
      p1.text(line, MARGIN_X, y, { size: 9, color: [0.22, 0.27, 0.34] });
      y -= 12;
    }
  }
  if (doc.notes) {
    y -= 8;
    p1.text("NOTES", MARGIN_X, y, { size: 8.5, bold: true, color: [0.42, 0.47, 0.54] });
    y -= 14;
    for (const line of wrapText(doc.notes, 86)) {
      p1.text(line, MARGIN_X, y, { size: 9, color: [0.22, 0.27, 0.34] });
      y -= 12;
    }
  }

  // Free tier watermark footer (completely absent in Pro)
  if (!doc.isPro) {
    p1.fillRect(MARGIN_X, 26, rightX - MARGIN_X, 24, 0.98, 0.95, 0.88);
    p1.text(
      "Generated with PromptBill Free - Unlock Pro ($19 one-time) at danielneuron.github.io/promptbill",
      MARGIN_X + 10,
      35,
      { size: 8.2, bold: true, color: [0.55, 0.34, 0.05] },
    );
  }

  // Optional Page 2: Sanitized AI Compute Audit Appendix (Pro only)
  if (doc.isPro && doc.includeAuditAppendix && doc.auditEntries.length > 0) {
    const p2 = new PdfPageBuilder();
    pages.push(p2);
    p2.fillRect(0, PAGE_H - 10, PAGE_W, 10, 0.09, 0.36, 0.76);
    p2.text("AI COMPUTE AUDIT APPENDIX (SANITIZED)", MARGIN_X, PAGE_H - 48, {
      size: 14,
      bold: true,
      color: [0.07, 0.09, 0.14],
    });
    p2.text(
      `Invoice #${doc.invoiceNumber} | No source code or prompts included | Period: ${doc.periodLabel}`,
      MARGIN_X,
      PAGE_H - 65,
      { size: 8.5, color: [0.42, 0.47, 0.54] },
    );

    let ay = PAGE_H - 92;
    p2.fillRect(MARGIN_X, ay - 5, rightX - MARGIN_X, 20, 0.95, 0.96, 0.98);
    p2.text("DATE", MARGIN_X + 6, ay + 2, { size: 8, bold: true });
    p2.text("REPOSITORY", MARGIN_X + 76, ay + 2, { size: 8, bold: true });
    p2.text("MODEL", MARGIN_X + 215, ay + 2, { size: 8, bold: true });
    p2.text("TOKENS", rightX - 75, ay + 2, { size: 8, bold: true, align: "right" });
    p2.text("USD", rightX - 6, ay + 2, { size: 8, bold: true, align: "right" });
    ay -= 22;

    for (const row of doc.auditEntries.slice(0, 36)) {
      if (ay < 60) break;
      p2.text(row.date, MARGIN_X + 6, ay, { size: 8.5 });
      p2.text(row.repo.slice(0, 24), MARGIN_X + 76, ay, { size: 8.5, bold: true });
      p2.text(row.model.slice(0, 24), MARGIN_X + 215, ay, { size: 8.5, color: [0.3, 0.35, 0.42] });
      p2.text(row.tokens.toLocaleString("en-US"), rightX - 75, ay, { size: 8.5, align: "right" });
      p2.text(`$${row.costUsd.toFixed(2)}`, rightX - 6, ay, { size: 8.5, align: "right" });
      ay -= 13;
      if (row.commitHint) {
        p2.text(`Commits: ${row.commitHint.slice(0, 82)}`, MARGIN_X + 76, ay, {
          size: 7.5,
          color: [0.45, 0.5, 0.58],
        });
        ay -= 11;
      }
      p2.line(MARGIN_X, ay + 4, rightX, ay + 4, 0.93, 0.94, 0.96, 0.4);
      ay -= 6;
    }
  }

  return assemblePdfDocument(pages);
}

function assemblePdfDocument(pages: PdfPageBuilder[]): Buffer {
  // Object IDs:
  // 1 = Catalog, 2 = Pages, 3 = Font Helvetica (/F1), 4 = Font Helvetica-Bold (/F2)
  // For each page i: (5 + 2*i) = Page object, (6 + 2*i) = Content stream
  const objects: string[] = [];
  const pageIds: number[] = [];

  for (let i = 0; i < pages.length; i += 1) {
    pageIds.push(5 + i * 2);
  }

  objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj`);
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>\nendobj`,
  );
  objects.push(
    `3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj`,
  );
  objects.push(
    `4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj`,
  );

  for (let i = 0; i < pages.length; i += 1) {
    const pageId = 5 + i * 2;
    const contentId = 6 + i * 2;
    const stream = pages[i].buildStream();
    const len = Buffer.byteLength(stream, "utf8");
    objects.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>\nendobj`,
    );
    objects.push(
      `${contentId} 0 obj\n<< /Length ${len} >>\nstream\n${stream}\nendstream\nendobj`,
    );
  }

  const header = "%PDF-1.4\n%\xFF\xFF\xFF\xFF\n";
  const chunks: Buffer[] = [Buffer.from(header, "binary")];
  const offsets: number[] = [0];
  let cursor = chunks[0].length;

  for (const obj of objects) {
    offsets.push(cursor);
    const buf = Buffer.from(`${obj}\n`, "utf8");
    chunks.push(buf);
    cursor += buf.length;
  }

  const xrefStart = cursor;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(Buffer.from(xref + trailer, "utf8"));

  return Buffer.concat(chunks);
}
