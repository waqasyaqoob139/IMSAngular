import { Component, OnDestroy, OnInit } from '@angular/core';
import { FormArray, FormBuilder, Validators } from '@angular/forms';
import { Subject, debounceTime, distinctUntilChanged, finalize, Subscription, switchMap, takeUntil } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { LookupsService } from '../../../core/services/lookups.service';
import { getApiErrorMessage, PaginatedList } from '../../../core/models/api.models';
import { blockSaveIfInvalid } from '../../../core/utils/form-validation';
import { ListPagination } from '../../../core/utils/list-pagination';
import { mapNamedOptions, SearchableSelectOption } from '../../../shared/components/searchable-select/searchable-select.models';
import { todayIsoDate } from '../../../core/utils/date-format';
import {
  focusLineField,
  focusNextHeaderField,
  focusTxnSelector,
  STOCK_ADJUSTMENT_HEADER_FOCUS_KEYS
} from '../../../core/utils/txn-keyboard';

interface AdjustmentListItem {
  stockAdjustmentId: number;
  adjustmentNumber: string;
  adjustmentDate: string;
  createdOn: string;
  locationName: string;
  adjustmentTypeId: number;
  adjustmentTypeName: string;
  lineCount: number;
  createdByUsername?: string | null;
}

interface AdjustmentDetailLine {
  stockAdjustmentLineId?: number;
  productId: number;
  productName: string;
  sku: string;
  quantityChange: number;
  unitCost: number;
  retailPrice?: number;
  balanceAfter?: number | null;
}

interface AdjustmentDetail {
  stockAdjustmentId: number;
  adjustmentNumber: string;
  adjustmentDate: string;
  locationId: number;
  locationName: string;
  adjustmentTypeId: number;
  adjustmentTypeName: string;
  createdOn: string;
  createdByUsername?: string | null;
  modifiedOn?: string | null;
  modifiedByUsername?: string | null;
  lines: AdjustmentDetailLine[];
}

interface AdjustmentType {
  id: number;
  name: string;
}

interface ProductOption {
  productId: number;
  productName: string;
  sku?: string;
  serialNo?: string;
  purchaseCost: number;
  sellingPrice?: number;
  currentStock: number;
}

interface NamedOption {
  id: number;
  name: string;
}

interface LocationStockRow {
  productId: number;
  quantity: number;
}

@Component({
  selector: 'app-stock-adjustments',
  templateUrl: './stock-adjustments.component.html',
  styleUrl: './stock-adjustments.component.scss',
  standalone: false
})
export class StockAdjustmentsComponent implements OnInit, OnDestroy {
  items: AdjustmentListItem[] = [];
  pagination = new ListPagination();
  adjustmentTypes: AdjustmentType[] = [];
  products: ProductOption[] = [];
  locations: NamedOption[] = [];
  stockByProductAtLocation: Record<number, number> = {};
  loading = false;
  saving = false;
  loadingProducts = false;
  loadingLocationStock = false;
  loadingDetail = false;
  showForm = false;
  editingAdjustmentId: number | null = null;
  viewDetail: AdjustmentDetail | null = null;
  message = '';
  errorMessage = '';
  form;
  defaultLocationId: number | null = null;
  private locationSub?: Subscription;
  private readonly destroy$ = new Subject<void>();
  private readonly productSearch$ = new Subject<string>();
  /** Product name captured at selection, so the closed field does not fall back to SKU or short name. */
  private chosenNames: Record<number, string> = {};

  get locationSelectOptions(): SearchableSelectOption[] {
    return mapNamedOptions(this.locations);
  }

  get productSelectOptions(): SearchableSelectOption[] {
    return this.products.map(p => ({
      value: p.productId,
      label: this.productLabel(p)
    }));
  }

  get adjustmentTypeOptions(): SearchableSelectOption[] {
    return mapNamedOptions(this.adjustmentTypes);
  }

  get isEditMode(): boolean {
    return this.editingAdjustmentId != null;
  }

