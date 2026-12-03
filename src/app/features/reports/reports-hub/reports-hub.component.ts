import { Component, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Subject, debounceTime, distinctUntilChanged, finalize, firstValueFrom, switchMap, takeUntil } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { ExportPrintService } from '../../../core/services/export-print.service';
import { whatsAppSendUrl } from '../../../core/services/pdf-share.service';
import { PaginatedList, getApiErrorMessage } from '../../../core/models/api.models';
import { ListPagination, QueryParams } from '../../../core/utils/list-pagination';
import { mapNamedOptions, SearchableSelectOption } from '../../../shared/components/searchable-select/searchable-select.models';
import { businessTodayIsoDate, formatAppDate, isoToLocalDate } from '../../../core/utils/date-format';
import { ReportSummaryCard } from '../../../shared/components/report-summary/report-summary.component';
import { LookupsService } from '../../../core/services/lookups.service';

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
  discountTotal: number;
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
  discountTotal: number;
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

interface StockReportSummary {
  itemCount: number;
  outOfStockCount: number;
  lowStockCount: number;
  totalQuantity: number;
  totalValue: number;
}

interface StockReport {
  summary: StockReportSummary;
  items: PaginatedList<StockReportRow>;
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

interface ItemSalesReportRow {
  productId: number;
  productName: string;
  sku: string;
  transactionType: string;
  quantity: number;
  amount: number;
  profit: number;
}

interface ItemSalesReportSummary {
  quantitySold: number;
  quantityReturned: number;
  netQuantity: number;
  grossAmount: number;
  netAmount: number;
  grossProfit: number;
  netProfit: number;
}

interface ItemSalesReport {
  summary: ItemSalesReportSummary;
  rows: ItemSalesReportRow[];
}

interface CustomerSalesReportRow {
  customerId: number | null;
  customerName: string;
  billCount: number;
  quantitySold: number;
  quantityReturned: number;
  netQuantity: number;
  grossAmount: number;
  returnedAmount: number;
  netAmount: number;
  netProfit: number;
  balanceAmount: number;
}

interface CustomerSalesReport {
  summary: SalesReportSummary;
  rows: CustomerSalesReportRow[];
}

interface ItemPurchaseReportRow {
  productId: number;
  productName: string;
  sku: string;
  quantityPurchased: number;
  quantityReturned: number;
  netQuantity: number;
  avgRate: number;
  grossAmount: number;
  netAmount: number;
}

interface ItemPurchaseReportSummary {
  quantityPurchased: number;
  quantityReturned: number;
  netQuantity: number;
  grossAmount: number;
  netAmount: number;
}

interface ItemPurchaseReport {
  summary: ItemPurchaseReportSummary;
  rows: ItemPurchaseReportRow[];
}

interface SupplierPurchaseReportRow {
  supplierId: number;
  supplierName: string;
  billCount: number;
  quantityPurchased: number;
  quantityReturned: number;
  netQuantity: number;
  grossAmount: number;
  returnedAmount: number;
  netAmount: number;
  balanceAmount: number;
}

interface SupplierPurchaseReport {
  summary: PurchaseReportSummary;
  rows: SupplierPurchaseReportRow[];
}

interface NamedOption {
  id: number;
  name: string;
}

type SalesView = 'invoice' | 'item' | 'customer';
type PurchaseView = 'invoice' | 'item' | 'supplier';
type ExpenseView = 'detail' | 'category';

@Component({
  selector: 'app-reports-hub',
  templateUrl: './reports-hub.component.html',
  standalone: false
})
export class ReportsHubComponent implements OnInit, OnDestroy {
  activeTab: 'sales' | 'purchases' | 'stock' | 'profit' | 'expenses' | 'item-sales' = 'sales';
  loading = false;
  loadError = '';
  fromDate = '';
  toDate = '';
  search = '';
  productId: number | null = null;
  products: NamedOption[] = [];
  hideFullyReturned = true;
  salesView: SalesView = 'invoice';
  purchaseView: PurchaseView = 'invoice';
  expenseView: ExpenseView = 'detail';
  customerId: number | null = null;
  supplierId: number | null = null;
  customers: NamedOption[] = [];
  suppliers: NamedOption[] = [];
  /** Stock tab: show all items, or only low stock. */
  stockView: 'all' | 'low' = 'all';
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
    { value: 'all', label: 'All items' },
    { value: 'low', label: 'Low stock only' }
  ];

