import { Injectable } from '@angular/core';

export interface PdfCompanyInfo {
  companyName: string;
  tradeName?: string | null;
  address?: string | null;
  city?: string | null;
  phone?: string | null;
  email?: string | null;
  currencyCode?: string | null;
  logoDataUrl?: string | null;
}

export interface PdfReceiptLine {
  productName: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  discountAmount?: number;
}

export interface PdfReceiptData {
  saleNumber: string;
  saleDate: string;
  customerName: string;
  paymentLabel?: string | null;
  subTotal: number;
  discountAmount: number;
  taxAmount: number;
  additionalCharges?: number;
  grandTotal: number;
  paidAmount: number;
  balanceAmount: number;
  footer?: string | null;
  lines: PdfReceiptLine[];
  /** Defaults: INVOICE / BILL TO / UNIT PRICE (sale). Override for purchase. */
  documentTitle?: string;
  partyHeading?: string;
  rateHeader?: string;
}

export interface PdfReportColumn {
  header: string;
  align?: 'left' | 'right' | 'center';
  /** Optional cap (mm) — useful for long product names so numeric cols stay readable. */
  maxWidth?: number;
}

export interface PdfReportOptions {
  title: string;
  subtitle?: string;
  company?: PdfCompanyInfo | null;
  columns: PdfReportColumn[];
  rows: Array<Array<string | number>>;
  summaryLines?: Array<{ label: string; value: string }>;
  filename: string;
  /** Applied filter chips shown under the subtitle. */
  filters?: string[];
  /** User who generated the report. */
  generatedBy?: string | null;
  /** Explicit record count; defaults to rows.length. */
  totalRecords?: number;
  /** Force orientation; defaults to landscape when columns > 6. */
  orientation?: 'portrait' | 'landscape';
  /** Bold totals row appended below table body. */
  totalsRow?: Array<string | number>;
}

type JsPdfCtor = typeof import('jspdf').jsPDF;
type AutoTableFn = typeof import('jspdf-autotable').default;

@Injectable({ providedIn: 'root' })
export class PdfDocumentService {
  // InvBMS steel-blue theme (matches src/styles.scss)
  private readonly brand: [number, number, number] = [70, 130, 180]; // --ims-primary
  private readonly brandDark: [number, number, number] = [44, 82, 130]; // --ims-primary-dark
  private readonly brandSoft: [number, number, number] = [232, 241, 248]; // --ims-primary-soft
  private readonly brandMuted: [number, number, number] = [184, 212, 232]; // --ims-primary-muted
  private readonly tableHead: [number, number, number] = [58, 109, 154]; // --ims-table-head
  private readonly tableStripe: [number, number, number] = [245, 249, 252]; // --ims-table-stripe
  private readonly border: [number, number, number] = [212, 226, 237]; // --ims-border
  private readonly ink: [number, number, number] = [26, 46, 68]; // --ims-text
  private readonly muted: [number, number, number] = [90, 122, 150]; // --ims-text-muted
  private readonly success: [number, number, number] = [45, 138, 110]; // --ims-success
  private readonly danger: [number, number, number] = [196, 77, 77]; // --ims-danger

  private jsPdfCtor: JsPdfCtor | null = null;
  private autoTableFn: AutoTableFn | null = null;
  private pdfLibsPromise: Promise<{ jsPDF: JsPdfCtor; autoTable: AutoTableFn }> | null = null;

  /** Load jsPDF in the background so the first Share click is not a blank wait. */
  prefetchPdfLibs(): void {
    void this.loadPdfLibs();
  }