  constructor(
    private api: ApiService,
    private fb: FormBuilder,
    private lookupsService: LookupsService
  ) {
    this.form = this.fb.group({
      adjustmentDate: [todayIsoDate(), Validators.required],
      locationId: [null as number | null],
      adjustmentTypeId: [4, Validators.required],
      lines: this.fb.array([this.createLine()])
    });
  }

  ngOnInit(): void {
    this.load();
    this.loadLookups();
    this.bindProductSearch();
    this.api.get<AdjustmentType[]>('/inventory/adjustment-types').subscribe({
      next: res => (this.adjustmentTypes = (res.data ?? []).map(t => ({ id: t.id, name: t.name })))
    });

    this.locationSub = this.form.get('locationId')?.valueChanges.subscribe(() => this.loadLocationStock());
    this.loadDefaultLocationSetting();
  }

  ngOnDestroy(): void {
    this.locationSub?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
  }

  get lines(): FormArray {
    return this.form.get('lines') as FormArray;
  }

  createLine() {
    return this.fb.group({
      productId: [null as number | null, Validators.required],
      physicalCount: [null as number | null, [Validators.required, Validators.min(0)]],
      quantityChange: [null as number | null],
      unitCost: [0, [Validators.min(0)]],
      unitRetail: [0, [Validators.min(0)]]
    });
  }

  addLine(): void {
    this.lines.push(this.createLine());
  }

  removeLine(i: number): void {
    if (this.lines.length > 1) this.lines.removeAt(i);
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
      .get<PaginatedList<AdjustmentListItem>>('/inventory/adjustments', this.pagination.queryParams())
      .pipe(finalize(() => (this.loading = false)))
      .subscribe({
        next: res => {
          this.items = res.data?.items ?? [];
          this.pagination.applyResponse(res.data);
        }
      });
  }

  openEditFromList(item: AdjustmentListItem): void {
    this.loading = true;
    this.errorMessage = '';
    this.api
      .get<AdjustmentDetail>(`/inventory/adjustments/${item.stockAdjustmentId}`)
      .pipe(finalize(() => (this.loading = false)))
      .subscribe({
        next: res => {
          if (res.data) this.openEdit(res.data);
          else this.errorMessage = 'Could not load adjustment.';
        },
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Could not load adjustment.'))
      });
  }

  openView(item: AdjustmentListItem): void {
    this.showForm = false;
    this.viewDetail = null;
    this.loadingDetail = true;
    this.errorMessage = '';
    this.api
      .get<AdjustmentDetail>(`/inventory/adjustments/${item.stockAdjustmentId}`)
      .pipe(finalize(() => (this.loadingDetail = false)))
      .subscribe({
        next: res => (this.viewDetail = res.data ?? null),
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Could not load adjustment details.'))
      });
  }

  closeView(): void {
    this.viewDetail = null;
  }

  openEdit(detail: AdjustmentDetail): void {
    this.editingAdjustmentId = detail.stockAdjustmentId;
    this.viewDetail = null;
    this.showForm = true;
    this.message = '';
    this.errorMessage = '';
    this.chosenNames = {};
    this.form.patchValue({
      adjustmentDate: detail.adjustmentDate,
      locationId: detail.locationId,
      adjustmentTypeId: detail.adjustmentTypeId
    });
    this.lines.clear();
    for (const line of detail.lines) {
      this.rememberProductName(line.productId, line.productName);
      this.lines.push(
        this.fb.group({
          productId: [line.productId, Validators.required],
          physicalCount: [null],
          quantityChange: [line.quantityChange, Validators.required],
          unitCost: [line.unitCost, [Validators.min(0)]],
          unitRetail: [line.retailPrice ?? 0, [Validators.min(0)]]
        })
      );
    }
    if (this.lines.length === 0) this.lines.push(this.createLineForEdit());
    this.loadProducts();
    this.loadLocationStock();
    setTimeout(() => focusTxnSelector('[data-txn-focus="adjDate"]'), 0);
  }

  private createLineForEdit() {
    return this.fb.group({
      productId: [null as number | null, Validators.required],
      physicalCount: [null],
      quantityChange: [null as number | null, Validators.required],
      unitCost: [0, [Validators.min(0)]],
      unitRetail: [0, [Validators.min(0)]]
    });
  }

