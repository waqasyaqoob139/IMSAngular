import { Component, OnDestroy, OnInit } from '@angular/core';
import { FormArray, FormBuilder, Validators } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Subject, debounceTime, distinctUntilChanged, finalize, switchMap, takeUntil } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { UiDialogService } from '../../../core/services/ui-dialog.service';
import { getApiErrorMessage, PaginatedList } from '../../../core/models/api.models';
import { blockSaveIfInvalid } from '../../../core/utils/form-validation';
import { ListPagination } from '../../../core/utils/list-pagination';
import { SearchableSelectOption } from '../../../shared/components/searchable-select/searchable-select.models';
import { focusLineField, focusNextHeaderField, focusTxnSelector, PURCHASE_RETURN_HEADER_FOCUS_KEYS } from '../../../core/utils/txn-keyboard';
import { formatAppDate, todayIsoDate } from '../../../core/utils/date-format';

interface ReturnListItem {
  purchaseReturnId: number;
  purchaseReturnNumber: string;
  returnDate: string;
  purchaseNumber: string;
  supplierName: string;
  grandTotal: number;
  createdByUsername?: string | null;
}

interface PurchaseOption {
  purchaseId: number;
  purchaseNumber: string;
  invoiceDate?: string;
  supplierName: string;
  grandTotal: number;
  itemsSummary?: string;
}

interface PurchaseLine {
  purchaseLineId: number;
  productName: string;
  quantity: number;
  returnedQuantity: number;
  unitCost: number;
}

interface PurchaseReturnDetailLine {
  purchaseReturnLineId: number;
  purchaseLineId: number;
  productId: number;
  productName: string;
  returnQuantity: number;
  unitCost: number;
  lineTotal: number;
}

interface PurchaseReturnDetail {
  purchaseReturnId: number;
  purchaseReturnNumber: string;
  purchaseId: number;
  purchaseNumber: string;
  supplierId: number;
  supplierName: string;
  returnDate: string;
  locationId: number;
  locationName: string;
  reason?: string | null;
  subTotal: number;
  taxAmount: number;
  grandTotal: number;
  lines: PurchaseReturnDetailLine[];
}

@Component({
  selector: 'app-purchase-returns',
  templateUrl: './purchase-returns.component.html',
  styleUrls: ['./purchase-returns.component.scss'],
  standalone: false
})
export class PurchaseReturnsComponent implements OnInit, OnDestroy {
  items: ReturnListItem[] = [];
  purchases: PurchaseOption[] = [];
  loading = false;
  saving = false;
  loadingDetail = false;
  showForm = false;
  viewId: number | null = null;
  viewDetail: PurchaseReturnDetail | null = null;
  loadingView = false;
  deleting = false;
  search = '';
  pagination = new ListPagination();
  message = '';
  errorMessage = '';
  form;
  private selectedPurchase: PurchaseOption | null = null;
  private readonly destroy$ = new Subject<void>();
  private readonly purchaseSearch$ = new Subject<string>();

  constructor(
    private api: ApiService,
    private fb: FormBuilder,
    private route: ActivatedRoute,
    private router: Router,
    private dialogs: UiDialogService
  ) {
    this.form = this.fb.group({
      purchaseId: [null as number | null, Validators.required],
      returnDate: [todayIsoDate(), Validators.required],
      reason: [''],
      taxAmount: [0, [Validators.min(0)]],
      lines: this.fb.array([])
    });
  }

  ngOnInit(): void {
    this.bindPurchaseSearch();
    this.loadPurchases();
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
      .get<PurchaseReturnDetail>(`/purchase-returns/${id}`)
      .pipe(finalize(() => (this.loadingView = false)))
      .subscribe({
        next: res => {
          this.viewDetail = res.data || null;
        },
        error: () => (this.errorMessage = 'Failed to load return detail.')
      });
  }

  openView(item: ReturnListItem): void {
    this.router.navigate(['/transactions/purchase-returns'], { queryParams: { id: item.purchaseReturnId } });
  }

  closeView(): void {
    this.openList();
  }

  async deleteReturn(item: ReturnListItem): Promise<void> {
    if (this.loading || this.deleting) return;
    await this.deleteReturnById(item.purchaseReturnId, item.purchaseReturnNumber, () => {
      this.items = this.items.filter(r => r.purchaseReturnId !== item.purchaseReturnId);
      this.message = `Return ${item.purchaseReturnNumber} deleted. Stock and ledger restored.`;
    });
  }

