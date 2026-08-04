import { Component, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Subject, debounceTime, distinctUntilChanged, finalize, switchMap, takeUntil } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { ExportPrintService } from '../../../core/services/export-print.service';
import { PaginatedList } from '../../../core/models/api.models';
import { ListPagination, QueryParams } from '../../../core/utils/list-pagination';
import { mapNamedOptions, SearchableSelectOption } from '../../../shared/components/searchable-select/searchable-select.models';
import { formatAppDate } from '../../../core/utils/date-format';
import { ReportSummaryCard } from '../../../shared/components/report-summary/report-summary.component';

interface SalesReportRow {
  saleId: number;
  saleNumber: string;
  saleDate: string;
  customerName: string | null;
  grandTotal: number;
  paidAmount: number;
  balanceAmount: number;
  totalProfitAmount: number;
  returnedAmount: number;
  netAmount: number;
  netProfitAmount: number;
  returnStatus: string;
  itemsSummary?: string;
}

interface SalesReportSummary {
  grossSales: number;
  returnsInPeriod: number;
  netSales: number;
  grossProfit: number;
  returnProfitInPeriod: number;
  netProfit: number;
}

interface SalesReport {
  summary: SalesReportSummary;
  rows: SalesReportRow[];
}

interface PurchaseReportRow {
  purchaseId: number;
  purchaseNumber: string;
  invoiceDate: string;
  supplierName: string;
  grandTotal: number;
  paidAmount: number;
  balanceAmount: number;
  returnedAmount: number;
  netAmount: number;
  returnStatus: string;
  itemsSummary?: string;
}

interface PurchaseReportSummary {
  grossPurchases: number;
  returnsInPeriod: number;
  netPurchases: number;
}

interface PurchaseReport {
  summary: PurchaseReportSummary;
  rows: PurchaseReportRow[];
}

interface StockReportRow {
  productId: number;
  productName: string;
  sku: string;
  categoryName: string;
  currentStock: number;
  minimumStock?: number;
  weightedAverageCost: number;
  inventoryValue: number;
  sellingPrice: number;
}

interface ProfitReport {
  totalSales: number;
  totalCost: number;
  grossProfit: number;
  totalExpenses: number;
  netProfit: number;
  totalSaleReturns: number;
}

interface ExpenseReportRow {
  expenseId: number;
  expenseNumber: string;
  expenseDate: string;
  categoryName: string;
  amount: number;
  description: string | null;
}

interface NamedOption {
  id: number;
  name: string;
}

@Component({
  selector: 'app-reports-hub',
  templateUrl: './reports-hub.component.html',
  standalone: false
})
export class ReportsHubComponent implements OnInit, OnDestroy {
  activeTab: 'sales' | 'purchases' | 'stock' | 'profit' | 'expenses' = 'sales';
  loading = false;
  fromDate = '';
  toDate = '';
  search = '';
  productId: number | null = null;
  products: NamedOption[] = [];
  hideFullyReturned = true;
  /** Stock tab: show all products, or only low stock. */
  stockView: 'all' | 'low' = 'low';
  /** When stockView=low: stock ≤ this value (ignored if useMinLevel). */
  lowStockMax = 5;
  /** When true, show items at/below each product's MinimumStock instead of a fixed max. */
  lowStockUseMinLevel = false;

  readonly lowStockThresholdOptions: SearchableSelectOption[] = [
    { value: 0, label: 'Out of stock only' },
    { value: 3, label: 'Stock ≤ 3' },
    { value: 5, label: 'Stock ≤ 5' },
    { value: 10, label: 'Stock ≤ 10' },
    { value: 15, label: 'Stock ≤ 15' },
    { value: 20, label: 'Stock ≤ 20' }
  ];

  readonly stockViewOptions: SearchableSelectOption[] = [
    { value: 'low', label: 'Low stock only' },
    { value: 'all', label: 'All products' }
  ];