  balanceBefore(line: AdjustmentDetailLine): number | null {
    if (line.balanceAfter == null) return null;
    return Number(line.balanceAfter) - Number(line.quantityChange);
  }

  loadLookups(): void {
    this.lookupsService.getLookups().subscribe({
      next: data => {
        this.locations = (data.locations ?? []).map(l => ({
          id: Number((l as { id?: number }).id),
          name: String((l as { name?: string }).name)
        }));
        if (this.showForm) this.loadLocationStock();
      }
    });
  }

  /** Always reload so newly added products appear. Type to search beyond the first page. */
  loadProducts(search = ''): void {
    this.loadingProducts = true;
    const q = search.trim();
    const params: Record<string, string | number | boolean | undefined> = {
      pageSize: q ? ListPagination.pickerSearchPageSize : ListPagination.pickerBrowsePageSize,
      sortBy: 'ProductName'
    };
    if (q) {
      params['search'] = q;
      params['searchMode'] = 'Both';
    }

    this.api
      .get<PaginatedList<ProductOption>>('/products', params)
      .pipe(finalize(() => (this.loadingProducts = false)))
      .subscribe({
        next: res => {
          this.products = this.withSelectedProducts((res.data?.items ?? []).map(p => this.mapProductOption(p)));
        },
        error: () => {
          this.products = this.withSelectedProducts([]);
          this.errorMessage = 'Could not load products. Check Products permission or restart API.';
        }
      });
  }

  onProductSearch(query: string): void {
    this.productSearch$.next(query.trim());
  }

  onProductPickerOpen(open: boolean): void {
    if (open && !this.products.length && !this.loadingProducts) {
      this.loadProducts();
    }
  }