  async buildSaleReceiptPdf(company: PdfCompanyInfo, receipt: PdfReceiptData): Promise<Blob> {
    const { jsPDF, autoTable } = await this.loadPdfLibs();
    // Professional A5 invoice — white page, steel-blue accents only (app theme).
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a5' });
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const margin = 14;
    const contentW = pageW - margin * 2;
    const right = pageW - margin;

    const shop = (company.tradeName || company.companyName || 'Receipt').trim();
    const currency = (company.currencyCode || 'PKR').trim();
    const address = [company.address, company.city].filter(Boolean).join(', ');
    const isFullyPaid = receipt.balanceAmount <= 0.009;

    // Clean white page
    doc.setFillColor(255, 255, 255);
    doc.rect(0, 0, pageW, pageH, 'F');

    // Slim brand accent at top
    doc.setFillColor(...this.brand);
    doc.rect(0, 0, pageW, 2.2, 'F');

    let y = 12;
    const logo = this.addCompanyLogo(doc, company.logoDataUrl, margin, 9, 20, 16);
    const textX = logo.width > 0 ? margin + logo.width + 3.5 : margin;
    const nameWidth = Math.max(36, contentW * 0.58 - (textX - margin));

    // Left: company identity
    doc.setTextColor(...this.brandDark);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    const shopLines = doc.splitTextToSize(shop, nameWidth);
    doc.text(shopLines, textX, y);

    // Right: document title
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(18);
    doc.setTextColor(...this.brand);
    doc.text(receipt.documentTitle || 'INVOICE', right, y, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...this.muted);
    doc.text(receipt.saleNumber, right, y + 6, { align: 'right' });

    y = Math.max(y + Math.max(shopLines.length * 6, 8), 9 + logo.height) + 2;

    // Company contact under name
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...this.muted);
    const contactLines: string[] = [];
    if (address) contactLines.push(address);
    if (company.phone) contactLines.push(String(company.phone));
    if (company.email) contactLines.push(String(company.email));
    for (const line of contactLines) {
      doc.text(line, textX, y, { maxWidth: contentW * 0.55 });
      y += 3.8;
    }

    y += 4;
    doc.setDrawColor(...this.border);
    doc.setLineWidth(0.4);
    doc.line(margin, y, right, y);
    y += 8;

