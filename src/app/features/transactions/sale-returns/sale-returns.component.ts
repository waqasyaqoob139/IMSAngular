import { Component, OnDestroy, OnInit } from '@angular/core';
import { FormArray, FormBuilder, Validators } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Subject, debounceTime, distinctUntilChanged, finalize, switchMap, takeUntil } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { LookupsService } from '../../../core/services/lookups.service';
import { getApiErrorMessage, PaginatedList } from '../../../core/models/api.models';
import { blockSaveIfInvalid } from '../../../core/utils/form-validation';
import { ListPagination, QueryParams } from '../../../core/utils/list-pagination';
import { mapNamedOptions, SearchableSelectOption } from '../../../shared/components/searchable-select/searchable-select.models';
import { focusLineField, focusNextHeaderField, focusTxnSelector, SALE_RETURN_HEADER_FOCUS_KEYS } from '../../../core/utils/txn-keyboard';
import { formatAppDate, todayDateTimeLocal, todayIsoDate } from '../../../core/utils/date-format';

interface NamedOption {
  id: number;
  name: string;
}

interface ReturnListItem {
  saleReturnId: number;
  saleReturnNumber: string;
  returnDate: string;
  saleId: number;
  saleNumber: string;
  customerName: string | null;
  grandTotal: number;
  createdByUsername?: string | null;
}

interface SaleOption {
  saleId: number;
  saleNumber: string;
  saleDate?: string;
  customerName: string;
  grandTotal: number;
  itemsSummary?: string;
}

interface SaleLine {
  saleLineId: number;
  productName: string;
  quantity: number;
  returnedQuantity: number;
  unitPrice: number;
}

interface SaleReturnDetailLine {
  saleReturnLineId: number;
  saleLineId: number;
  productId: number;
  productName: string;
  returnQuantity: number;
  unitPrice: number;
  unitCost: number;
  lineTotal: number;
}

interface SaleReturnDetail {
  saleReturnId: number;
  saleReturnNumber: string;
  saleId: number;
  saleNumber: string;
  customerId?: number | null;
  customerName?: string | null;
  returnDate: string;
  locationId: number;
  locationName: string;
  reason?: string | null;
  refundMethodId: number;
  refundMethodName: string;
  subTotal: number;
  taxAmount: number;
  grandTotal: number;
  createdOn: string;
  createdByUsername?: string | null;
  lines: SaleReturnDetailLine[];
}

@Component({
  selector: 'app-sale-returns',
  templateUrl: './sale-returns.component.html',
  styleUrl: './sale-returns.component.scss',
  standalone: false
})
export class SaleReturnsComponent implements OnInit, OnDestroy {
  items: ReturnListItem[] = [];
  sales: SaleOption[] = [];
  loading = false;
  saving = false;
  loadingDetail = false;
  showForm = false;
  viewId: number | null = null;
  viewDetail: SaleReturnDetail | null = null;
  loadingView = false;
  search = '';
  invoiceNo = '';
  customerId: number | null = null;
  productId: number | null = null;
  fromDate = '';
  toDate = '';
  customers: NamedOption[] = [];
  products: NamedOption[] = [];
  pagination = new ListPagination();
  message = '';
  errorMessage = '';
  form;
  private selectedSale: SaleOption | null = null;
  private readonly destroy$ = new Subject<void>();
  private readonly saleSearch$ = new Subject<string>();
  private readonly customerSearch$ = new Subject<string>();
  private readonly productSearch$ = new Subject<string>();

  constructor(
    private api: ApiService,
    private lookups: LookupsService,
    private fb: FormBuilder,
    private route: ActivatedRoute,
    private router: Router
  ) {
    this.form = this.fb.group({
      saleId: [null as number | null, Validators.required],
      returnDate: [todayDateTimeLocal(), Validators.required],
      reason: [''],
      refundMethodId: [1, Validators.required],
      taxAmount: [0, [Validators.min(0)]],
      lines: this.fb.array([])
    });
  }