  salesReport: SalesReport | null = null;
  purchaseReport: PurchaseReport | null = null;
  stockRows: StockReportRow[] = [];
  expenseRows: ExpenseReportRow[] = [];
  profit: ProfitReport | null = null;
  exportMessage = '';
  exporting = false;

  private readonly destroy$ = new Subject<void>();
  private readonly productSearch$ = new Subject<string>();
  private readonly salesReload$ = new Subject<void>();
  private readonly purchasesReload$ = new Subject<void>();

  get productSelectOptions(): SearchableSelectOption[] {
    return mapNamedOptions(this.products);
  }

  constructor(
    private api: ApiService,
    private route: ActivatedRoute,
    private exportPrint: ExportPrintService
  ) {}

  ngOnInit(): void {
    const reportType = this.route.snapshot.data['reportType'];
    if (reportType === 'sales' || reportType === 'purchases' || reportType === 'stock' || reportType === 'profit' || reportType === 'expenses') {
      this.activeTab = reportType;
    }

    this.setDateRange('month');
    this.applyRouteFilters();
    this.loadProducts();
    this.bindProductSearch();
    this.bindSalesReload();
    this.bindPurchasesReload();
    this.reloadActiveReport();
  }

  private applyRouteFilters(): void {
    const params = this.route.snapshot.queryParams;
    if (this.activeTab !== 'stock') return;

    this.stockView = 'low';
    if (params['belowMinimum'] === true || params['belowMinimum'] === 'true') {
      this.lowStockUseMinLevel = true;
      return;
    }

    const maxStock = Number(params['maxStock']);
    if (Number.isFinite(maxStock) && maxStock >= 0) {
      this.lowStockMax = maxStock;
      this.lowStockUseMinLevel = false;
    }
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  get salesRows(): SalesReportRow[] {
    return this.salesReport?.rows ?? [];
  }

  get salesSummary(): SalesReportSummary | null {
    return this.salesReport?.summary ?? null;
  }

  get purchaseRows(): PurchaseReportRow[] {
    return this.purchaseReport?.rows ?? [];
  }

  get purchaseSummary(): PurchaseReportSummary | null {
    return this.purchaseReport?.summary ?? null;
  }

  get activeReportTitle(): string {
    switch (this.activeTab) {
      case 'sales':
        return 'Sales Report';
      case 'purchases':
        return 'Purchase Report';
      case 'stock':
        return this.stockView === 'low' ? 'Low Stock Report' : 'Stock Report';
      case 'profit':
        return 'Profit Report';
      case 'expenses':
        return 'Expense Report';
    }
  }

  get activeRecordCount(): number {
    switch (this.activeTab) {
      case 'sales':
        return this.salesRows.length;
      case 'purchases':
        return this.purchaseRows.length;
      case 'stock':
        return this.stockRows.length;
      case 'expenses':
        return this.expenseRows.length;
      case 'profit':
        return this.profit ? 1 : 0;
    }
  }

  get activeFilterChips(): string[] {
    const chips: string[] = [];
    if (this.activeTab !== 'stock') {
      if (this.fromDate || this.toDate) {
        chips.push(`Period: ${formatAppDate(this.fromDate) || '…'} – ${formatAppDate(this.toDate) || '…'}`);
      }
    }
    if (this.activeTab === 'sales' || this.activeTab === 'purchases') {
      if (this.productId) {
        const name = this.products.find(p => p.id === this.productId)?.name;
        chips.push(name ? `Item: ${name}` : 'Item filter applied');
      }
      chips.push(this.hideFullyReturned ? 'Hide fully returned' : 'Include fully returned');
    }
    if (this.activeTab === 'stock') {
      chips.push(this.stockView === 'low' ? 'Low stock only' : 'All products');
      if (this.stockView === 'low') {
        chips.push(
          this.lowStockUseMinLevel
            ? 'At / below min level'
            : this.lowStockMax === 0
              ? 'Out of stock only'
              : `Stock ≤ ${this.lowStockMax}`
        );
      }
      if (this.search.trim()) chips.push(`Search: ${this.search.trim()}`);
    }
    return chips;
  }

  get stockOutOfStockCount(): number {
    return this.stockRows.reduce((sum, r) => sum + (r.currentStock <= 0 ? 1 : 0), 0);
  }

  get stockLowCount(): number {
    return this.stockRows.reduce((sum, r) => sum + (r.currentStock > 0 && r.currentStock <= 5 ? 1 : 0), 0);
  }

  get expenseTotal(): number {
    return this.expenseRows.reduce((sum, r) => sum + Number(r.amount || 0), 0);
  }

  get purchaseSummaryCards(): ReportSummaryCard[] {
    const s = this.purchaseSummary;
    if (!s) return [];
    return [
      { label: 'Gross purchases', value: this.fmt(s.grossPurchases), tone: 'primary' },
      { label: 'Returns in period', value: `−${this.fmt(s.returnsInPeriod)}`, tone: 'danger' },
      { label: 'Net purchases', value: this.fmt(s.netPurchases), tone: 'success', emphasize: true }
    ];
  }

  get expenseSummaryCards(): ReportSummaryCard[] {
    const total = this.expenseRows.reduce((sum, r) => sum + Number(r.amount || 0), 0);
    return [
      { label: 'Expense entries', value: this.expenseRows.length, tone: 'primary' },
      { label: 'Total expenses', value: this.fmt(total), tone: 'danger', emphasize: true }
    ];
  }

  setTab(tab: 'sales' | 'purchases' | 'stock' | 'profit' | 'expenses'): void {
    this.activeTab = tab;
    this.reloadActiveReport();
  }

  setDateRange(range: 'today' | 'week' | 'month'): void {
    const today = new Date();
    const end = this.toIsoDate(today);
    const start = new Date(today);

    if (range === 'week') {
      start.setDate(start.getDate() - 6);
    } else if (range === 'month') {
      start.setDate(1);
    }

    this.fromDate = this.toIsoDate(start);
    this.toDate = end;
  }

  applyDateRange(range: 'today' | 'week' | 'month'): void {
    this.setDateRange(range);
    if (this.activeTab === 'stock') return;
    this.reloadActiveReport();
  }

  onHideFullyReturnedChange(): void {
    this.reloadActiveReport();
  }

  /** Use the event value — do not rely on ngModel timing. */
  onProductSelected(value: unknown): void {
    this.productId = value == null || value === '' ? null : Number(value);
    if (this.productId !== null && Number.isNaN(this.productId)) {
      this.productId = null;
    }
    this.reloadActiveReport();
  }

  onProductSearch(query: string): void {
    this.productSearch$.next(query.trim());
  }

  reloadActiveReport(): void {
    if (this.activeTab === 'sales') this.loadSales();
    else if (this.activeTab === 'purchases') this.loadPurchases();
    else if (this.activeTab === 'stock') this.loadStock();
    else if (this.activeTab === 'profit') this.loadProfit();
    else if (this.activeTab === 'expenses') this.loadExpenses();
  }

  returnStatusLabel(status: string): string {
    switch (status) {
      case 'Full':
        return 'Fully returned';
      case 'Partial':
        return 'Partial return';
      default:
        return '';
    }
  }

  loadSales(): void {
    this.salesReload$.next();
  }

  loadPurchases(): void {
    this.purchasesReload$.next();
  }

  loadStock(): void {
    this.loading = true;
    const params: Record<string, string | number | boolean | undefined> = {};
    const q = this.search.trim();
    if (q) params['search'] = q;

    if (this.stockView === 'low') {
      if (this.lowStockUseMinLevel) {
        params['belowMinimumOnly'] = true;
      } else {
        params['maxStock'] = this.lowStockMax;
      }
    }

    this.api
      .get<StockReportRow[]>('/reports/stock', params)
      .pipe(finalize(() => (this.loading = false)))
      .subscribe({ next: res => (this.stockRows = res.data ?? []) });
  }

  onStockFiltersChange(): void {
    if (this.activeTab === 'stock') this.loadStock();
  }

  onLowStockThresholdChange(value: unknown): void {
    const n = Number(value);
    this.lowStockMax = Number.isFinite(n) && n >= 0 ? n : 5;
    this.lowStockUseMinLevel = false;
    this.onStockFiltersChange();
  }

  onStockViewChange(value: unknown): void {
    this.stockView = value === 'all' ? 'all' : 'low';
    this.onStockFiltersChange();
  }

  loadProfit(): void {
    this.loading = true;
    const params: Record<string, string | number | boolean | undefined> = {};
    if (this.fromDate) params['fromDate'] = this.fromDate;
    if (this.toDate) params['toDate'] = this.toDate;
    this.api
      .get<ProfitReport>('/reports/profit', params)
      .pipe(finalize(() => (this.loading = false)))
      .subscribe({ next: res => (this.profit = res.data ?? null) });
  }

  loadExpenses(): void {
    this.loading = true;
    const params: Record<string, string | number | boolean | undefined> = {};
    if (this.fromDate) params['fromDate'] = this.fromDate;
    if (this.toDate) params['toDate'] = this.toDate;
    this.api
      .get<ExpenseReportRow[]>('/reports/expenses', params)
      .pipe(finalize(() => (this.loading = false)))
      .subscribe({ next: res => (this.expenseRows = res.data ?? []) });
  }

  private bindSalesReload(): void {
    this.salesReload$
      .pipe(
        switchMap(() => {
          this.loading = true;
          this.salesReport = null;
          return this.api
            .get<SalesReport>('/reports/sales', this.buildTxnReportParams())
            .pipe(finalize(() => (this.loading = false)));
        }),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: res => (this.salesReport = res.data ?? null)
      });
  }