  private bindProductSearch(): void {
    this.productSearch$
      .pipe(
        debounceTime(250),
        distinctUntilChanged(),
        switchMap(q => {
          this.loadingProducts = true;
          const params: Record<string, string | number | boolean | undefined> = {
            pageSize: q ? ListPagination.pickerSearchPageSize : ListPagination.pickerBrowsePageSize,
            sortBy: 'ProductName'
          };
          if (q) {
            params['search'] = q;
            params['searchMode'] = 'Both';
          }
          return this.api
            .get<PaginatedList<ProductOption>>('/products', params)
            .pipe(finalize(() => (this.loadingProducts = false)));
        }),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: res => {
          this.products = this.withSelectedProducts((res.data?.items ?? []).map(p => this.mapProductOption(p)));
        },
        error: () => (this.products = this.withSelectedProducts([]))
      });
  }

  private mapProductOption(raw: ProductOption): ProductOption {
    const row = raw as ProductOption & Record<string, unknown>;
    return {
      productId: Number(row.productId ?? row['ProductId'] ?? 0),
      productName: String(row.productName ?? row['ProductName'] ?? '').trim(),
      sku: String(row.sku ?? row['Sku'] ?? '').trim(),
      serialNo: String(row.serialNo ?? row['SerialNo'] ?? '').trim() || undefined,
      purchaseCost: Number(row.purchaseCost ?? row['PurchaseCost'] ?? 0),
      sellingPrice: Number(row.sellingPrice ?? row['SellingPrice'] ?? 0),
      currentStock: Number(row.currentStock ?? row['CurrentStock'] ?? 0)
    };
  }

  /** Keep already chosen products so the closed field still shows the name after a new search. */
  private withSelectedProducts(next: ProductOption[]): ProductOption[] {
    const selectedIds = new Set(
      this.lines.controls.map(c => Number(c.get('productId')?.value)).filter(id => id > 0)
    );
    const kept = this.products.filter(
      p => selectedIds.has(p.productId) && !next.some(n => n.productId === p.productId)
    );
    return [...kept, ...next];
  }

  private productLabel(p: ProductOption): string {
    return this.rememberProductName(p.productId, p.productName);
  }

  lineSelectedName(index: number): string {
    const productId = Number(this.lines.at(index).get('productId')?.value);
    if (!productId) return '';
    const saved = this.chosenNames[productId];
    if (saved) return saved;
    const product = this.products.find(p => p.productId === productId);
    return product ? this.rememberProductName(product.productId, product.productName) : '';
  }

  private rememberProductName(productId: number, productName: string | null | undefined): string {
    const name = (productName || '').trim();
    if (productId > 0 && name) this.chosenNames[productId] = name;
    return this.chosenNames[productId] || name || 'Unnamed product';
  }

  effectiveLocationId(): number {
    const chosen = Number(this.form.get('locationId')?.value);
    if (chosen > 0) return chosen;
    if (this.defaultLocationId && this.defaultLocationId > 0) return this.defaultLocationId;
    if (this.locations.length === 1) return this.locations[0].id;
    return 0;
  }

  private loadDefaultLocationSetting(): void {
    this.api.get<Array<{ settingKey: string; settingValue: string }>>('/settings/app-settings').subscribe({
      next: res => {
        const loc = (res.data ?? []).find(s => s.settingKey === 'DefaultLocationId');
        if (loc?.settingValue) {
          this.defaultLocationId = Number(loc.settingValue) || null;
          if (this.showForm) this.loadLocationStock();
        }
      }
    });
  }

  loadLocationStock(): void {
    const locationId = this.effectiveLocationId();
    if (!locationId) {
      this.stockByProductAtLocation = {};
      return;
    }

    this.loadingLocationStock = true;
    this.api
      .get<LocationStockRow[]>('/inventory/location-stock', { locationId })
      .pipe(finalize(() => (this.loadingLocationStock = false)))
      .subscribe({
        next: res => {
          const map: Record<number, number> = {};
          for (const row of res.data ?? []) {
            map[row.productId] = Number(row.quantity ?? 0);
          }
          this.stockByProductAtLocation = map;
        },
        error: () => {
          this.stockByProductAtLocation = {};
          this.errorMessage = 'Could not load stock for the selected location.';
        }
      });
  }

  lineSystemStock(index: number): number {
    const productId = Number(this.lines.at(index).get('productId')?.value);
    if (!productId) return 0;
    return this.stockByProductAtLocation[productId] ?? 0;
  }

  /** Same product on more than one line = extra lots (qty of this lot, not shop total). */
  isLotLine(index: number): boolean {
    const productId = Number(this.lines.at(index).get('productId')?.value);
    if (!productId) return false;
    return this.productLineCount(productId) > 1;
  }

  private productLineCount(productId: number): number {
    return this.lines.controls.filter(c => Number(c.get('productId')?.value) === productId).length;
  }

  onProductChange(i: number): void {
    const line = this.lines.at(i);
    const productId = Number(line.get('productId')?.value);
    const product = this.products.find(p => p.productId === productId);
    if (!product) return;
    this.rememberProductName(product.productId, product.productName);

    const extraLot = this.productLineCount(productId) > 1;
    const systemStock = this.effectiveLocationId() ? this.lineSystemStock(i) : Number(product.currentStock ?? 0);
    const retail = Number(product.sellingPrice ?? 0);
    line.patchValue({
      unitCost: product.purchaseCost,
      unitRetail: retail > 0 ? retail : 0,
      physicalCount: extraLot ? null : systemStock
    });
    setTimeout(() => focusLineField(i, 'quantity'), 0);
  }

  onHeaderEnter(event: Event, field: string): void {
    event.preventDefault();
    focusNextHeaderField(field, STOCK_ADJUSTMENT_HEADER_FOCUS_KEYS, () => this.focusLineProduct(0));
  }

  onProductEnter(event: Event, index: number): void {
    event.preventDefault();
    if (this.lines.at(index).get('productId')?.value) {
      focusLineField(index, 'quantity');
    }
  }

  onLineEnter(index: number, field: 'quantity' | 'unitCost' | 'unitRetail'): void {
    const order: Array<'quantity' | 'unitCost' | 'unitRetail'> = ['quantity', 'unitCost', 'unitRetail'];
    const at = order.indexOf(field);
    if (at >= 0 && at < order.length - 1) {
      focusLineField(index, order[at + 1]);
      return;
    }

    const next = index + 1;
    if (next < this.lines.length) {
      this.focusLineProduct(next);
      return;
    }

    this.addLine();
    setTimeout(() => this.focusLineProduct(this.lines.length - 1), 0);
  }

  onLineTab(index: number, field: 'quantity' | 'unitCost' | 'unitRetail', event: Event): void {
    const e = event as KeyboardEvent;
    if (e.shiftKey) return;
    e.preventDefault();
    this.onLineEnter(index, field);
  }

  focusLineProduct(index: number): void {
    focusTxnSelector(`[data-txn-focus="adj-${index}-product"]`);
  }

  openCreate(): void {
    this.products = [];
    this.viewDetail = null;
    this.editingAdjustmentId = null;
    this.showForm = true;
    this.message = '';
    this.errorMessage = '';
    this.stockByProductAtLocation = {};
    this.form.reset({ adjustmentDate: todayIsoDate(), locationId: null, adjustmentTypeId: 4 });
    this.lines.clear();
    this.lines.push(this.createLine());
    this.loadLocationStock();
    setTimeout(() => focusTxnSelector('[data-txn-focus="adjDate"]'), 0);
  }

  cancel(): void {
    this.showForm = false;
    this.editingAdjustmentId = null;
  }

  private lotProductIdsFromRaw(
    rawLines: Array<{ productId: number; physicalCount: number }>
  ): Set<number> {
    return new Set(
      rawLines
        .map(l => Number(l.productId))
        .filter((id, _, all) => all.filter(x => x === id).length > 1)
    );
  }

  private quantityChangeForLine(
    productId: number,
    physicalCount: number,
    lotProductIds: Set<number>
  ): number {
    const systemStock = this.stockByProductAtLocation[productId] ?? 0;
    const change = lotProductIds.has(productId)
      ? physicalCount
      : physicalCount - systemStock;
    return Math.round(change * 10000) / 10000;
  }

  private focusFirstInvalidAdjustmentField(): void {
    for (let i = 0; i < this.lines.length; i++) {
      const line = this.lines.at(i);
      const productCtrl = line.get('productId');
      const qtyCtrl = line.get('physicalCount');
      if (productCtrl?.invalid) {
        this.focusLineProduct(i);
        return;
      }
      if (qtyCtrl?.invalid) {
        qtyCtrl.markAsTouched();
        focusLineField(i, 'quantity');
        return;
      }
    }

    for (const [key, control] of Object.entries(this.form.controls)) {
      if (key === 'lines' || !control.invalid) continue;
      const focusKey =
        key === 'adjustmentDate'
          ? 'adjDate'
          : key === 'locationId'
            ? 'adjLocation'
            : key === 'adjustmentTypeId'
              ? 'adjType'
              : null;
      if (focusKey) {
        focusTxnSelector(`[data-txn-focus="${focusKey}"]`);
        return;
      }
    }
  }

  private focusNoStockChangeLine(lotProductIds: Set<number>): void {
    for (let i = 0; i < this.lines.length; i++) {
      const line = this.lines.at(i);
      const productId = Number(line.get('productId')?.value);
      const rawQty = line.get('physicalCount')?.value;
      if (!productId) {
        this.focusLineProduct(i);
        return;
      }
      if (rawQty == null || rawQty === '' || Number.isNaN(Number(rawQty))) {
        line.get('physicalCount')?.markAsTouched();
        focusLineField(i, 'quantity');
        return;
      }
      const physicalCount = Number(rawQty);
      const systemStock = this.stockByProductAtLocation[productId] ?? 0;
      const change = this.quantityChangeForLine(productId, physicalCount, lotProductIds);
      if (change === 0) {
        line.get('physicalCount')?.markAsTouched();
        focusLineField(i, 'quantity');
        return;
      }
    }
    focusLineField(0, 'quantity');
  }

  save(): void {
    if (this.saving) return;

    if (this.isEditMode) {
      this.saveEdit();
      return;
    }

    const invalidMessage = blockSaveIfInvalid(this.form, {
      linesArrayName: 'lines',
      quantityFieldName: 'physicalCount',
      productFieldName: 'productId'
    });
    if (invalidMessage) {
      this.errorMessage = invalidMessage;
      this.focusFirstInvalidAdjustmentField();
      return;
    }

    const locationId = this.effectiveLocationId();
    if (!locationId) {
      this.errorMessage = 'No stock location available. Set a default location in Settings or choose one.';
      focusTxnSelector('[data-txn-focus="adjLocation"]');
      return;
    }

    const v = this.form.getRawValue();
    const rawLines = (v.lines as Array<{ productId: number; physicalCount: number; unitCost: number }>)
      .filter(l => l.productId && l.physicalCount != null && !Number.isNaN(Number(l.physicalCount)));
    const lotProductIds = this.lotProductIdsFromRaw(rawLines);

    const lines = rawLines
      .map(l => {
        const productId = Number(l.productId);
        const physicalCount = Number(l.physicalCount);
        const quantityChange = this.quantityChangeForLine(productId, physicalCount, lotProductIds);
        return {
          productId,
          quantityChange,
          unitCost: Number(l.unitCost || 0),
          retailPrice: Number((l as { unitRetail?: number }).unitRetail || 0),
          notes: null
        };
      })
      .filter(l => l.quantityChange !== 0);

    if (lines.length === 0) {
      this.errorMessage =
        'Enter a counted quantity different from system stock for at least one product (or qty for each lot when the same product is on two lines).';
      this.focusNoStockChangeLine(lotProductIds);
      return;
    }

    this.saving = true;
    this.api
      .post<number>('/inventory/adjustments', {
        adjustmentDate: v.adjustmentDate,
        locationId,
        adjustmentTypeId: Number(v.adjustmentTypeId),
        notes: null,
        lines
      })
      .pipe(finalize(() => (this.saving = false)))
      .subscribe({
        next: () => {
          this.load();
          this.openCreate();
          this.message = 'Adjustment saved.';
        },
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Save failed.'))
      });
  }

  private saveEdit(): void {
    const invalidMessage = blockSaveIfInvalid(this.form, {
      linesArrayName: 'lines',
      quantityFieldName: 'quantityChange',
      productFieldName: 'productId'
    });
    if (invalidMessage) {
      this.errorMessage = invalidMessage;
      this.focusFirstInvalidAdjustmentField();
      return;
    }

    const locationId = this.effectiveLocationId();
    if (!locationId) {
      this.errorMessage = 'No stock location available. Set a default location in Settings or choose one.';
      focusTxnSelector('[data-txn-focus="adjLocation"]');
      return;
    }

    const v = this.form.getRawValue();
    const lines = (
      v.lines as Array<{
        productId: number;
        quantityChange: number;
        unitCost: number;
        unitRetail?: number;
      }>
    )
      .filter(l => l.productId && l.quantityChange != null && !Number.isNaN(Number(l.quantityChange)))
      .map(l => ({
        productId: Number(l.productId),
        quantityChange: Number(l.quantityChange),
        unitCost: Number(l.unitCost || 0),
        retailPrice: Number(l.unitRetail || 0),
        notes: null as string | null
      }))
      .filter(l => l.quantityChange !== 0);

    if (lines.length === 0) {
      this.errorMessage = 'Enter a quantity change for at least one product.';
      return;
    }

    const id = this.editingAdjustmentId;
    if (!id) return;

    this.saving = true;
    this.api
      .put<number>(`/inventory/adjustments/${id}`, {
        adjustmentDate: v.adjustmentDate,
        locationId,
        adjustmentTypeId: Number(v.adjustmentTypeId),
        notes: null,
        lines
      })
      .pipe(finalize(() => (this.saving = false)))
      .subscribe({
        next: () => {
          this.load();
          this.editingAdjustmentId = null;
          this.showForm = false;
          this.message = 'Adjustment updated. Stock and sale prices are corrected.';
        },
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Update failed.'))
      });
  }
}