    // Two-column info block
    const mid = margin + contentW * 0.52;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.setTextColor(...this.brand);
    doc.text(receipt.partyHeading || 'BILL TO', margin, y);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...this.ink);
    const customerLines = doc.splitTextToSize(receipt.customerName || 'Walk-in', contentW * 0.45);
    doc.text(customerLines, margin, y + 5.5);

    if (receipt.paymentLabel) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(...this.muted);
      doc.text(String(receipt.paymentLabel), margin, y + 5.5 + customerLines.length * 4.5);
    }

    // Invoice meta (right)
    const meta: Array<[string, string]> = [
      ['Invoice date', receipt.saleDate],
      ['Invoice no.', receipt.saleNumber],
      ['Status', isFullyPaid ? 'Paid' : 'Balance due']
    ];
    let metaY = y;
    for (const [label, value] of meta) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(...this.muted);
      doc.text(label, mid, metaY);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      const valueColor = label === 'Status' ? (isFullyPaid ? this.success : this.danger) : this.ink;
      doc.setTextColor(...valueColor);
      doc.text(value, right, metaY, { align: 'right' });
      metaY += 5.5;
    }

    y = Math.max(y + 5.5 + customerLines.length * 4.5 + (receipt.paymentLabel ? 5 : 0), metaY) + 6;

    const footer = (receipt.footer || 'Thank you for your business.').trim();
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    const footerLineCount = Math.min(2, doc.splitTextToSize(footer, contentW).length);
    const footerReserve = 14 + footerLineCount * 4.2;
    const continuationTop = 16;

    const colItem = contentW * 0.48;
    const colQty = contentW * 0.12;
    const colRate = contentW * 0.2;
    const colAmt = contentW * 0.2;

    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin, top: continuationTop, bottom: footerReserve },
      tableWidth: contentW,
      theme: 'plain',
      showHead: 'everyPage',
      head: [['DESCRIPTION', 'QTY', receipt.rateHeader || 'UNIT PRICE', 'AMOUNT']],
      headStyles: {
        fillColor: [255, 255, 255],
        textColor: this.muted,
        fontStyle: 'bold',
        fontSize: 7,
        cellPadding: { top: 2.5, bottom: 3.2, left: 0.5, right: 0.5 },
        lineWidth: 0,
        valign: 'middle'
      },
      styles: {
        font: 'helvetica',
        fontSize: 8.5,
        textColor: this.ink,
        cellPadding: { top: 3.4, bottom: 3.4, left: 0.5, right: 0.5 },
        lineColor: this.border,
        lineWidth: { top: 0, right: 0, bottom: 0.25, left: 0 },
        valign: 'middle',
        overflow: 'linebreak'
      },
      bodyStyles: { fillColor: [255, 255, 255] },
      alternateRowStyles: { fillColor: this.tableStripe },
      columnStyles: {
        0: { cellWidth: colItem, halign: 'left' },
        1: { cellWidth: colQty, halign: 'center' },
        2: { cellWidth: colRate, halign: 'right' },
        3: { cellWidth: colAmt, halign: 'right', fontStyle: 'bold' }
      },
      body: receipt.lines.map(l => [
        (l.discountAmount ?? 0) > 0
          ? `${l.productName}\nDisc −${this.fmtMoney(l.discountAmount!, '')}`
          : l.productName,
        this.fmtQty(l.quantity),
        this.fmtMoney(l.unitPrice, ''),
        this.fmtMoney(l.lineTotal, '')
      ]),
      didParseCell: (data: import('jspdf-autotable').CellHookData) => {
        const idx = data.column.index;
        if (idx === 1) data.cell.styles.halign = 'center';
        else if (idx === 2 || idx === 3) data.cell.styles.halign = 'right';
        else data.cell.styles.halign = 'left';
      },
      didDrawCell: (data: import('jspdf-autotable').CellHookData) => {
        if (data.section !== 'head' || data.column.index !== 0) return;
        const lineY = data.cell.y + data.cell.height;
        doc.setDrawColor(...this.brand);
        doc.setLineWidth(0.55);
        doc.line(margin, lineY, right, lineY);
      },
      didDrawPage: (data: import('jspdf-autotable').HookData) => {
        if (data.pageNumber === 1) return;
        this.drawReceiptContinueBanner(doc, shop, receipt.documentTitle || 'INVOICE', receipt.saleNumber, margin, right);
      }
    });

    y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y) + 8;

    const totalsHeight = this.estimateReceiptTotalsHeight(receipt, isFullyPaid);
    if (y + totalsHeight > pageH - footerReserve) {
      doc.addPage();
      this.drawReceiptContinueBanner(doc, shop, receipt.documentTitle || 'INVOICE', receipt.saleNumber, margin, right);
      y = continuationTop + 2;
    }

    // Totals — correct invoice sequence
    const totalsW = 70;
    const totalsX = right - totalsW;
    let ty = y;

    doc.setDrawColor(...this.border);
    doc.setLineWidth(0.3);
    doc.line(totalsX, ty - 3, right, ty - 3);

    const addTotal = (label: string, amount: number, opts?: { bold?: boolean; color?: [number, number, number] }) => {
      doc.setFont('helvetica', opts?.bold ? 'bold' : 'normal');
      doc.setFontSize(opts?.bold ? 9 : 8.5);
      doc.setTextColor(...this.muted);
      doc.text(label, totalsX, ty);
      doc.setTextColor(...(opts?.color ?? this.ink));
      doc.setFont('helvetica', opts?.bold ? 'bold' : 'normal');
      doc.text(this.fmtMoney(amount, currency), right, ty, { align: 'right' });
      ty += 5.8;
    };

    addTotal('Subtotal', receipt.subTotal);
    if (receipt.discountAmount > 0) addTotal('Discount', -receipt.discountAmount, { color: this.success });
    if (receipt.taxAmount > 0) addTotal('Tax', receipt.taxAmount);
    if ((receipt.additionalCharges ?? 0) > 0) addTotal('Additional', receipt.additionalCharges!);

    ty += 1.5;
    doc.setFillColor(...this.brandSoft);
    doc.roundedRect(totalsX - 3, ty - 4.5, totalsW + 3, 10, 1.2, 1.2, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(...this.brandDark);
    doc.text('Invoice total', totalsX, ty + 1.5);
    doc.text(this.fmtMoney(receipt.grandTotal, currency), right, ty + 1.5, { align: 'right' });
    ty += 12;

    if (receipt.paidAmount > 0) {
      addTotal('Paid', receipt.paidAmount, { color: this.success });
    }
    if (!isFullyPaid) {
      addTotal('Balance due', receipt.balanceAmount, { bold: true, color: this.danger });
    }

    this.stampSaleReceiptPages(doc, { shop, saleNumber: receipt.saleNumber, footer, margin });

    return doc.output('blob');
  }

  private addCompanyLogo(
    doc: InstanceType<JsPdfCtor>,
    dataUrl: string | null | undefined,
    x: number,
    y: number,
    maxW: number,
    maxH: number
  ): { width: number; height: number } {
    if (!dataUrl?.startsWith('data:image/')) return { width: 0, height: 0 };
    try {
      const props = doc.getImageProperties(dataUrl);
      const ratio = props.width / Math.max(props.height, 1);
      let w = maxW;
      let h = w / ratio;
      if (h > maxH) {
        h = maxH;
        w = h * ratio;
      }
      const format = String(props.fileType || '').toUpperCase() === 'JPEG' ? 'JPEG' : 'PNG';
      doc.addImage(dataUrl, format, x, y, w, h);
      return { width: w, height: h };
    } catch {
      return { width: 0, height: 0 };
    }
  }

  async buildReportPdf(options: PdfReportOptions): Promise<Blob> {
    const { jsPDF, autoTable } = await this.loadPdfLibs();
    const colCount = options.columns.length;
    const orientation =
      options.orientation ?? (colCount > 6 ? 'landscape' : 'portrait');
    const doc = new jsPDF({ orientation, unit: 'mm', format: 'a4' });
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const margin = 12;
    let y = 14;

    doc.setFillColor(...this.brand);
    doc.rect(0, 0, pageW, 10, 'F');

    const companyName = options.company?.tradeName || options.company?.companyName;
    if (companyName) {
      doc.setTextColor(255, 255, 255);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11);
      doc.text(String(companyName), margin, 6.5);
    }

    const generatedLabel = `Generated ${new Date().toLocaleString()}`;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(255, 255, 255);
    doc.text(generatedLabel, pageW - margin, 6.5, { align: 'right' });

    y = 18;
    if (options.company) {
      const logo = this.addCompanyLogo(doc, options.company.logoDataUrl, margin, y - 2, 14, 11);
      const textX = logo.width > 0 ? margin + logo.width + 3 : margin;
      const contact = [options.company.address, options.company.city].filter(Boolean).join(', ');
      const phone = options.company.phone ? `Tel: ${options.company.phone}` : '';
      const contactLine = [contact, phone].filter(Boolean).join('   ·   ');
      if (contactLine) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(...this.muted);
        doc.text(contactLine, textX, y, { maxWidth: pageW - textX - margin });
        y += Math.max(5, logo.height > 0 ? logo.height : 5);
      } else if (logo.width > 0) {
        y += logo.height + 2;
      }
    }

    doc.setTextColor(...this.ink);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.text(options.title, margin, y);
    y += 6;

    if (options.subtitle) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(...this.muted);
      doc.text(options.subtitle, margin, y);
      y += 5;
    }

    if (options.summaryLines?.length) {
      y += 1;
      const cols = options.summaryLines.length >= 4 ? 2 : 1;
      const rows = Math.ceil(options.summaryLines.length / cols);
      const boxH = rows * 6.2 + 6;
      doc.setFillColor(...this.brandSoft);
      doc.setDrawColor(...this.brandMuted);
      doc.setLineWidth(0.25);
      doc.roundedRect(margin, y - 3, pageW - margin * 2, boxH, 1.5, 1.5, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(...this.brand);
      doc.text('SUMMARY', margin + 3, y + 1);

      const colW = (pageW - margin * 2 - 6) / cols;
      options.summaryLines.forEach((line, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const x = margin + 3 + col * colW;
        const lineY = y + 6 + row * 6.2;
        const isProfit = /profit/i.test(line.label);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8.5);
        doc.setTextColor(...this.muted);
        doc.text(line.label, x, lineY);
        doc.setFont('helvetica', isProfit ? 'bold' : 'normal');
        doc.setFontSize(isProfit ? 9.5 : 9);
        doc.setTextColor(...(isProfit ? this.brandDark : this.ink));
        doc.text(line.value, x + colW - 4, lineY, { align: 'right' });
      });
      y += boxH + 2;
    }

    const contentW = pageW - margin * 2;
    const bodyRows = options.rows.map(r => r.map(c => (c === '' || c == null ? '—' : String(c))));
    const footRow = options.totalsRow?.map(c => (c === '' || c == null ? '' : String(c)));
    const fewCols = options.columns.length <= 5;
    const tableFontSize = fewCols ? 10 : 8;
    const headFontSize = fewCols ? 10 : 8;
    const cellPad = fewCols
      ? { top: 3.2, bottom: 3.2, left: 3.2, right: 3.2 }
      : { top: 1.8, bottom: 1.8, left: 1.6, right: 1.6 };
    const columnStyles = this.reportColumnStyles(doc, options.columns, bodyRows, contentW, {
      fontSize: tableFontSize,
      headFontSize
    });

    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin, bottom: 14 },
      tableWidth: contentW,
      theme: 'striped',
      showHead: 'everyPage',
      headStyles: {
        fillColor: this.tableHead,
        textColor: 255,
        fontStyle: 'bold',
        fontSize: headFontSize,
        valign: 'middle',
        overflow: 'linebreak',
        cellPadding: fewCols
          ? { top: 3.4, bottom: 3.4, left: 3.2, right: 3.2 }
          : { top: 2, bottom: 2, left: 1.6, right: 1.6 }
      },
      styles: {
        fontSize: tableFontSize,
        textColor: this.ink,
        cellPadding: cellPad,
        overflow: 'linebreak',
        valign: 'middle',
        minCellHeight: fewCols ? 8.5 : 6.2
      },
      alternateRowStyles: {
        fillColor: this.tableStripe
      },
      head: [options.columns.map(c => c.header)],
      body: bodyRows,
      foot: footRow ? [footRow] : undefined,
      footStyles: {
        fillColor: this.brandSoft,
        textColor: this.brandDark,
        fontStyle: 'bold',
        fontSize: tableFontSize,
        cellPadding: cellPad
      },
      columnStyles,
      didParseCell: data => {
        const align = options.columns[data.column.index]?.align || 'left';
        data.cell.styles.halign = align;
        if (data.section === 'head') {
          data.cell.styles.overflow = 'linebreak';
          return;
        }
        if (data.section === 'foot') {
          data.cell.styles.fontStyle = 'bold';
          data.cell.styles.fillColor = this.brandSoft;
          data.cell.styles.textColor = this.brandDark;
          return;
        }
        if (align === 'right' || align === 'center') {
          data.cell.styles.overflow = 'ellipsize';
        }
      }
    });

    const pageCount = doc.getNumberOfPages();
    for (let i = 1; i <= pageCount; i++) {
      doc.setPage(i);
      doc.setDrawColor(...this.border);
      doc.setLineWidth(0.3);
      doc.line(margin, pageH - 11, pageW - margin, pageH - 11);
      doc.setFontSize(8);
      doc.setTextColor(...this.muted);
      doc.text(options.title, margin, pageH - 7);
      doc.text(`Page ${i} of ${pageCount}`, pageW / 2, pageH - 7, { align: 'center' });
      if (companyName) {
        doc.text(String(companyName), pageW - margin, pageH - 7, { align: 'right' });
      }
    }

    return doc.output('blob');
  }

  private estimateReceiptTotalsHeight(receipt: PdfReceiptData, isFullyPaid: boolean): number {
    let lines = 1;
    if (receipt.discountAmount > 0) lines++;
    if (receipt.taxAmount > 0) lines++;
    if ((receipt.additionalCharges ?? 0) > 0) lines++;
    if (receipt.paidAmount > 0) lines++;
    if (!isFullyPaid) lines++;
    return 3 + lines * 5.8 + 14;
  }

  private drawReceiptContinueBanner(
    doc: InstanceType<JsPdfCtor>,
    shop: string,
    title: string,
    saleNumber: string,
    margin: number,
    right: number
  ): void {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(...this.brandDark);
    doc.text(shop, margin, 10, { maxWidth: (right - margin) * 0.55 });
    doc.setFontSize(8);
    doc.setTextColor(...this.brand);
    doc.text(`${title}  ${saleNumber}`, right, 10, { align: 'right' });
  }

  private stampSaleReceiptPages(
    doc: InstanceType<JsPdfCtor>,
    params: { shop: string; saleNumber: string; footer: string; margin: number }
  ): void {
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const right = pageW - params.margin;
    const contentW = pageW - params.margin * 2;
    const pageCount = doc.getNumberOfPages();
    const metaY = pageH - 5.5;
    const lineHeight = 3.6;

    for (let i = 1; i <= pageCount; i++) {
      doc.setPage(i);

      doc.setFillColor(...this.brand);
      doc.rect(0, 0, pageW, 2.2, 'F');

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(...this.muted);
      const footerLines = doc.splitTextToSize(params.footer, contentW).slice(0, 2);
      const footerTextY = metaY - 4.6 - (footerLines.length - 1) * lineHeight;
      const lineY = footerTextY - 4;

      doc.setDrawColor(...this.border);
      doc.setLineWidth(0.35);
      doc.line(params.margin, lineY, right, lineY);
      doc.text(footerLines, pageW / 2, footerTextY, { align: 'center' });

      doc.setFontSize(7);
      doc.setTextColor(...this.brandMuted);
      const meta =
        pageCount > 1
          ? `${params.shop}  ·  ${params.saleNumber}  ·  Page ${i} of ${pageCount}`
          : `${params.shop}  ·  ${params.saleNumber}`;
      doc.text(meta, pageW / 2, metaY, { align: 'center', maxWidth: contentW });
    }
  }

  private reportColumnStyles(
    doc: InstanceType<JsPdfCtor>,
    columns: PdfReportColumn[],
    rows: Array<Array<string>>,
    contentW: number,
    font?: { fontSize: number; headFontSize: number }
  ): Record<number, { halign: 'left' | 'right' | 'center'; cellWidth: number; overflow: 'linebreak' | 'ellipsize' }> {
    const fontSize = font?.fontSize ?? 8;
    const headFontSize = font?.headFontSize ?? 8;
    const pad = fontSize >= 10 ? 7 : 3.4;
    const sample = rows.slice(0, 120);
    const colCount = columns.length;
    const fewCols = colCount <= 5;

    const headerWidths = columns.map(col => {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(headFontSize);
      return doc.getTextWidth(col.header) + pad;
    });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(fontSize);

    const ideal = columns.map((col, i) => {
      const headerW = headerWidths[i];
      let bodyW = 0;
      for (const row of sample) {
        bodyW = Math.max(bodyW, doc.getTextWidth(String(row[i] ?? '')) + pad);
      }
      const numeric = col.align === 'right' || col.align === 'center';
      const numCount = columns.filter(c => c.align === 'right' || c.align === 'center').length;
      const textCap = col.maxWidth ?? (fewCols ? 90 : numCount >= 2 ? 52 : 72);
      if (numeric) {
        const bodyCap = fewCols ? 56 : 40;
        return Math.max(headerW, Math.min(Math.max(bodyW, 18), bodyCap));
      }
      return Math.min(Math.max(headerW, Math.min(bodyW, textCap), 22), textCap);
    });

    const totalIdeal = ideal.reduce((sum, w) => sum + w, 0);
    const widths = ideal.slice();

    if (totalIdeal > contentW) {
      let overflow = totalIdeal - contentW;
      const flex = columns
        .map((col, i) => ({
          i,
          flex: col.align === 'right' || col.align === 'center' ? 0.35 : 1,
          min: col.align === 'right' || col.align === 'center' ? headerWidths[i] : 18
        }))
        .filter(x => widths[x.i] > x.min);
      const flexSum = flex.reduce((sum, x) => sum + x.flex, 0) || 1;
      for (const item of flex) {
        const cut = Math.min(overflow * (item.flex / flexSum), widths[item.i] - item.min);
        widths[item.i] -= cut;
        overflow -= cut;
      }
      if (overflow > 0.2) {
        const share = overflow / colCount;
        for (let i = 0; i < colCount; i++) widths[i] = Math.max(headerWidths[i] * 0.85, widths[i] - share);
      }
    } else if (totalIdeal < contentW - 0.4) {
      const leftover = contentW - totalIdeal;
      const textIdx = columns
        .map((col, i) => (!col.align || col.align === 'left' ? i : -1))
        .filter(i => i >= 0);
      const numIdx = columns
        .map((col, i) => (col.align === 'right' || col.align === 'center' ? i : -1))
        .filter(i => i >= 0);
      if (numIdx.length && textIdx.length) {
        const numShare = leftover * 0.72;
        const textShare = leftover - numShare;
        numIdx.forEach(i => (widths[i] += numShare / numIdx.length));
        textIdx.forEach(i => (widths[i] += textShare / textIdx.length));
      } else if (textIdx.length) {
        const extra = leftover / textIdx.length;
        textIdx.forEach(i => (widths[i] += extra));
      } else {
        const extra = leftover / colCount;
        for (let i = 0; i < colCount; i++) widths[i] += extra;
      }
    }

    const styles: Record<
      number,
      { halign: 'left' | 'right' | 'center'; cellWidth: number; overflow: 'linebreak' | 'ellipsize' }
    > = {};
    const rounded = widths.map((w, i) => {
      const cap = columns[i].maxWidth;
      return Math.round((cap ? Math.min(w, cap) : w) * 100) / 100;
    });
    const drift = contentW - rounded.reduce((sum, w) => sum + w, 0);
    if (colCount && Math.abs(drift) > 0.05) {
      const numIdx = columns
        .map((col, i) => (col.align === 'right' || col.align === 'center' ? i : -1))
        .filter(i => i >= 0);
      const targets = numIdx.length ? numIdx : [0];
      const share = drift / targets.length;
      targets.forEach(i => (rounded[i] += share));
    }

    columns.forEach((col, i) => {
      const align = col.align || 'left';
      styles[i] = {
        halign: align,
        cellWidth: rounded[i],
        overflow: align === 'left' ? 'linebreak' : 'ellipsize'
      };
    });
    return styles;
  }

  private async loadPdfLibs(): Promise<{ jsPDF: JsPdfCtor; autoTable: AutoTableFn }> {
    if (this.jsPdfCtor && this.autoTableFn) {
      return { jsPDF: this.jsPdfCtor, autoTable: this.autoTableFn };
    }

    if (!this.pdfLibsPromise) {
      this.pdfLibsPromise = (async () => {
        const [jspdfMod, autoTableMod] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
        const jsPDF = jspdfMod.jsPDF;
        const autoTable =
          autoTableMod.default ??
          (autoTableMod as unknown as { autoTable?: AutoTableFn }).autoTable ??
          (autoTableMod as unknown as AutoTableFn);
        if (!jsPDF || typeof autoTable !== 'function') {
          throw new Error('PDF library failed to load.');
        }
        this.jsPdfCtor = jsPDF;
        this.autoTableFn = autoTable;
        return { jsPDF, autoTable };
      })().catch(err => {
        this.pdfLibsPromise = null;
        throw err;
      });
    }

    return this.pdfLibsPromise;
  }

  private metaRow(
    doc: InstanceType<JsPdfCtor>,
    label: string,
    value: string,
    margin: number,
    contentW: number,
    y: number
  ): number {
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...this.muted);
    doc.text(label, margin, y);
    doc.setTextColor(...this.ink);
    doc.setFont('helvetica', 'bold');
    const lines = doc.splitTextToSize(value, contentW * 0.62);
    doc.text(lines, margin + contentW, y, { align: 'right' });
    return y + Math.max(3.6, lines.length * 3.2);
  }

  private amountRow(
    doc: InstanceType<JsPdfCtor>,
    label: string,
    amount: number,
    currency: string,
    margin: number,
    contentW: number,
    y: number,
    bold: boolean
  ): number {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...this.ink);
    doc.text(label, margin, y);
    doc.text(this.fmtMoney(amount, currency), margin + contentW, y, { align: 'right' });
    return y + 4;
  }

  private fmtMoney(value: number, currency: string): string {
    const n = Number(value || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
    return currency ? `${currency} ${n}` : n;
  }

  private fmtQty(value: number): string {
    const n = Number(value || 0);
    return Number.isInteger(n) ? String(n) : n.toFixed(2);
  }
}
