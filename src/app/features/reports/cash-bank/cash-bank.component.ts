import { Component, OnInit } from '@angular/core';
import { finalize } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { ExportPrintService } from '../../../core/services/export-print.service';
import { whatsAppSendUrl } from '../../../core/services/pdf-share.service';
import { SearchableSelectOption } from '../../../shared/components/searchable-select/searchable-select.models';
import { ReportSummaryCard } from '../../../shared/components/report-summary/report-summary.component';
import { formatAppDate } from '../../../core/utils/date-format';

interface CashBankAccount {
  accountId: number;
  accountCode: string;
  accountName: string;
  isCashAccount: boolean;
  isBankAccount: boolean;
  openingBalance: number;
  currentBalance: number;
}

interface BookRow {
  entryDate: string;
  reference: string;
  description: string;
  debit: number;
  credit: number;
  balance: number;
}

@Component({
  selector: 'app-cash-bank',
  templateUrl: './cash-bank.component.html',
  standalone: false
})
export class CashBankComponent implements OnInit {
  accounts: CashBankAccount[] = [];
  selectedAccountId: number | null = null;
  fromDate = '';
  toDate = '';
  loading = false;
  rows: BookRow[] = [];
  exportMessage = '';
  exporting = false;

  get accountSelectOptions(): SearchableSelectOption[] {
    return this.accounts.map(a => ({ value: a.accountId, label: a.accountName }));
  }

  get selectedAccountName(): string {
    return this.accounts.find(a => a.accountId === this.selectedAccountId)?.accountName || 'Account';
  }

  get selectedAccountBalance(): number {
    return this.accounts.find(a => a.accountId === this.selectedAccountId)?.currentBalance ?? 0;
  }

  get reportTitle(): string {
    return this.selectedAccountId ? `Cash & Bank Book — ${this.selectedAccountName}` : 'Cash & Bank Book';
  }

  get filterChips(): string[] {
    const chips: string[] = [];
    if (this.selectedAccountId) chips.push(`Account: ${this.selectedAccountName}`);
    if (this.fromDate || this.toDate) {
      chips.push(`Period: ${formatAppDate(this.fromDate) || '…'} – ${formatAppDate(this.toDate) || '…'}`);
    }
    return chips;
  }

  get accountSummaryCards(): ReportSummaryCard[] {
    return this.accounts.map(a => ({
      label: `${a.accountName} (${a.accountCode})`,
      value: Number(a.currentBalance || 0).toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      }),
      tone: a.isCashAccount ? 'success' : 'primary'
    }));
  }

  constructor(private api: ApiService, private exportPrint: ExportPrintService) {}

  ngOnInit(): void {
    this.api.get<CashBankAccount[]>('/reports/cash-bank/accounts').subscribe({
      next: res => (this.accounts = res.data ?? [])
    });
  }

  loadBook(): void {
    if (!this.selectedAccountId) return;
    this.loading = true;
    const params: Record<string, string> = {};
    if (this.fromDate) params['fromDate'] = this.fromDate;
    if (this.toDate) params['toDate'] = this.toDate;

    this.api
      .get<BookRow[]>(`/reports/cash-bank/book/${this.selectedAccountId}`, params)
      .pipe(finalize(() => (this.loading = false)))
      .subscribe({ next: res => (this.rows = res.data ?? []) });
  }

  private exportColumns() {
    return [
      { header: 'Date', align: 'center' as const },
      { header: 'Voucher' },
      { header: 'Description' },
      { header: 'Debit', align: 'right' as const },
      { header: 'Credit', align: 'right' as const },
      { header: 'Balance', align: 'right' as const }
    ];
  }

  private buildExportRows(): Array<Array<string | number>> {
    return this.rows.map(r => [
      formatAppDate(r.entryDate),
      r.reference || '—',
      r.description || '—',
      Number(r.debit).toFixed(2),
      Number(r.credit).toFixed(2),
      Number(r.balance).toFixed(2)
    ]);
  }

  exportExcel(): void {
    if (!this.rows.length) {
      this.exportMessage = 'No rows to export.';
      return;
    }
    this.exportPrint.exportReportExcel({
      title: 'Cash & Bank Book',
      filename: `Cash-Bank-${this.selectedAccountName}.xlsx`,
      columns: this.exportColumns().map(c => c.header),
      rows: this.buildExportRows(),
      filters: this.filterChips
    });
    this.exportMessage = 'Excel downloaded.';
  }

  printReport(): void {
    if (!this.rows.length) {
      this.exportMessage = 'No rows to print.';
      return;
    }
    this.exportPrint.printReport({
      title: 'Cash & Bank Book',
      columns: this.exportColumns(),
      rows: this.buildExportRows(),
      filters: this.filterChips
    });
  }

  async exportPdf(share = false): Promise<void> {
    if (this.exporting || !this.rows.length) {
      this.exportMessage = this.rows.length ? '' : 'No rows to export.';
      return;
    }
    this.exporting = true;
    this.exportMessage = '';
    try {
      const result = await this.exportPrint.exportReportPdf({
        title: 'Cash & Bank Book',
        subtitle: `${this.selectedAccountName}${this.fromDate || this.toDate ? ` · ${formatAppDate(this.fromDate) || '…'} – ${formatAppDate(this.toDate) || '…'}` : ''}`,
        filename: `Cash-Bank-${this.selectedAccountName}.pdf`,
        share,
        filters: this.filterChips,
        totalRecords: this.rows.length,
        columns: this.exportColumns(),
        rows: this.buildExportRows()
      });
      this.exportMessage =
        result === 'downloaded'
          ? share
            ? 'WhatsApp opened. Attach the downloaded PDF and send.'
            : 'PDF downloaded.'
          : 'Could not export.';
    } finally {
      this.exporting = false;
    }
  }

  get whatsappShareHref(): string {
    return whatsAppSendUrl(`${this.reportTitle} PDF`);
  }

  onSharePdfClick(event: MouseEvent): void {
    if (this.loading || this.exporting || !this.rows.length) {
      event.preventDefault();
    }
  }
}