  async deleteReturnFromView(): Promise<void> {
    if (!this.viewId || !this.viewDetail || this.deleting) return;
    const number = this.viewDetail.purchaseReturnNumber;
    const id = this.viewId;
    await this.deleteReturnById(id, number, () => {
      this.items = this.items.filter(r => r.purchaseReturnId !== id);
      this.closeView();
      this.message = `Return ${number} deleted. Stock and ledger restored.`;
    });
  }

  private async deleteReturnById(
    purchaseReturnId: number,
    purchaseReturnNumber: string,
    onSuccess: () => void
  ): Promise<void> {
    if (!(await this.dialogs.confirm(
      `Delete return ${purchaseReturnNumber}? Stock will be restored and supplier ledger will be reversed.`,
      { title: 'Delete Return', severity: 'danger', confirmLabel: 'Delete' }
    ))) return;

    this.deleting = true;
    this.errorMessage = '';
    this.api
      .delete<number>(`/purchase-returns/${purchaseReturnId}`)
      .pipe(finalize(() => (this.deleting = false)))
      .subscribe({
        next: () => onSuccess(),
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Could not delete this return.'))
      });
  }

  get lines(): FormArray {
    return this.form.get('lines') as FormArray;
  }

  get purchaseSelectOptions(): SearchableSelectOption[] {
    const options = this.purchases.map(p => this.toPurchaseSelectOption(p));
    if (this.selectedPurchase && !options.some(o => o.value === this.selectedPurchase!.purchaseId)) {
      options.unshift(this.toPurchaseSelectOption(this.selectedPurchase));
    }
    return options;
  }

  get selectedPurchaseLabel(): string | null {
    const purchaseId = Number(this.form.get('purchaseId')?.value);
    if (!purchaseId) return null;
    const purchase = this.purchases.find(p => p.purchaseId === purchaseId) ?? this.selectedPurchase;
    return purchase ? this.formatPurchaseOptionLabel(purchase) : null;
  }

  private toPurchaseSelectOption(p: PurchaseOption): SearchableSelectOption {
    return {
      value: p.purchaseId,
      label: this.formatPurchaseOptionLabel(p),
      detail: this.formatPurchaseOptionDetail(p)
    };
  }

  private formatPurchaseOptionLabel(p: PurchaseOption): string {
    const amount = Number(p.grandTotal || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
    const date = p.invoiceDate ? formatAppDate(p.invoiceDate) : '';
    return date
      ? `${p.purchaseNumber} — ${p.supplierName} — ${amount} — ${date}`
      : `${p.purchaseNumber} — ${p.supplierName} — ${amount}`;
  }

  private formatPurchaseOptionDetail(p: PurchaseOption): string | undefined {
    const items = (p.itemsSummary || '').trim();
    if (!items || items === '—') return undefined;
    return `Items: ${items}`;
  }

  get grandTotal(): number {
    return this.lines.controls.reduce((sum, c) => sum + this.lineTotal(c.value), 0) + Number(this.form.get('taxAmount')?.value || 0);
  }

  onSearch(): void {
    this.pagination.reset();
    this.load();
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
      .get<PaginatedList<ReturnListItem>>('/purchase-returns', this.pagination.queryParams({ search: this.search }))
      .pipe(finalize(() => (this.loading = false)))
      .subscribe({
        next: res => {
          this.items = res.data?.items ?? [];
          this.pagination.applyResponse(res.data);
        },
        error: () => (this.errorMessage = 'Cannot load purchase returns.')
      });
  }

  loadPurchases(search = ''): void {
    const q = search.trim();
    this.api
      .get<PaginatedList<PurchaseOption>>('/purchases', {
        ...(q ? { search: q } : {}),
        pageSize: q ? ListPagination.pickerSearchPageSize : ListPagination.pickerBrowsePageSize
      })
      .subscribe({
        next: res => {
          this.purchases = (res.data?.items ?? []).map(p => this.mapPurchaseOption(p));
        }
      });
  }

  onPurchaseSearch(query: string): void {
    this.purchaseSearch$.next(query.trim());
  }

  private bindPurchaseSearch(): void {
    this.purchaseSearch$
      .pipe(
        debounceTime(250),
        distinctUntilChanged(),
        switchMap(q =>
          this.api.get<PaginatedList<PurchaseOption>>('/purchases', {
            ...(q ? { search: q } : {}),
            pageSize: q ? ListPagination.pickerSearchPageSize : ListPagination.pickerBrowsePageSize
          })
        ),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: res => {
          this.purchases = (res.data?.items ?? []).map(p => this.mapPurchaseOption(p));
        }
      });
  }