  ngOnInit(): void {
    this.bindSaleSearch();
    this.bindCustomerSearch();
    this.bindProductSearch();
    this.loadSales();
    this.loadCustomers();
    this.loadProducts();
    this.route.queryParams.subscribe(() => this.resolveViewFromRoute());
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private resolveViewFromRoute(): void {
    const id = Number(this.route.snapshot.queryParams['id']);
    if (id > 0) {
      this.openViewById(id);
    } else if (this.route.snapshot.queryParams['view'] === 'list') {
      this.showList();
    } else {
      this.resetCreateForm();
    }
  }

  private openViewById(id: number): void {
    this.viewId = id;
    this.showForm = false;
    this.loadingView = true;
    this.viewDetail = null;
    this.api
      .get<SaleReturnDetail>(`/sale-returns/${id}`)
      .pipe(finalize(() => (this.loadingView = false)))
      .subscribe({
        next: res => (this.viewDetail = res.data ?? null),
        error: () => (this.errorMessage = 'Failed to load return detail.')
      });
  }

  openView(item: ReturnListItem): void {
    this.router.navigate(['/transactions/sale-returns'], { queryParams: { id: item.saleReturnId } });
  }

  closeView(): void {
    this.openList();
  }

  get lines(): FormArray {
    return this.form.get('lines') as FormArray;
  }

  readonly refundMethodOptions: SearchableSelectOption[] = [
    { value: 1, label: 'Cash' },
    { value: 3, label: 'Bank' }
  ];

  get saleSelectOptions(): SearchableSelectOption[] {
    const options = this.sales.map(s => this.toSaleSelectOption(s));
    // Keep the chosen invoice visible after a new typeahead result set replaces the list.
    if (this.selectedSale && !options.some(o => o.value === this.selectedSale!.saleId)) {
      options.unshift(this.toSaleSelectOption(this.selectedSale));
    }
    return options;
  }

  get selectedSaleLabel(): string | null {
    const saleId = Number(this.form.get('saleId')?.value);
    if (!saleId) return null;
    const sale = this.sales.find(s => s.saleId === saleId) ?? this.selectedSale;
    return sale ? this.formatSaleOptionLabel(sale) : null;
  }

  private toSaleSelectOption(s: SaleOption): SearchableSelectOption {
    return {
      value: s.saleId,
      label: this.formatSaleOptionLabel(s),
      detail: this.formatSaleOptionDetail(s)
    };
  }

  private formatSaleOptionLabel(s: SaleOption): string {
    const amount = Number(s.grandTotal || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
    const date = s.saleDate ? formatAppDate(s.saleDate) : '';
    return date
      ? `${s.saleNumber} — ${s.customerName} — ${amount} — ${date}`
      : `${s.saleNumber} — ${s.customerName} — ${amount}`;
  }

  private formatSaleOptionDetail(s: SaleOption): string | undefined {
    const items = (s.itemsSummary || '').trim();
    if (!items || items === '—') return undefined;
    return `Items: ${items}`;
  }

  get customerSelectOptions(): SearchableSelectOption[] {
    return mapNamedOptions(this.customers);
  }

  get productSelectOptions(): SearchableSelectOption[] {
    return mapNamedOptions(this.products);
  }

  get hasActiveFilters(): boolean {
    return !!(
      this.search.trim() ||
      this.invoiceNo.trim() ||
      this.customerId ||
      this.productId ||
      this.fromDate ||
      this.toDate
    );
  }

  get grandTotal(): number {
    return this.lines.controls.reduce((sum, c) => sum + this.lineTotal(c.value), 0) + Number(this.form.get('taxAmount')?.value || 0);
  }

  onSearch(): void {
    this.pagination.reset();
    this.load();
  }

  clearFilters(): void {
    this.search = '';
    this.invoiceNo = '';
    this.customerId = null;
    this.productId = null;
    this.fromDate = '';
    this.toDate = '';
    this.pagination.reset();
    this.load();
  }

  filterToday(): void {
    const today = todayIsoDate();
    this.fromDate = today;
    this.toDate = today;
    this.onSearch();
  }

  onPageChange(page: number): void {
    this.pagination.pageNumber = page;
    this.load();
  }

  onPageSizeChange(size: number): void {
    this.pagination.pageSize = size;
    this.pagination.reset();
    this.load();
  }

  load(): void {
    this.loading = true;
    this.api
      .get<PaginatedList<ReturnListItem>>('/sale-returns', this.pagination.queryParams(this.listFilters()))
      .pipe(finalize(() => (this.loading = false)))
      .subscribe({
        next: res => {
          this.items = res.data?.items ?? [];
          this.pagination.applyResponse(res.data);
        },
        error: () => (this.errorMessage = 'Cannot load sale returns.')
      });
  }

  private listFilters(): QueryParams {
    const filters: QueryParams = {};
    const search = this.search.trim();
    const invoiceNo = this.invoiceNo.trim();
    if (search) filters['search'] = search;
    if (invoiceNo) filters['invoiceNo'] = invoiceNo;
    if (this.customerId) filters['customerId'] = this.customerId;
    if (this.productId) filters['productId'] = this.productId;
    if (this.fromDate) filters['fromDate'] = this.fromDate;
    if (this.toDate) filters['toDate'] = this.toDate;
    return filters;
  }

  loadSales(search = ''): void {
    const q = search.trim();
    this.api
      .get<PaginatedList<SaleOption>>('/sales', {
        ...(q ? { search: q } : {}),
        pageSize: q ? ListPagination.pickerSearchPageSize : ListPagination.pickerBrowsePageSize
      })
      .subscribe({
        next: res => {
          this.sales = (res.data?.items ?? []).map(s => this.mapSaleOption(s));
        }
      });
  }

  onSaleSearch(query: string): void {
    this.saleSearch$.next(query.trim());
  }

  onCustomerSearch(query: string): void {
    this.customerSearch$.next(query.trim());
  }

  onProductSearch(query: string): void {
    this.productSearch$.next(query.trim());
  }

  private bindSaleSearch(): void {
    this.saleSearch$
      .pipe(
        debounceTime(250),
        distinctUntilChanged(),
        switchMap(q =>
          this.api.get<PaginatedList<SaleOption>>('/sales', {
            ...(q ? { search: q } : {}),
            pageSize: q ? ListPagination.pickerSearchPageSize : ListPagination.pickerBrowsePageSize
          })
        ),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: res => {
          this.sales = (res.data?.items ?? []).map(s => this.mapSaleOption(s));
        }
      });
  }

  private mapSaleOption(s: SaleOption & { saleDate?: string; itemsSummary?: string; customerName?: string | null }): SaleOption {
    return {
      saleId: s.saleId,
      saleNumber: s.saleNumber,
      saleDate: s.saleDate,
      customerName: s.customerName || 'Walk-in',
      grandTotal: s.grandTotal,
      itemsSummary: s.itemsSummary
    };
  }

  private loadCustomers(search = ''): void {
    this.lookups.searchCustomers(search).subscribe(items => {
      this.customers = this.lookups.mergeNamedOptions(this.customers, items, this.customerId);
    });
  }

  private bindCustomerSearch(): void {
    this.customerSearch$
      .pipe(
        debounceTime(250),
        distinctUntilChanged(),
        switchMap(q => this.lookups.searchCustomers(q)),
        takeUntil(this.destroy$)
      )
      .subscribe(items => {
        this.customers = this.lookups.mergeNamedOptions(this.customers, items, this.customerId);
      });
  }

  private loadProducts(search = ''): void {
    const params: QueryParams = {
      pageSize: search ? ListPagination.pickerSearchPageSize : ListPagination.pickerBrowsePageSize
    };
    if (search) params['search'] = search;

    this.api
      .get<PaginatedList<{ productId: number; productName: string }>>('/products', params)
      .subscribe({
        next: res => {
          const mapped = (res.data?.items ?? []).map(p => ({
            id: p.productId,
            name: p.productName
          }));
          this.products = this.lookups.mergeNamedOptions(this.products, mapped, this.productId);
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
          return this.api.get<PaginatedList<{ productId: number; productName: string }>>('/products', params);
        }),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: res => {
          const mapped = (res.data?.items ?? []).map(p => ({
            id: p.productId,
            name: p.productName
          }));
          this.products = this.lookups.mergeNamedOptions(this.products, mapped, this.productId);
        }
      });
  }