  private bindPurchasesReload(): void {
    this.purchasesReload$
      .pipe(
        switchMap(() => {
          this.loading = true;
          this.purchaseReport = null;
          return this.api
            .get<PurchaseReport>('/reports/purchases', this.buildTxnReportParams())
            .pipe(finalize(() => (this.loading = false)));
        }),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: res => (this.purchaseReport = res.data ?? null)
      });
  }

  private buildTxnReportParams(): Record<string, string | number | boolean | undefined> {
    const params: Record<string, string | number | boolean | undefined> = {
      hideFullyReturned: this.hideFullyReturned
    };
    if (this.fromDate) params['fromDate'] = this.fromDate;
    if (this.toDate) params['toDate'] = this.toDate;
    if (this.productId != null && this.productId > 0) {
      params['productId'] = this.productId;
    }
    return params;
  }

  private loadProducts(search = ''): void {
    const params: QueryParams = {
      pageSize: search ? ListPagination.pickerSearchPageSize : ListPagination.pickerBrowsePageSize
    };
    if (search) params['search'] = search;

    this.api
      .get<PaginatedList<{ productId: number; productName: string; sku?: string }>>('/products', params)
      .subscribe({
        next: res => {
          this.products = (res.data?.items ?? []).map(p => ({
            id: p.productId,
            name: p.sku ? `${p.productName} (${p.sku})` : p.productName
          }));
        }
      });
  }

  private bindProductSearch(): void {
    this.productSearch$
      .pipe(
        debounceTime(250),
        distinctUntilChanged(),
        switchMap(q => {
          const params: QueryParams = {
            pageSize: q ? ListPagination.pickerSearchPageSize : ListPagination.pickerBrowsePageSize
          };
          if (q) params['search'] = q;
          return this.api.get<PaginatedList<{ productId: number; productName: string; sku?: string }>>(
            '/products',
            params
          );
        }),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: res => {
          const mapped = (res.data?.items ?? []).map(p => ({
            id: p.productId,
            name: p.sku ? `${p.productName} (${p.sku})` : p.productName
          }));

          // Keep the currently selected item visible even if search excluded it.
          if (this.productId && !mapped.some(p => p.id === this.productId)) {
            const kept = this.products.find(p => p.id === this.productId);
            this.products = kept ? [kept, ...mapped] : mapped;
          } else {
            this.products = mapped;
          }
        }
      });
  }

  async exportActiveExcel(): Promise<void> {
    if (this.exporting) return;
    this.exporting = true;
    this.exportMessage = '';
    try {
      const payload = this.buildActiveExportPayload();
      if (!payload || !payload.rows.length) {
        this.exportMessage = 'No rows to export.';
        return;
      }
      this.exportPrint.exportReportExcel({
        title: payload.title,
        filename: payload.excelFilename,
        columns: payload.columns.map(c => c.header),
        rows: payload.rows,
        summaryLines: payload.summaryLines,
        filters: this.activeFilterChips
      });
      this.exportMessage = 'Excel downloaded.';
    } finally {
      this.exporting = false;
    }
  }

  printActive(): void {
    const payload = this.buildActiveExportPayload();
    if (!payload || !payload.rows.length) {
      this.exportMessage = 'No rows to print.';
      return;
    }
    this.exportPrint.printReport({
      title: payload.title,
      columns: payload.columns.map(c => ({ header: c.header, align: c.align })),
      rows: payload.rows,
      summaryLines: payload.summaryLines,
      filters: this.activeFilterChips
    });
  }

  async exportActivePdf(share = false): Promise<void> {
    if (this.exporting) return;
    this.exporting = true;
    this.exportMessage = '';

    try {
      const payload = this.buildActiveExportPayload();
      if (!payload || !payload.rows.length) {
        this.exportMessage = 'No rows to export.';
        return;
      }

      const result = await this.exportPrint.exportReportPdf({
        title: payload.title,
        subtitle: payload.subtitle,
        filename: payload.pdfFilename,
        share,
        summaryLines: payload.summaryLines,
        columns: payload.columns,
        rows: payload.rows,
        filters: this.activeFilterChips,
        totalRecords: payload.rows.length
      });

      if (result === 'empty') this.exportMessage = 'No rows to export.';
      else if (result === 'shared') this.exportMessage = 'PDF shared.';
      else if (result === 'downloaded') this.exportMessage = share ? 'PDF downloaded — open WhatsApp to send it.' : 'PDF downloaded.';
      else if (result === 'cancelled') this.exportMessage = 'Share cancelled.';
      else this.exportMessage = 'Could not export PDF.';
    } finally {
      this.exporting = false;
    }
  }

  private buildActiveExportPayload(): {
    title: string;
    subtitle?: string;
    pdfFilename: string;
    excelFilename: string;
    columns: Array<{ header: string; align?: 'left' | 'right' | 'center' }>;
    rows: Array<Array<string | number>>;
    summaryLines?: Array<{ label: string; value: string }>;
  } | null {
    const period =
      this.activeTab === 'stock'
        ? undefined
        : `${formatAppDate(this.fromDate)} – ${formatAppDate(this.toDate)}`;

    if (this.activeTab === 'sales') {
      return {
        title: 'Sales Report',
        subtitle: period,
        pdfFilename: `Sales-Report-${this.fromDate}-${this.toDate}.pdf`,
        excelFilename: `Sales-Report-${this.fromDate}-${this.toDate}.xlsx`,
        summaryLines: this.salesSummary
          ? [
              { label: 'Gross sales', value: this.fmt(this.salesSummary.grossSales) },
              { label: 'Returns in period', value: this.fmt(this.salesSummary.returnsInPeriod) },
              { label: 'Net sales', value: this.fmt(this.salesSummary.netSales) },
              { label: 'Net profit', value: this.fmt(this.salesSummary.netProfit) }
            ]
          : undefined,
        columns: [
          { header: 'Invoice' },
          { header: 'Date', align: 'center' },
          { header: 'Customer' },
          { header: 'Gross', align: 'right' },
          { header: 'Returned', align: 'right' },
          { header: 'Net', align: 'right' },
          { header: 'Status', align: 'center' }
        ],
        rows: this.salesRows.map(r => [
          r.saleNumber,
          formatAppDate(r.saleDate),
          r.customerName || 'Walk-in',
          this.fmt(r.grandTotal),
          this.fmt(r.returnedAmount),
          this.fmt(r.netAmount),
          this.returnStatusLabel(r.returnStatus) || '—'
        ])
      };
    }

    if (this.activeTab === 'purchases') {
      return {
        title: 'Purchase Report',
        subtitle: period,
        pdfFilename: `Purchase-Report-${this.fromDate}-${this.toDate}.pdf`,
        excelFilename: `Purchase-Report-${this.fromDate}-${this.toDate}.xlsx`,
        summaryLines: this.purchaseSummary
          ? [
              { label: 'Gross purchases', value: this.fmt(this.purchaseSummary.grossPurchases) },
              { label: 'Net purchases', value: this.fmt(this.purchaseSummary.netPurchases) }
            ]
          : undefined,
        columns: [
          { header: 'Invoice' },
          { header: 'Date', align: 'center' },
          { header: 'Supplier' },
          { header: 'Gross', align: 'right' },
          { header: 'Returned', align: 'right' },
          { header: 'Net', align: 'right' },
          { header: 'Status', align: 'center' }
        ],
        rows: this.purchaseRows.map(r => [
          r.purchaseNumber,
          formatAppDate(r.invoiceDate),
          r.supplierName,
          this.fmt(r.grandTotal),
          this.fmt(r.returnedAmount),
          this.fmt(r.netAmount),
          this.returnStatusLabel(r.returnStatus) || '—'
        ])
      };
    }

    if (this.activeTab === 'stock') {
      return {
        title: this.stockView === 'low' ? 'Low Stock Report' : 'Stock Report',
        pdfFilename: 'Stock-Report.pdf',
        excelFilename: 'Stock-Report.xlsx',
        columns: [
          { header: 'Product' },
          { header: 'SKU' },
          { header: 'Category' },
          { header: 'Stock', align: 'right' },
          { header: 'Min level', align: 'right' },
          { header: 'Value', align: 'right' },
          { header: 'Sell Price', align: 'right' }
        ],
        rows: this.stockRows.map(r => [
          r.productName,
          r.sku || '—',
          r.categoryName || '—',
          this.fmt(r.currentStock),
          this.fmt(r.minimumStock ?? 0),
          this.fmt(r.inventoryValue),
          this.fmt(r.sellingPrice)
        ])
      };
    }

    if (this.activeTab === 'profit') {
      return {
        title: 'Profit Report',
        subtitle: period,
        pdfFilename: `Profit-Report-${this.fromDate}-${this.toDate}.pdf`,
        excelFilename: `Profit-Report-${this.fromDate}-${this.toDate}.xlsx`,
        columns: [
          { header: 'Metric' },
          { header: 'Amount', align: 'right' }
        ],
        rows: this.profit
          ? [
              ['Total sales', this.fmt(this.profit.totalSales)],
              ['Total cost', this.fmt(this.profit.totalCost)],
              ['Gross profit', this.fmt(this.profit.grossProfit)],
              ['Expenses', this.fmt(this.profit.totalExpenses)],
              ['Sale returns', this.fmt(this.profit.totalSaleReturns)],
              ['Net profit', this.fmt(this.profit.netProfit)]
            ]
          : []
      };
    }

    if (this.activeTab === 'expenses') {
      return {
        title: 'Expense Report',
        subtitle: period,
        pdfFilename: `Expense-Report-${this.fromDate}-${this.toDate}.pdf`,
        excelFilename: `Expense-Report-${this.fromDate}-${this.toDate}.xlsx`,
        columns: [
          { header: 'Number' },
          { header: 'Date', align: 'center' },
          { header: 'Category' },
          { header: 'Amount', align: 'right' },
          { header: 'Description' }
        ],
        rows: this.expenseRows.map(r => [
          r.expenseNumber,
          formatAppDate(r.expenseDate),
          r.categoryName,
          this.fmt(r.amount),
          r.description || '—'
        ])
      };
    }

    return null;
  }

  private fmt(value: number): string {
    return Number(value || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  private toIsoDate(value: Date): string {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
}