  readonly salesViewOptions: SearchableSelectOption[] = [
    { value: 'invoice', label: 'Invoice-wise' },
    { value: 'item', label: 'Item-wise' },
    { value: 'customer', label: 'Customer-wise' }
  ];

  readonly purchaseViewOptions: SearchableSelectOption[] = [
    { value: 'invoice', label: 'Invoice-wise' },
    { value: 'item', label: 'Item-wise' },
    { value: 'supplier', label: 'Supplier-wise' }
  ];

  readonly expenseViewOptions: SearchableSelectOption[] = [
    { value: 'detail', label: 'Expense-wise' },
    { value: 'category', label: 'Category-wise' }
  ];

  salesReport: SalesReport | null = null;
  purchaseReport: PurchaseReport | null = null;
  stockRows: StockReportRow[] = [];
  stockSummary: StockReportSummary | null = null;
  stockPagination = new ListPagination();
  expenseRows: ExpenseReportRow[] = [];
  itemSalesReport: ItemSalesReport | null = null;
  customerSalesReport: CustomerSalesReport | null = null;
  itemPurchaseReport: ItemPurchaseReport | null = null;
  supplierPurchaseReport: SupplierPurchaseReport | null = null;
  profit: ProfitReport | null = null;
  exportMessage = '';
  exporting = false;

  private readonly destroy$ = new Subject<void>();
  private readonly productSearch$ = new Subject<string>();
  private readonly customerSearch$ = new Subject<string>();
  private readonly supplierSearch$ = new Subject<string>();
  private readonly salesReload$ = new Subject<void>();
  private readonly purchasesReload$ = new Subject<void>();
  private readonly stockReload$ = new Subject<void>();

  get productSelectOptions(): SearchableSelectOption[] {
    return mapNamedOptions(this.products);
  }

  get customerSelectOptions(): SearchableSelectOption[] {
    return mapNamedOptions(this.customers);
  }

  get supplierSelectOptions(): SearchableSelectOption[] {
    return mapNamedOptions(this.suppliers);
  }

  constructor(
    private api: ApiService,
    private route: ActivatedRoute,
    private exportPrint: ExportPrintService,
    private lookupsService: LookupsService
  ) {}

  ngOnInit(): void {
    const reportType = this.route.snapshot.data['reportType'];
    if (reportType === 'sales' || reportType === 'purchases' || reportType === 'stock' || reportType === 'profit' || reportType === 'expenses' || reportType === 'item-sales') {
      this.activeTab = reportType === 'item-sales' ? 'sales' : reportType;
    }
    if (reportType === 'item-sales') this.salesView = 'item';
    if (this.salesView === 'item') this.customerId = null;

    this.setDateRange();
    this.applyRouteFilters();
    this.bindProductSearch();
    this.bindPartySearch();
    this.bindStockReload();
    // Stock report does not need customer/supplier/product pickers — loading them
    // on a weak client makes the page look stuck while stock is also loading.
    if (this.activeTab === 'sales' || this.activeTab === 'purchases') {
      this.loadLookups();
      this.loadProducts();
    }
    this.bindSalesReload();
    this.bindPurchasesReload();
    this.reloadActiveReport();
  }

  private applyRouteFilters(): void {
    const params = this.route.snapshot.queryParams;
    const view = typeof params['view'] === 'string' ? params['view'] : '';

    if (this.activeTab === 'sales' && (view === 'invoice' || view === 'item' || view === 'customer')) {
      this.salesView = view;
    }
    if (this.activeTab === 'purchases' && (view === 'invoice' || view === 'item' || view === 'supplier')) {
      this.purchaseView = view;
    }
    if (this.activeTab === 'expenses' && (view === 'detail' || view === 'category')) {
      this.expenseView = view;
    }

    if (this.activeTab !== 'stock') return;

    this.stockView = 'all';
    if (view === 'low' || params['belowMinimum'] === true || params['belowMinimum'] === 'true') {
      this.stockView = 'low';
      this.lowStockUseMinLevel = params['belowMinimum'] === true || params['belowMinimum'] === 'true';
    }

    const maxStock = Number(params['maxStock']);
    if (Number.isFinite(maxStock) && maxStock >= 0) {
      this.stockView = 'low';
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
        if (this.salesView === 'item') return 'Sales Report · Item-wise';
        if (this.salesView === 'customer') return 'Sales Report · Customer-wise';
        return 'Sales Report · Invoice-wise';
      case 'purchases':
        if (this.purchaseView === 'item') return 'Purchase Report · Item-wise';
        if (this.purchaseView === 'supplier') return 'Purchase Report · Supplier-wise';
        return 'Purchase Report · Invoice-wise';
      case 'stock':
        return this.stockView === 'low' ? 'Low Stock Report' : 'Stock Report';
      case 'profit':
        return 'Profit Report';
      case 'expenses':
        return this.expenseView === 'category' ? 'Expense Report · Category-wise' : 'Expense Report';
      case 'item-sales':
        return 'Sales Report · Item-wise';
    }
  }