  openCreate(): void {
    this.router.navigate(['/transactions/sale-returns']);
  }

  startNew(): void {
    if (this.saving) return;
    if (this.viewId) {
      this.router.navigate(['/transactions/sale-returns']);
      return;
    }
    this.resetCreateForm();
  }

  openList(): void {
    this.router.navigate(['/transactions/sale-returns'], { queryParams: { view: 'list' } });
  }

  showList(): void {
    this.viewId = null;
    this.viewDetail = null;
    this.showForm = false;
    this.load();
    setTimeout(() => focusTxnSelector('.txn-list-search'), 0);
  }

  private resetCreateForm(): void {
    this.viewId = null;
    this.viewDetail = null;
    this.showForm = true;
    this.message = '';
    this.errorMessage = '';
    this.selectedSale = null;
    this.form.reset({
      saleId: null,
      returnDate: todayDateTimeLocal(),
      reason: '',
      refundMethodId: 1,
      taxAmount: 0
    });
    this.lines.clear();
    this.loadSales();
  }

  cancel(): void {
    this.openList();
  }

  onSaleChange(): void {
    const saleId = Number(this.form.get('saleId')?.value);
    if (!saleId) {
      this.selectedSale = null;
      this.lines.clear();
      return;
    }
    this.selectedSale = this.sales.find(s => s.saleId === saleId) ?? this.selectedSale;
    this.loadingDetail = true;
    this.api
      .get<{ lines: SaleLine[] }>(`/sales/${saleId}`)
      .pipe(finalize(() => (this.loadingDetail = false)))
      .subscribe({
        next: res => {
          this.lines.clear();
          (res.data?.lines ?? []).forEach(line => {
            const available = line.quantity - (line.returnedQuantity ?? 0);
            if (available > 0) {
              this.lines.push(
                this.fb.group({
                  saleLineId: [line.saleLineId],
                  productName: [line.productName],
                  available: [available],
                  unitPrice: [line.unitPrice],
                  returnQuantity: [0, [Validators.min(0), Validators.max(available)]]
                })
              );
            }
          });
          if (this.lines.length > 0) {
            setTimeout(() => this.focusReturnQty(0), 0);
          }
        },
        error: () => (this.errorMessage = 'Cannot load sale lines.')
      });
  }