  private mapPurchaseOption(
    p: PurchaseOption & { invoiceDate?: string; itemsSummary?: string }
  ): PurchaseOption {
    return {
      purchaseId: p.purchaseId,
      purchaseNumber: p.purchaseNumber,
      invoiceDate: p.invoiceDate,
      supplierName: p.supplierName,
      grandTotal: p.grandTotal,
      itemsSummary: p.itemsSummary
    };
  }

  openCreate(): void {
    this.router.navigate(['/transactions/purchase-returns']);
  }

  startNew(): void {
    if (this.saving) return;
    if (this.viewId) {
      this.router.navigate(['/transactions/purchase-returns']);
      return;
    }
    this.resetCreateForm();
  }

  openList(): void {
    this.router.navigate(['/transactions/purchase-returns'], { queryParams: { view: 'list' } });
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
    this.selectedPurchase = null;
    this.form.reset({ purchaseId: null, returnDate: todayIsoDate(), reason: '', taxAmount: 0 });
    this.lines.clear();
    this.loadPurchases();
  }

  cancel(): void {
    this.openList();
  }

  onPurchaseChange(): void {
    const purchaseId = Number(this.form.get('purchaseId')?.value);
    if (!purchaseId) {
      this.selectedPurchase = null;
      this.lines.clear();
      return;
    }
    this.selectedPurchase = this.purchases.find(p => p.purchaseId === purchaseId) ?? this.selectedPurchase;
    this.loadingDetail = true;
    this.api
      .get<{ lines: PurchaseLine[] }>(`/purchases/${purchaseId}`)
      .pipe(finalize(() => (this.loadingDetail = false)))
      .subscribe({
        next: res => {
          this.lines.clear();
          (res.data?.lines ?? []).forEach(line => {
            const available = line.quantity - (line.returnedQuantity ?? 0);
            if (available > 0) {
              this.lines.push(
                this.fb.group({
                  purchaseLineId: [line.purchaseLineId],
                  productName: [line.productName],
                  available: [available],
                  unitCost: [line.unitCost],
                  returnQuantity: [0, [Validators.min(0), Validators.max(available)]]
                })
              );
            }
          });
          if (this.lines.length > 0) {
            setTimeout(() => this.focusReturnQty(0), 0);
          }
        },
        error: () => (this.errorMessage = 'Cannot load purchase lines.')
      });
  }

  lineTotal(line: { returnQuantity?: number; unitCost?: number }): number {
    return Math.round(Number(line.returnQuantity || 0) * Number(line.unitCost || 0) * 100) / 100;
  }

  onQuickFieldEnter(event: Event, field: string): void {
    event.preventDefault();
    focusNextHeaderField(field, PURCHASE_RETURN_HEADER_FOCUS_KEYS, () => this.focusReturnQty(0));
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
    const lines = (v.lines as Array<{ purchaseLineId: number; returnQuantity: number }>)
      .filter(l => Number(l.returnQuantity) > 0)
      .map(l => ({ purchaseLineId: l.purchaseLineId, returnQuantity: Number(l.returnQuantity) }));

    if (lines.length === 0) {
      this.errorMessage = 'Enter return quantity for at least one line.';
      return;
    }

    this.errorMessage = '';
    this.saving = true;
    this.api
      .post<number>('/purchase-returns', {
        purchaseId: Number(v.purchaseId),
        returnDate: v.returnDate,
        reason: v.reason || null,
        taxAmount: Number(v.taxAmount || 0),
        lines
      })
      .pipe(finalize(() => (this.saving = false)))
      .subscribe({
        next: () => {
          this.resetCreateForm();
          this.message = 'Purchase return saved.';
        },
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Save failed.'))
      });
  }
}