  get activeRecordCount(): number {
    switch (this.activeTab) {
      case 'sales':
        if (this.salesView === 'item') return this.itemSalesRows.length;
        if (this.salesView === 'customer') return this.customerSalesRows.length;
        return this.salesRows.length;
      case 'purchases':
        if (this.purchaseView === 'item') return this.itemPurchaseRows.length;
        if (this.purchaseView === 'supplier') return this.supplierPurchaseRows.length;
        return this.purchaseRows.length;
      case 'stock':
        return this.stockSummary?.itemCount ?? this.stockRows.length;
      case 'expenses':
        return this.expenseView === 'category' ? this.expenseCategoryRows.length : this.expenseRows.length;
      case 'item-sales':
        return this.itemSalesRows.length;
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
    if (this.activeTab === 'sales' || this.activeTab === 'purchases' || this.activeTab === 'item-sales') {
      if (this.productId) {
        const name = this.products.find(p => p.id === this.productId)?.name;
        chips.push(name ? `Item: ${name}` : 'Item filter applied');
      }
    }
    if (this.activeTab === 'sales' && this.salesView !== 'item' && this.customerId) {
      const name = this.customers.find(c => c.id === this.customerId)?.name;
      chips.push(name ? `Customer: ${name}` : 'Customer filter applied');
    }
    if (this.activeTab === 'purchases' && this.supplierId) {
      const name = this.suppliers.find(s => s.id === this.supplierId)?.name;
      chips.push(name ? `Supplier: ${name}` : 'Supplier filter applied');
    }
    if (this.activeTab === 'sales') {
      chips.push(this.salesView === 'item' ? 'Item-wise' : this.salesView === 'customer' ? 'Customer-wise' : 'Invoice-wise');
    }
    if (this.activeTab === 'purchases') {
      chips.push(this.purchaseView === 'item' ? 'Item-wise' : this.purchaseView === 'supplier' ? 'Supplier-wise' : 'Invoice-wise');
    }
    if (this.activeTab === 'expenses') {
      chips.push(this.expenseView === 'category' ? 'Category-wise' : 'Expense-wise');
    }
    if (this.activeTab === 'sales' || this.activeTab === 'purchases') {
      chips.push(this.hideFullyReturned ? 'Hide fully returned' : 'Include fully returned');
    }
    if (this.activeTab === 'stock') {
      chips.push(`As of ${formatAppDate(this.stockAsOfDate)}`);
      chips.push(this.stockView === 'low' ? 'Low stock only' : 'All items');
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
    return this.stockSummary?.outOfStockCount ?? 0;
  }

  get stockLowCount(): number {
    return this.stockSummary?.lowStockCount ?? 0;
  }

  get stockAsOfDate(): string {
    return businessTodayIsoDate();
  }

  stockRateAmount(row: StockReportRow): number {
    const stored = Number(row.inventoryValue);
    if (Number.isFinite(stored)) return stored;
    return Number(row.currentStock || 0) * Number(row.weightedAverageCost || 0);
  }

  get stockAvailableTotal(): number {
    return this.stockSummary?.totalQuantity ?? 0;
  }

  get stockValueTotal(): number {
    return this.stockSummary?.totalValue ?? 0;
  }

  get expenseTotal(): number {
    return this.expenseRows.reduce((sum, r) => sum + Number(r.amount || 0), 0);
  }

  get expenseCategoryRows(): Array<{ categoryName: string; count: number; amount: number }> {
    const map = new Map<string, { count: number; amount: number }>();
    for (const row of this.expenseRows) {
      const key = row.categoryName || 'Uncategorized';
      const current = map.get(key) ?? { count: 0, amount: 0 };
      current.count += 1;
      current.amount += Number(row.amount || 0);
      map.set(key, current);
    }
    return [...map.entries()]
      .map(([categoryName, v]) => ({ categoryName, count: v.count, amount: v.amount }))
      .sort((a, b) => b.amount - a.amount);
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

  setDateRange(): void {
    if (this.activeTab === 'sales') {
      this.setTodayRange();
      return;
    }

    const todayIso = businessTodayIsoDate();
    const today = isoToLocalDate(todayIso) ?? new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), 1);
    this.fromDate = this.toIsoDate(start);
    this.toDate = todayIso;
  }

  private setTodayRange(): void {
    const today = businessTodayIsoDate();
    this.fromDate = today;
    this.toDate = today;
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

  onCustomerSearch(query: string): void {
    this.customerSearch$.next(query.trim());
  }

  onSupplierSearch(query: string): void {
    this.supplierSearch$.next(query.trim());
  }

  reloadActiveReport(): void {
    if (this.activeTab === 'sales') {
      if (this.salesView === 'item') this.loadItemSales();
      else if (this.salesView === 'customer') this.loadCustomerSales();
      else this.loadSales();
    } else if (this.activeTab === 'purchases') {
      if (this.purchaseView === 'item') this.loadItemPurchases();
      else if (this.purchaseView === 'supplier') this.loadSupplierPurchases();
      else this.loadPurchases();
    } else if (this.activeTab === 'stock') this.loadStock();
    else if (this.activeTab === 'profit') this.loadProfit();
    else if (this.activeTab === 'expenses') this.loadExpenses();
    else if (this.activeTab === 'item-sales') this.loadItemSales();
  }

  onSalesViewChange(value: unknown): void {
    const nextView = value === 'item' || value === 'customer' ? value : 'invoice';
    if (nextView === 'item' && this.salesView !== 'item') {
      this.customerId = null;
    }
    this.salesView = nextView;
    this.reloadActiveReport();
  }

  onPurchaseViewChange(value: unknown): void {
    this.purchaseView = value === 'item' || value === 'supplier' ? value : 'invoice';
    this.reloadActiveReport();
  }

  onExpenseViewChange(value: unknown): void {
    this.expenseView = value === 'category' ? 'category' : 'detail';
  }

  onCustomerSelected(value: unknown): void {
    this.customerId = value == null || value === '' ? null : Number(value);
    if (this.customerId !== null && Number.isNaN(this.customerId)) this.customerId = null;
    this.reloadActiveReport();
  }

  onSupplierSelected(value: unknown): void {
    this.supplierId = value == null || value === '' ? null : Number(value);
    if (this.supplierId !== null && Number.isNaN(this.supplierId)) this.supplierId = null;
    this.reloadActiveReport();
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
    this.stockReload$.next();
  }

  onStockPageChange(page: number): void {
    this.stockPagination.pageNumber = page;
    this.loadStock();
  }

  onStockPageSizeChange(size: number): void {
    this.stockPagination.pageSize = size;
    this.stockPagination.reset();
    this.loadStock();
  }

  onStockFiltersChange(): void {
    if (this.activeTab === 'stock') {
      this.stockPagination.reset();
      this.loadStock();
    }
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
      .pipe(finalize(() => (this.loading = false)), takeUntil(this.destroy$))
      .subscribe({ next: res => (this.profit = res.data ?? null) });
  }

  loadExpenses(): void {
    this.loading = true;
    const params: Record<string, string | number | boolean | undefined> = {};
    if (this.fromDate) params['fromDate'] = this.fromDate;
    if (this.toDate) params['toDate'] = this.toDate;
    this.api
      .get<ExpenseReportRow[]>('/reports/expenses', params)
      .pipe(finalize(() => (this.loading = false)), takeUntil(this.destroy$))
      .subscribe({ next: res => (this.expenseRows = res.data ?? []) });
  }

  get itemSalesRows(): ItemSalesReportRow[] {
    return this.itemSalesReport?.rows ?? [];
  }

  get itemSalesSummary(): ItemSalesReportSummary | null {
    return this.itemSalesReport?.summary ?? null;
  }

  get customerSalesRows(): CustomerSalesReportRow[] {
    return this.customerSalesReport?.rows ?? [];
  }

  get customerSalesSummary(): SalesReportSummary | null {
    return this.customerSalesReport?.summary ?? null;
  }

  get itemPurchaseRows(): ItemPurchaseReportRow[] {
    return this.itemPurchaseReport?.rows ?? [];
  }

  get itemPurchaseSummary(): ItemPurchaseReportSummary | null {
    return this.itemPurchaseReport?.summary ?? null;
  }

  get supplierPurchaseRows(): SupplierPurchaseReportRow[] {
    return this.supplierPurchaseReport?.rows ?? [];
  }

  get supplierPurchaseSummary(): PurchaseReportSummary | null {
    return this.supplierPurchaseReport?.summary ?? null;
  }

  get displayedSalesSummary(): SalesReportSummary | null {
    if (this.salesView === 'customer') return this.customerSalesSummary;
    return this.salesSummary;
  }

  get displayedPurchaseSummary(): PurchaseReportSummary | null {
    if (this.purchaseView === 'supplier') return this.supplierPurchaseSummary;
    return this.purchaseSummary;
  }

  loadItemSales(): void {
    this.loading = true;
    this.api
      .get<ItemSalesReport>('/reports/item-sales', this.buildSalesGroupParams())
      .pipe(finalize(() => (this.loading = false)), takeUntil(this.destroy$))
      .subscribe({ next: res => (this.itemSalesReport = res.data ?? null) });
  }

  loadCustomerSales(): void {
    this.loading = true;
    this.api
      .get<CustomerSalesReport>('/reports/customer-sales', this.buildTxnReportParams())
      .pipe(finalize(() => (this.loading = false)), takeUntil(this.destroy$))
      .subscribe({ next: res => (this.customerSalesReport = res.data ?? null) });
  }

  loadItemPurchases(): void {
    this.loading = true;
    this.api
      .get<ItemPurchaseReport>('/reports/item-purchases', this.buildPurchaseGroupParams())
      .pipe(finalize(() => (this.loading = false)), takeUntil(this.destroy$))
      .subscribe({ next: res => (this.itemPurchaseReport = res.data ?? null) });
  }

  loadSupplierPurchases(): void {
    this.loading = true;
    this.api
      .get<SupplierPurchaseReport>('/reports/supplier-purchases', this.buildTxnReportParams())
      .pipe(finalize(() => (this.loading = false)), takeUntil(this.destroy$))
      .subscribe({ next: res => (this.supplierPurchaseReport = res.data ?? null) });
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

  /** All filtered stock rows in one query. The grid stays on the current page. */
  private async fetchAllStockRows(): Promise<StockReportRow[]> {
    const total = this.stockPagination.totalCount;
    if (total > 0 && this.stockRows.length >= total) return this.stockRows;

    const params: Record<string, string | number | boolean | undefined> = {
      pageNumber: 1,
      pageSize: 0
    };
    const q = this.search.trim();
    if (q) params['search'] = q;
    if (this.stockView === 'low') {
      if (this.lowStockUseMinLevel) params['belowMinimumOnly'] = true;
      else params['maxStock'] = this.lowStockMax;
    }

    const res = await firstValueFrom(this.api.get<StockReport>('/reports/stock', params));
    return res.data?.items?.items ?? [];
  }

  private bindStockReload(): void {
    this.stockPagination.pageSize = 50;
    this.stockReload$
      .pipe(
        switchMap(() => {
          this.loading = true;
          this.loadError = '';
          const params: Record<string, string | number | boolean | undefined> = {
            pageNumber: this.stockPagination.pageNumber,
            pageSize: this.stockPagination.pageSize
          };
          const q = this.search.trim();
          if (q) params['search'] = q;
          if (this.stockView === 'low') {
            if (this.lowStockUseMinLevel) {
              params['belowMinimumOnly'] = true;
            } else {
              params['maxStock'] = this.lowStockMax;
            }
          }
          return this.api.get<StockReport>('/reports/stock', params).pipe(finalize(() => (this.loading = false)));
        }),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: res => {
          const report = res.data;
          this.stockSummary = report?.summary ?? null;
          this.stockRows = report?.items?.items ?? [];
          this.stockPagination.applyResponse(report?.items);
        },
        error: err => {
          this.stockSummary = null;
          this.stockRows = [];
          this.loadError = getApiErrorMessage(err, 'Stock report failed to load. Check API/SQL and try again.');
        }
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
    if (this.activeTab === 'sales' && this.customerId != null && this.customerId > 0) {
      params['customerId'] = this.customerId;
    }
    if (this.activeTab === 'purchases' && this.supplierId != null && this.supplierId > 0) {
      params['supplierId'] = this.supplierId;
    }
    return params;
  }

  private buildSalesGroupParams(): Record<string, string | number | boolean | undefined> {
    const params: Record<string, string | number | boolean | undefined> = {};
    if (this.fromDate) params['fromDate'] = this.fromDate;
    if (this.toDate) params['toDate'] = this.toDate;
    if (this.productId != null && this.productId > 0) params['productId'] = this.productId;
    return params;
  }

  private buildPurchaseGroupParams(): Record<string, string | number | boolean | undefined> {
    const params: Record<string, string | number | boolean | undefined> = {};
    if (this.fromDate) params['fromDate'] = this.fromDate;
    if (this.toDate) params['toDate'] = this.toDate;
    if (this.productId != null && this.productId > 0) params['productId'] = this.productId;
    if (this.supplierId != null && this.supplierId > 0) params['supplierId'] = this.supplierId;
    return params;
  }

  private loadLookups(): void {
    this.customerSearch$.next('');
    this.supplierSearch$.next('');
  }

  private bindPartySearch(): void {
    this.customerSearch$
      .pipe(
        debounceTime(250),
        distinctUntilChanged(),
        switchMap(q => this.lookupsService.searchCustomers(q)),
        takeUntil(this.destroy$)
      )
      .subscribe(items => {
        this.customers = this.lookupsService.mergeNamedOptions(this.customers, items, this.customerId);
      });
    this.supplierSearch$
      .pipe(
        debounceTime(250),
        distinctUntilChanged(),
        switchMap(q => this.lookupsService.searchSuppliers(q)),
        takeUntil(this.destroy$)
      )
      .subscribe(items => {
        this.suppliers = this.lookupsService.mergeNamedOptions(this.suppliers, items, this.supplierId);
      });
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
            name: p.productName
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
            name: p.productName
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
      const payload = await this.buildActiveExportPayload();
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
    } catch {
      this.exportMessage = 'Could not export.';
    } finally {
      this.exporting = false;
    }
  }

  async printActive(): Promise<void> {
    if (this.exporting) return;
    this.exporting = true;
    this.exportMessage = '';
    let payload: Awaited<ReturnType<ReportsHubComponent['buildActiveExportPayload']>>;
    try {
      payload = await this.buildActiveExportPayload();
    } catch {
      this.exportMessage = 'Could not print.';
      this.exporting = false;
      return;
    }
    this.exporting = false;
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
      const payload = await this.buildActiveExportPayload();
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
        totalRecords: payload.rows.length,
        totalsRow: payload.totalsRow,
        orientation: payload.orientation
      });

      if (result === 'empty') this.exportMessage = 'No rows to export.';
      else if (result === 'downloaded') {
        this.exportMessage = share
          ? 'WhatsApp opened. Attach the downloaded PDF and send.'
          : 'PDF downloaded.';
      }
      else this.exportMessage = 'Could not export PDF.';
    } finally {
      this.exporting = false;
    }
  }

