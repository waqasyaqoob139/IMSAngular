import { Injectable } from '@angular/core';
import * as XLSX from 'xlsx';
import { PdfCompanyInfo, PdfDocumentService, PdfReportColumn } from './pdf-document.service';
import { PdfShareService, SharePdfResult } from './pdf-share.service';
import { CompanyBrandingService } from './company-branding.service';
import { ApiService } from './api.service';
import { firstValueFrom } from 'rxjs';

export interface ReportExportColumn {
  header: string;
  align?: 'left' | 'right' | 'center';
}

@Injectable({ providedIn: 'root' })
export class ExportPrintService {
  constructor(
    private pdfDocument: PdfDocumentService,
    private pdfShare: PdfShareService,
    private api: ApiService,
    private branding: CompanyBrandingService
  ) {}

  exportCsv(filename: string, headers: string[], rows: Array<Array<string | number>>): void {
    const escape = (v: string | number) => {
      const s = String(v ?? '');
      return s.includes(',') || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [headers.map(escape).join(',')];
    rows.forEach(r => lines.push(r.map(escape).join(',')));
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  exportReportExcel(options: {
    title: string;
    filename: string;
    columns: string[];
    rows: Array<Array<string | number>>;
    summaryLines?: Array<{ label: string; value: string }>;
    filters?: string[];
  }): void {
    const sheetRows: Array<Array<string | number>> = [];
    sheetRows.push([options.title]);
    sheetRows.push([]);

    if (options.summaryLines?.length) {
      options.summaryLines.forEach(line => sheetRows.push([line.label, line.value]));
      sheetRows.push([]);
    }

    sheetRows.push(options.columns);
    options.rows.forEach(r => sheetRows.push(r.map(c => (c === '' || c == null ? '—' : c))));

    const worksheet = XLSX.utils.aoa_to_sheet(sheetRows);
    const colWidths = options.columns.map((header, index) => {
      let max = String(header).length;
      options.rows.forEach(row => {
        const cell = row[index];
        max = Math.max(max, String(cell ?? '').length);
      });
      return { wch: Math.min(Math.max(max + 2, 10), 40) };
    });
    worksheet['!cols'] = colWidths;

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Report');
    const filename = options.filename.endsWith('.xlsx') ? options.filename : `${options.filename}.xlsx`;
    XLSX.writeFile(workbook, filename);
  }

  printHtml(title: string, bodyHtml: string, footer?: string): void {
    const win = window.open('', '_blank', 'width=900,height=700');
    if (!win) return;
    win.document.write(`<!DOCTYPE html><html><head><title>${title}</title>
      <style>
        @page { margin: 12mm; }
        body{font-family:'Plus Jakarta Sans',Segoe UI,sans-serif;font-size:12px;padding:16px;color:#1a2e44;margin:0}
        h1{margin:0 0 4px;font-size:18px;color:#2c5282}
        .meta{color:#5a7a96;font-size:11px;margin-bottom:10px}
        .filters{margin:8px 0 12px;font-size:11px;color:#5a7a96}
        .chip{display:inline-block;background:#e8f1f8;color:#2c5282;border-radius:999px;padding:2px 8px;margin:2px 4px 2px 0;font-weight:600}
        .summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px;margin:10px 0 14px}
        .summary-card{border:1px solid #d4e2ed;border-radius:8px;padding:8px 10px;background:#f5f9fc}
        .summary-card span{display:block;font-size:10px;color:#5a7a96;text-transform:uppercase;letter-spacing:.04em}
        .summary-card strong{font-size:14px;color:#1a2e44}
        table{width:100%;border-collapse:collapse;margin-top:8px}
        th,td{border:1px solid #d4e2ed;padding:6px 8px;text-align:left}
        th{background:#3a6d9a;color:#fff;font-size:11px;text-transform:uppercase;letter-spacing:.03em}
        tr:nth-child(even) td{background:#f5f9fc}
        td.num,th.num{text-align:right}
        td.center,th.center{text-align:center}
        .footer{margin-top:18px;text-align:center;color:#5a7a96;font-size:10px}
        @media print {
          body{padding:0}
          thead{display:table-header-group}
        }
      </style></head><body>
      <h1>${this.escapeHtml(title)}</h1>${bodyHtml}
      ${footer ? `<div class="footer">${this.escapeHtml(footer)}</div>` : ''}
      </body></html>`);
    win.document.close();
    win.focus();
    win.print();
  }

  printTable(title: string, headers: string[], rows: Array<Array<string | number>>, footer?: string): void {
    this.printReport({
      title,
      columns: headers.map(h => ({ header: h })),
      rows,
      footer
    });
  }

  printReport(options: {
    title: string;
    columns: ReportExportColumn[];
    rows: Array<Array<string | number>>;
    summaryLines?: Array<{ label: string; value: string }>;
    filters?: string[];
    footer?: string;
  }): void {
    const summaryHtml = options.summaryLines?.length
      ? `<div class="summary">${options.summaryLines
          .map(
            s =>
              `<div class="summary-card"><span>${this.escapeHtml(s.label)}</span><strong>${this.escapeHtml(s.value)}</strong></div>`
          )
          .join('')}</div>`
      : '';

    const head = `<thead><tr>${options.columns
      .map(c => {
        const cls = c.align === 'right' ? 'num' : c.align === 'center' ? 'center' : '';
        return `<th class="${cls}">${this.escapeHtml(c.header)}</th>`;
      })
      .join('')}</tr></thead>`;

    const body = `<tbody>${options.rows
      .map(
        r =>
          `<tr>${r
            .map((c, i) => {
              const align = options.columns[i]?.align;
              const cls = align === 'right' ? 'num' : align === 'center' ? 'center' : '';
              const value = c === '' || c == null ? '—' : String(c);
              return `<td class="${cls}">${this.escapeHtml(value)}</td>`;
            })
            .join('')}</tr>`
      )
      .join('')}</tbody>`;

    this.printHtml(
      options.title,
      `${summaryHtml}<table>${head}${body}</table>`,
      options.footer
    );
  }

  async exportReportPdf(options: {
    title: string;
    subtitle?: string;
    columns: PdfReportColumn[];
    rows: Array<Array<string | number>>;
    summaryLines?: Array<{ label: string; value: string }>;
    filename: string;
    share?: boolean;
    filters?: string[];
    totalRecords?: number;
    orientation?: 'portrait' | 'landscape';
    totalsRow?: Array<string | number>;
  }): Promise<SharePdfResult | 'empty'> {
    if (!options.rows.length) return 'empty';

    let company: PdfCompanyInfo | null = null;
    try {
      const res = await firstValueFrom(this.api.get<PdfCompanyInfo>('/settings/company'));
      company = res.data ?? null;
    } catch {
      company = null;
    }

    const logoDataUrl = await this.branding.ensureLogo();
    if (company) company = { ...company, logoDataUrl };

    const blob = await this.pdfDocument.buildReportPdf({
      title: options.title,
      subtitle: options.subtitle,
      company,
      columns: options.columns,
      rows: options.rows,
      summaryLines: options.summaryLines,
      filename: options.filename,
      orientation: options.orientation,
      totalsRow: options.totalsRow
    });

    this.pdfShare.downloadPdf(blob, options.filename);
    return 'downloaded';
  }

  private escapeHtml(value: string): string {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