  lineTotal(line: { returnQuantity?: number; unitPrice?: number }): number {
    return Math.round(Number(line.returnQuantity || 0) * Number(line.unitPrice || 0) * 100) / 100;
  }

  onQuickFieldEnter(event: Event, field: string): void {
    event.preventDefault();
    focusNextHeaderField(field, SALE_RETURN_HEADER_FOCUS_KEYS, () => this.focusReturnQty(0));
  }

  onLineEnter(index: number, event: Event): void {
    event.preventDefault();
    const next = index + 1;
    if (next < this.lines.length) {
      this.focusReturnQty(next);
      return;
    }
    focusTxnSelector('[data-txn-focus="save-return"]');
  }

  focusReturnQty(index: number): void {
    if (index < 0 || index >= this.lines.length) return;
    focusLineField(index, 'returnQuantity');
  }

  save(): void {
    if (this.saving) return;

    this.message = '';
    const invalidMessage = blockSaveIfInvalid(this.form);
    if (invalidMessage) {
      this.errorMessage = invalidMessage;
      return;
    }

    const v = this.form.getRawValue();
    const lines = (v.lines as Array<{ saleLineId: number; returnQuantity: number }>)
      .filter(l => Number(l.returnQuantity) > 0)
      .map(l => ({ saleLineId: l.saleLineId, returnQuantity: Number(l.returnQuantity) }));

    if (lines.length === 0) {
      this.errorMessage = 'Enter return quantity for at least one line.';
      return;
    }

    this.errorMessage = '';
    this.saving = true;
    this.api
      .post<number>('/sale-returns', {
        saleId: Number(v.saleId),
        returnDate: v.returnDate,
        reason: v.reason || null,
        refundMethodId: Number(v.refundMethodId),
        accountId: null,
        taxAmount: Number(v.taxAmount || 0),
        lines
      })
      .pipe(finalize(() => (this.saving = false)))
      .subscribe({
        next: () => {
          this.resetCreateForm();
          this.message = 'Sale return saved.';
        },
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Save failed.'))
      });
  }
}