  get whatsappShareHref(): string {
    return whatsAppSendUrl(`${this.activeReportTitle} PDF`);
  }

  onSharePdfClick(event: MouseEvent): void {
    if (this.loading || this.exporting) {
      event.preventDefault();
    }
  }

  private async buildActiveExportPayload(): Promise<{
    title: string;
    subtitle?: string;
    pdfFilename: string;
    excelFilename: string;
    columns: Array<{ header: string; align?: 'left' | 'right' | 'center'; maxWidth?: number }>;
    rows: Array<Array<string | number>>;
    summaryLines?: Array<{ label: string; value: string }>;
    totalsRow?: Array<string | number>;
    orientation?: 'portrait' | 'landscape';
  } | null> {
    const period =
      this.activeTab === 'stock'
        ? `As of ${formatAppDate(this.stockAsOfDate)}`
        : `${formatAppDate(this.fromDate)} – ${formatAppDate(this.toDate)}`;

    if (this.activeTab === 'sales') {
      if (this.salesView === 'item') return this.buildItemSalesExport(period);
      if (this.salesView === 'customer') {
        const s = this.displayedSalesSummary;
        return {
          title: this.activeReportTitle,
          subtitle: period,
          pdfFilename: `Sales-Customer-${this.fromDate}-${this.toDate}.pdf`,
          excelFilename: `Sales-Customer-${this.fromDate}-${this.toDate}.xlsx`,
          summaryLines: s
            ? [
                { label: 'Gross sales', value: this.fmt(s.grossSales) },
                { label: 'Discount', value: this.fmt(s.discountTotal) },
                { label: 'Returns in period', value: this.fmt(s.returnsInPeriod) },
                { label: 'Net sales', value: this.fmt(s.netSales) },
                { label: 'Net profit', value: this.fmt(s.netProfit) }
              ]
            : undefined,
          columns: [
            { header: 'Customer' },
            { header: 'Bills', align: 'right' },
            { header: 'Qty', align: 'right' },
            { header: 'Gross', align: 'right' },
            { header: 'Returned', align: 'right' },
            { header: 'Net', align: 'right' },
            { header: 'Profit', align: 'right' },
            { header: 'Balance', align: 'right' }
          ],
          rows: this.customerSalesRows.map(r => [
            r.customerName || 'Walk-in',
            r.billCount,
            this.fmt(r.netQuantity),
            this.fmt(r.grossAmount),
            this.fmt(r.returnedAmount),
            this.fmt(r.netAmount),
            this.fmt(r.netProfit),
            this.fmt(r.balanceAmount)
          ]),
          totalsRow: s
            ? [
                'Total',
                '',
                '',
                this.fmt(s.grossSales),
                this.fmt(s.returnsInPeriod),
                this.fmt(s.netSales),
                this.fmt(s.netProfit),
                ''
              ]
            : undefined
        };
      }
      const s = this.salesSummary;
      return {
        title: this.activeReportTitle,
        subtitle: period,
        pdfFilename: `Sales-Report-${this.fromDate}-${this.toDate}.pdf`,
        excelFilename: `Sales-Report-${this.fromDate}-${this.toDate}.xlsx`,
        summaryLines: s
          ? [
              { label: 'Gross sales', value: this.fmt(s.grossSales) },
              { label: 'Discount', value: this.fmt(s.discountTotal) },
              { label: 'Returns in period', value: this.fmt(s.returnsInPeriod) },
              { label: 'Net sales', value: this.fmt(s.netSales) },
              { label: 'Net profit', value: this.fmt(s.netProfit) }
            ]
          : undefined,
        columns: [
          { header: 'Invoice' },
          { header: 'Date', align: 'center' },
          { header: 'Customer' },
          { header: 'Gross', align: 'right' },
          { header: 'Returned', align: 'right' },
          { header: 'Net', align: 'right' },
          { header: 'Profit', align: 'right' },
          { header: 'Status', align: 'center' }
        ],
        rows: this.salesRows.map(r => [
          r.saleNumber,
          formatAppDate(r.saleDate),
          r.customerName || 'Walk-in',
          this.fmt(r.grandTotal),
          this.fmt(r.returnedAmount),
          this.fmt(r.netAmount),
          this.fmt(r.netProfitAmount),
          this.returnStatusLabel(r.returnStatus) || '—'
        ]),
        totalsRow: s
          ? [
              'Total',
              '',
              '',
              this.fmt(s.grossSales),
              this.fmt(s.returnsInPeriod),
              this.fmt(s.netSales),
              this.fmt(s.netProfit),
              ''
            ]
          : undefined
      };
    }

    if (this.activeTab === 'purchases') {
      if (this.purchaseView === 'item') {
        return {
          title: this.activeReportTitle,
          subtitle: period,
          pdfFilename: `Purchase-Item-${this.fromDate}-${this.toDate}.pdf`,
          excelFilename: `Purchase-Item-${this.fromDate}-${this.toDate}.xlsx`,
          summaryLines: this.itemPurchaseSummary
            ? [
                { label: 'Qty purchased', value: this.fmt(this.itemPurchaseSummary.quantityPurchased) },
                { label: 'Net qty', value: this.fmt(this.itemPurchaseSummary.netQuantity) },
                { label: 'Net amount', value: this.fmt(this.itemPurchaseSummary.netAmount) }
              ]
            : undefined,
          columns: [
            { header: 'Product' },
            { header: 'Qty', align: 'right' },
            { header: 'Rate', align: 'right' },
            { header: 'Returned', align: 'right' },
            { header: 'Net qty', align: 'right' },
            { header: 'Net amount', align: 'right' }
          ],
          rows: this.itemPurchaseRows.map(r => [
            r.productName,
            this.fmt(r.quantityPurchased),
            this.fmt(r.avgRate),
            this.fmt(r.quantityReturned),
            this.fmt(r.netQuantity),
            this.fmt(r.netAmount)
          ])
        };
      }
      if (this.purchaseView === 'supplier') {
        return {
          title: this.activeReportTitle,
          subtitle: period,
          pdfFilename: `Purchase-Supplier-${this.fromDate}-${this.toDate}.pdf`,
          excelFilename: `Purchase-Supplier-${this.fromDate}-${this.toDate}.xlsx`,
          summaryLines: this.displayedPurchaseSummary
            ? [
                { label: 'Gross purchases', value: this.fmt(this.displayedPurchaseSummary.grossPurchases) },
                { label: 'Net purchases', value: this.fmt(this.displayedPurchaseSummary.netPurchases) }
              ]
            : undefined,
          columns: [
            { header: 'Supplier' },
            { header: 'Bills', align: 'right' },
            { header: 'Qty', align: 'right' },
            { header: 'Gross', align: 'right' },
            { header: 'Returned', align: 'right' },
            { header: 'Net', align: 'right' },
            { header: 'Balance', align: 'right' }
          ],
          rows: this.supplierPurchaseRows.map(r => [
            r.supplierName,
            r.billCount,
            this.fmt(r.netQuantity),
            this.fmt(r.grossAmount),
            this.fmt(r.returnedAmount),
            this.fmt(r.netAmount),
            this.fmt(r.balanceAmount)
          ])
        };
      }
      return {
        title: this.activeReportTitle,
        subtitle: period,
        pdfFilename: `Purchase-Report-${this.fromDate}-${this.toDate}.pdf`,
        excelFilename: `Purchase-Report-${this.fromDate}-${this.toDate}.xlsx`,
        summaryLines: this.purchaseSummary
          ? [
              { label: 'Gross purchases', value: this.fmt(this.purchaseSummary.grossPurchases) },
              { label: 'Discount', value: this.fmt(this.purchaseSummary.discountTotal) },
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
      const stockRows = await this.fetchAllStockRows();
      return {
        title: this.stockView === 'low' ? 'Low Stock Report' : 'Stock Report',
        subtitle: period,
        pdfFilename: `Stock-Report-${this.stockAsOfDate}.pdf`,
        excelFilename: `Stock-Report-${this.stockAsOfDate}.xlsx`,
        summaryLines: [
          { label: 'As of', value: formatAppDate(this.stockAsOfDate) },
          { label: 'Available stock', value: this.fmt(this.stockAvailableTotal) },
          { label: 'Stock rate total', value: this.fmt(this.stockValueTotal) }
        ],
        columns: [
          { header: 'Item' },
          { header: 'Available Stock', align: 'right' },
          { header: 'Stock Rate', align: 'right' }
        ],
        rows: stockRows.map(r => [
          r.productName,
          this.fmt(r.currentStock),
          this.fmt(this.stockRateAmount(r))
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
      if (this.expenseView === 'category') {
        return {
          title: this.activeReportTitle,
          subtitle: period,
          pdfFilename: `Expense-Category-${this.fromDate}-${this.toDate}.pdf`,
          excelFilename: `Expense-Category-${this.fromDate}-${this.toDate}.xlsx`,
          columns: [
            { header: 'Category' },
            { header: 'Entries', align: 'right' },
            { header: 'Amount', align: 'right' }
          ],
          rows: this.expenseCategoryRows.map(r => [
            r.categoryName,
            r.count,
            this.fmt(r.amount)
          ])
        };
      }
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

    if (this.activeTab === 'item-sales') {
      return this.buildItemSalesExport(period);
    }

    return null;
  }

  private buildItemSalesExport(period?: string): {
    title: string;
    subtitle?: string;
    pdfFilename: string;
    excelFilename: string;
    columns: Array<{ header: string; align?: 'left' | 'right' | 'center'; maxWidth?: number }>;
    rows: Array<Array<string | number>>;
    summaryLines?: Array<{ label: string; value: string }>;
    totalsRow?: Array<string | number>;
  } {
    const s = this.itemSalesSummary;
    return {
      title: this.activeReportTitle,
      subtitle: period,
      pdfFilename: `Sales-Item-${this.fromDate}-${this.toDate}.pdf`,
      excelFilename: `Sales-Item-${this.fromDate}-${this.toDate}.xlsx`,
      summaryLines: s
        ? [
            { label: 'Qty sold', value: this.fmt(s.quantitySold) },
            { label: 'Net qty', value: this.fmt(s.netQuantity) },
            { label: 'Net amount', value: this.fmt(s.netAmount) },
            { label: 'Net profit', value: this.fmt(s.netProfit) }
          ]
        : undefined,
      columns: [
        { header: 'Item', maxWidth: 48 },
        { header: 'Quantity', align: 'right' },
        { header: 'Amount', align: 'right' },
        { header: 'Profit', align: 'right' },
        { header: 'Type', align: 'center' }
      ],
      rows: this.itemSalesRows.map(r => [
        r.productName,
        this.fmt(r.quantity),
        this.fmt(r.amount),
        this.fmt(r.profit),
        r.transactionType
      ]),
      totalsRow: s
        ? ['Total', this.fmt(s.netQuantity), this.fmt(s.netAmount), this.fmt(s.netProfit), '']
        : undefined
    };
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
