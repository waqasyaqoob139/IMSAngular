import { Component, ChangeDetectorRef, ElementRef, HostListener, OnDestroy, OnInit, ViewChild, inject } from '@angular/core';
import { DomSanitizer, SafeHtml, SafeResourceUrl } from '@angular/platform-browser';
import { FormArray, FormBuilder, Validators } from '@angular/forms';
import { ActivatedRoute, NavigationEnd, Router } from '@angular/router';
import { finalize, switchMap, of, map, Subject, debounceTime, distinctUntilChanged, takeUntil, forkJoin, catchError, filter } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { ExportPrintService } from '../../../core/services/export-print.service';
import { SaleReceiptService } from '../../../core/services/sale-receipt.service';
import { PdfDocumentService, PdfCompanyInfo } from '../../../core/services/pdf-document.service';
import { PdfShareService } from '../../../core/services/pdf-share.service';
import { LookupsService } from '../../../core/services/lookups.service';
import { ClientProfileService } from '../../../core/services/client-profile.service';
import { UiDialogService } from '../../../core/services/ui-dialog.service';
import {
  SaleHoldFormValue,
  TxnHoldDraft,
  TxnHoldService
} from '../../../core/services/txn-hold.service';
import { getApiErrorMessage, PaginatedList } from '../../../core/models/api.models';
import {
  adjacentPaymentMode,
  buildProductShortKeyMap,
  focusLastLineField,
  focusLineField,
  focusLineQuantity,
  focusNextHeaderField,
  focusTxnElement,
  focusTxnSelector,
  isTextEntryTarget,
  isNumpadKeyEvent,
  normalizeProductShortKey,
  SALE_HEADER_FOCUS_KEYS,
  TxnPaymentMode
} from '../../../core/utils/txn-keyboard';
import { formatAppDate, formatAppDateTime, todayIsoDate } from '../../../core/utils/date-format';
import { ListPagination } from '../../../core/utils/list-pagination';
import { resolveTxnPaymentStatus, txnPaymentStatusLabel } from '../../../core/utils/txn-payment-status';
import {
  parseProductSearchMode,
  productSearchPlaceholder,
  ProductSearchMode,
  resolveProductBySearchMode
} from '../../../core/utils/product-search';
import { mapNamedOptions, SearchableSelectOption } from '../../../shared/components/searchable-select/searchable-select.models';
import { TxnBrowseProduct } from '../shared/txn-product-browse.component';
import { TxnSaveConfirmMode } from '../shared/txn-save-confirm.component';
import { TxnDaySummaryStat } from '../shared/txn-day-summary.component';

interface SaleListItem {
  saleId: number;
  saleNumber: string;
  saleDate: string;
  customerName: string | null;
  grandTotal: number;
  paidAmount: number;
  balanceAmount: number;
  paymentStatus: number;
  totalProfitAmount: number;
  createdByUsername?: string | null;
}

interface ProductOption {
  productId: number;
  productName: string;
  sku: string;
  sellingPrice: number;
  currentStock: number;
  shortKey?: string | null;
  serialNo?: string | null;
}

interface NamedOption {
  id: number;
  name: string;
}

interface PaymentMethodOption {
  id: number;
  name: string;
  isCash: boolean;
  isCredit: boolean;
}

type PaymentMode = TxnPaymentMode;

@Component({
  selector: 'app-sales',
  templateUrl: './sales.component.html',
  styleUrl: './sales.component.scss',
  standalone: false
})
export class SalesComponent implements OnInit, OnDestroy {
  sales: SaleListItem[] = [];
  products: ProductOption[] = [];
  /** Survives typeahead list swaps — stock / labels for lines already on the sale. */
  private readonly productCache = new Map<number, ProductOption>();
  customers: NamedOption[] = [];
  locations: NamedOption[] = [];
  paymentMethods: PaymentMethodOption[] = [];

  paymentMethodId = 1;
  barcodeInput = '';
  invoiceFooter = '';
  defaultLocationId: number | null = null;
  defaultTaxRate = 0;
  taxManuallyEdited = false;
  enableProductShortKeys = false;
  productSearchMode: ProductSearchMode = 'Both';
  /** All products with short keys — digits 0–9 must resolve even if not in the picker browse list. */
  private shortKeyCatalogMap: Record<string, number> = {};
  autoPrintSaleReceipt = true;
  selectedCustomerBalance: number | null = null;
  private readonly clientProfile = inject(ClientProfileService);
  allowNegativeStock = false;
  pendingPrintSaleId: number | null = null;

  loading = false;
  saving = false;
  loadingLookups = false;
  loadingDetail = false;
  showForm = false;
  showAdvanced = false;
  showSaveConfirm = false;
  saveWithPrint = false;
  showDaySummary = false;
  daySummaryLoading = false;
  daySummaryError = '';
  daySummaryTitle = 'Day summary';
  daySummaryStats: TxnDaySummaryStat[] = [];
  activeLineIndex: number | null = null;
  viewId: number | null = null;
  viewDetail: Record<string, unknown> | null = null;
  /** When set, form is editing an existing posted sale (reverse+repost on save). */
  editingSaleId: number | null = null;
  editingSaleNumber = '';
  billLockedByReturn = false;
  navLoading = false;
  private navStep = 1;
  showBillSearch = false;
  billSearch = '';
  billSearchLoading = false;
  billSearchResults: SaleListItem[] = [];
  deleting = false;
  private readonly billSearch$ = new Subject<string>();
  /** Original sold qty by product — credited back into stock checks while editing. */
  private readonly editOriginalQtyByProduct = new Map<number, number>();
  /** This bill's posted remaining — subtracted from customer balance while editing so it is not double-counted. */
  private editOriginalBalanceAmount = 0;
  private editOriginalCustomerId: number | null = null;
  showReceiptPreview = false;
  receiptPreviewLoading = false;
  receiptPreviewSafeHtml: SafeHtml | null = null;
  private pendingReceiptAutoPrint = false;

  /** Digital PDF receipt preview (view first, then share). */
  showPdfReceiptPreview = false;
  pdfReceiptLoading = false;
  pdfReceiptUrl: SafeResourceUrl | null = null;
  private pdfReceiptObjectUrl: string | null = null;
  pdfReceiptBlob: Blob | null = null;
  pdfReceiptFilename = '';
  pdfReceiptShareText = '';
  pdfReceiptSharing = false;

  paymentMode: PaymentMode = 'cash';
  partialPayAmount = 0;
  private lastSyncedGrandTotal = 0;
  private suppressReceivedSync = false;
  productSearch = '';
  productPickerOpen = false;
  highlightedProductIndex = -1;
  productBrowseOpen = false;
  productsLoading = false;
  private readonly destroy$ = new Subject<void>();
  private readonly hydrateCancel$ = new Subject<void>();
  private suppressDraftPersist = false;
  pausedSalesList: TxnHoldDraft<SaleHoldFormValue>[] = [];
  private readonly productQuery$ = new Subject<string>();
  resolvingProductSearch = false;
  lineProductPickerStyle: Record<string, string> = {};

  search = '';
  pagination = new ListPagination();
  message = '';
  errorMessage = '';
  pendingCustomerName: string | null = null;
  private _customerSelectOptions: SearchableSelectOption[] = [];
  private _locationSelectOptions: SearchableSelectOption[] = [];
  private _paymentMethodSelectOptions: SearchableSelectOption[] = [];
  private lineKeySeq = 1;
  private readonly lineKeys = new WeakMap<object, number>();

  form;

  @ViewChild('lineProductSearchInput') lineProductSearchInputRef?: ElementRef<HTMLInputElement>;
  @ViewChild('receiptPreviewFrame') receiptPreviewFrame?: ElementRef<HTMLIFrameElement>;

  readonly paymentModes: readonly PaymentMode[] = ['cash', 'credit', 'partial'];

  constructor(
    private api: ApiService,
    private fb: FormBuilder,
    private route: ActivatedRoute,
    private router: Router,
    private exportPrint: ExportPrintService,
    private saleReceipt: SaleReceiptService,
    private pdfDocument: PdfDocumentService,
    private pdfShare: PdfShareService,
    private txnHold: TxnHoldService,
    private lookupsService: LookupsService,
    private cdr: ChangeDetectorRef,
    private sanitizer: DomSanitizer,
    private dialogs: UiDialogService
  ) {
    this.form = this.fb.group({
      customerId: [null as number | null],
      saleDate: [todayIsoDate(), Validators.required],
      locationId: [null as number | null],
      discountAmount: [0, [Validators.min(0)]],
      taxAmount: [0, [Validators.min(0)]],
      remarks: [''],
      lines: this.fb.array([this.createLine()])
    });

    this.form.valueChanges.subscribe(() => {
      this.syncPaymentsFromMode();
      this.syncAutoTax();
    });
  }

  ngOnInit(): void {
    this.loadLookups();
    this.loadAppSettings();
    this.loadCompanyProfile();
    this.clientProfile.load();
    this.bindProductTypeahead();
    this.bindCustomerBalance();
    this.bindBillSearch();
    this.refreshPausedSales();
    this.txnHold.draftsChanged$.pipe(takeUntil(this.destroy$)).subscribe(() => this.refreshPausedSales());
    this.route.queryParams.pipe(takeUntil(this.destroy$)).subscribe(() => this.resolveViewFromRoute());
    this.router.events
      .pipe(
        filter((event): event is NavigationEnd => event instanceof NavigationEnd),
        takeUntil(this.destroy$)
      )
      .subscribe(() => this.onSalesRouteActivated());
    document.addEventListener('keydown', this.onQtyPriceArrowCapture, true);
  }

  /** Menu → Sales reuses the route; queryParams may not emit again. */
  private onSalesRouteActivated(): void {
    const path = this.router.url.split('?')[0];
    if (path !== '/transactions/sales') return;
    const params = this.route.snapshot.queryParams;
    if (params['id'] || params['edit'] || params['view'] === 'list') return;
    if (!this.showForm && !this.viewId && !this.editingSaleId) {
      this.openCreateForm();
      return;
    }
    if (this.showForm && !this.viewId && !this.editingSaleId) {
      this.ensurePosFormReady();
    }
  }

  get documentLabel(): string {
    return this.clientProfile.documentLabel();
  }

  get showProfit(): boolean {
    return this.clientProfile.showProfit();
  }

  get showBottomButtons(): boolean {
    return this.clientProfile.showBottomButtons();
  }

  get showSaveConfirmModal(): boolean {
    return this.clientProfile.showSaveConfirm();
  }

  get showDiscountTax(): boolean {
    return this.clientProfile.showDiscountTax();
  }

  get canGoPreviousBill(): boolean {
    if (!this.sales.length) return true;
    if (!this.editingSaleId) return this.sales.length > 0;
    const idx = this.sales.findIndex(s => s.saleId === this.editingSaleId);
    return idx < 0 || idx < this.sales.length - 1;
  }

  get canGoNextBill(): boolean {
    if (!this.editingSaleId) return false;
    const idx = this.sales.findIndex(s => s.saleId === this.editingSaleId);
    return idx > 0;
  }

  get listColumnCount(): number {
    return this.showProfit ? 10 : 9;
  }

  private bindCustomerBalance(): void {
    this.form.get('customerId')?.valueChanges.pipe(takeUntil(this.destroy$)).subscribe(id => {
      this.loadSelectedCustomerBalance(id);
    });
  }

  private loadSelectedCustomerBalance(customerId: number | null | undefined): void {
    if (customerId == null || Number(customerId) <= 0) {
      this.selectedCustomerBalance = null;
      if (!this.editingSaleId) this.syncPaymentsFromMode();
      return;
    }

    this.api.get<{ currentBalance: number }>(`/customers/${Number(customerId)}`).subscribe({
      next: res => {
        this.selectedCustomerBalance = Number(res.data?.currentBalance ?? 0);
        if (!this.editingSaleId) this.syncPaymentsFromMode();
      },
      error: () => {
        this.selectedCustomerBalance = null;
        if (!this.editingSaleId) this.syncPaymentsFromMode();
      }
    });
  }

  private refreshPausedSales(): void {
    this.pausedSalesList = [...this.txnHold.getPausedDrafts<SaleHoldFormValue>('sale')];
    this.cdr.detectChanges();
  }

  private dismissTxnOverlays(): void {
    this.productPickerOpen = false;
    this.productBrowseOpen = false;
    this.showDaySummary = false;
    this.highlightedProductIndex = -1;
    this.showSaveConfirm = false;
  }

  ngOnDestroy(): void {
    document.removeEventListener('keydown', this.onQtyPriceArrowCapture, true);
    this.closePdfReceiptPreview();
    this.hydrateCancel$.next();
    this.hydrateCancel$.complete();
    this.persistActiveDraft();
    this.destroy$.next();
    this.destroy$.complete();
  }

  @HostListener('window:scroll')
  @HostListener('window:resize')
  onViewportChange(): void {
    if (this.showProductPicker) this.positionLineProductPicker();
  }

  @HostListener('document:mousedown', ['$event'])
  onDocumentMouseDown(event: MouseEvent): void {
    if (!this.productPickerOpen) return;
    const target = event.target as Node | null;
    if (!target) return;
    const picker = this.lineProductSearchInputRef?.nativeElement?.closest('.line-product-picker');
    if (picker?.contains(target)) return;
    this.dismissProductPicker();
  }

  @HostListener('document:keydown', ['$event'])
  onDocumentKeydown(event: KeyboardEvent): void {
    if (event.key === 'F2' || event.key === 'F9') {
      if (this.saving || this.showSaveConfirm) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'F2') this.openItemSearchFromHotkey();
      else this.toggleDaySummary();
      return;
    }

    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      if (event.code === 'KeyP' || event.key.toLowerCase() === 'p') {
        if (this.saving) return;
        event.preventDefault();
        event.stopPropagation();
        if (this.showForm) this.persistActiveDraft();
        this.router.navigate(['/transactions/purchases']);
        return;
      }
    }

    if (!this.showForm || this.saving) return;
    if (event.ctrlKey || event.metaKey) return;
    if (document.querySelector('.product-browse')) return;
    if (document.querySelector('.txn-save-confirm')) return;

    if (this.trySetPaymentModeFromKey(event)) return;
  }

  /** Payment 1/2/3 only via Alt when short keys are on (otherwise 1–9 are product keys). */
  private trySetPaymentModeFromKey(event: KeyboardEvent): boolean {
    const modeIdx = Number(event.key);
    if (!(modeIdx >= 1 && modeIdx <= 3) || !this.paymentModes[modeIdx - 1]) return false;

    const target = event.target as HTMLElement | null;
    const altMode = event.altKey && !event.shiftKey;
    if (this.enableProductShortKeys && !altMode) return false;

    const inPaymentRadios =
      !!target?.closest?.('.payment-options') && !isTextEntryTarget(target);

    if (!inPaymentRadios && !altMode) return false;
    if (altMode && isTextEntryTarget(target)) return false;
    if (!altMode && isNumpadKeyEvent(event)) return false;

    event.preventDefault();
    event.stopPropagation();
    const mode = this.paymentModes[modeIdx - 1];
    this.setPaymentMode(mode);
    focusTxnSelector(`[data-txn-focus="payment-${mode}"]`);
    return true;
  }

  readonly linePriceField = 'unitPrice' as const;

  get oppositeDraftHint(): string | null {
    return this.txnHold.getOppositeDraftHint('sale');
  }

  private hasDraftContent(): boolean {
    if (this.filledLineIndices.length > 0) return true;
    const v = this.form.getRawValue() as SaleHoldFormValue;
    if (v.customerId || this.pendingCustomerName?.trim()) return true;
    if (Number(v.discountAmount) || Number(v.taxAmount)) return true;
    if ((v.remarks || '').trim()) return true;
    return false;
  }

  private persistActiveDraft(): void {
    if (this.suppressDraftPersist || !this.showForm || this.saving || this.editingSaleId) return;
    const payload = this.buildDraftPayload();
    if (!payload) {
      this.txnHold.clearActiveDraft('sale');
      return;
    }
    this.txnHold.saveActiveDraft(payload);
  }

  private buildDraftPayload(): Omit<TxnHoldDraft<SaleHoldFormValue>, 'id' | 'heldAt'> | null {
    if (!this.hasDraftContent() && this.filledLineIndices.length === 0) return null;

    const v = this.form.getRawValue() as SaleHoldFormValue;
    const lines = (v.lines ?? [])
      .filter(l => !!l.productId && Number(l.quantity) > 0)
      .map(l => {
        const productId = Number(l.productId);
        const p = this.productCache.get(productId) ?? this.products.find(x => x.productId === productId);
        return {
          ...l,
          productId,
          productName: p?.productName ?? l.productName,
          sku: p?.sku ?? l.sku,
          currentStock: p?.currentStock ?? l.currentStock,
          shortKey: p?.shortKey ?? l.shortKey,
          serialNo: p?.serialNo ?? l.serialNo
        };
      });
    if (!lines.length && !this.hasDraftContent()) return null;

    const customerName = this.pendingCustomerName?.trim()
      || (v.customerId ? this.customers.find(c => c.id === Number(v.customerId))?.name ?? 'Customer' : 'Walk-in');

    return {
      kind: 'sale',
      partyName: customerName,
      pendingPartyName: this.pendingCustomerName?.trim() || undefined,
      lineCount: lines.length,
      grandTotal: this.grandTotal,
      paymentMode: this.paymentMode,
      partialPayAmount: this.partialPayAmount,
      paymentMethodId: this.paymentMethodId,
      taxManuallyEdited: this.taxManuallyEdited,
      showAdvanced: this.showAdvanced,
      formValue: JSON.parse(JSON.stringify({ ...v, lines })) as SaleHoldFormValue
    };
  }

  pauseAndNew(): void {
    if (this.saving || this.showSaveConfirm || this.editingSaleId) return;
    if (this.filledLineIndices.length === 0 && !this.hasDraftContent()) {
      this.resetCreateForm();
      return;
    }
    const payload = this.buildDraftPayload();
    if (payload) {
      this.txnHold.pushPausedDraft(payload);
    }
    this.txnHold.clearActiveDraft('sale');
    this.resetCreateForm('Bill paused. New sale started.');
    this.refreshPausedSales();
  }

  resumePausedSale(draftId: string, event?: Event): void {
    event?.preventDefault();
    event?.stopPropagation();
    if (this.saving || this.showSaveConfirm || this.editingSaleId || !draftId) return;

    this.dismissTxnOverlays();
    this.hydrateCancel$.next();

    const stash =
      this.filledLineIndices.length > 0 || this.hasDraftContent() ? this.buildDraftPayload() : null;

    const resumed = this.txnHold.swapToPausedDraft<SaleHoldFormValue>('sale', draftId, stash);
    if (!resumed) {
      this.errorMessage = 'Could not resume that paused bill.';
      this.refreshPausedSales();
      return;
    }

    this.applyDraft(resumed);
    this.message = stash
      ? `Switched to ${resumed.partyName} (previous bill re-paused)`
      : `Resumed: ${resumed.partyName}`;
    this.refreshPausedSales();
    this.cdr.detectChanges();
  }

  async deletePausedSale(draftId: string, event?: Event): Promise<void> {
    event?.preventDefault();
    event?.stopPropagation();
    if (!draftId) return;

    this.dismissTxnOverlays();

    if (
      !(await this.dialogs.confirm('Delete this paused bill?', {
        title: 'Delete paused bill',
        severity: 'warning',
        confirmLabel: 'Delete'
      }))
    ) {
      return;
    }
    this.txnHold.deletePausedDraft<SaleHoldFormValue>('sale', draftId);
    this.refreshPausedSales();
  }

  trackPausedBill(_index: number, draft: TxnHoldDraft<SaleHoldFormValue>): string {
    return draft.id;
  }

  private syncAutoTax(): void {
    if (this.taxManuallyEdited || this.defaultTaxRate <= 0) return;
    const v = this.form.getRawValue();
    const taxable = Math.max(0, this.subTotal - Number(v.discountAmount || 0));
    const tax = Math.round((taxable * this.defaultTaxRate) / 100 * 100) / 100;
    const current = Number(this.form.get('taxAmount')?.value || 0);
    if (current !== tax) {
      this.form.get('taxAmount')?.setValue(tax, { emitEvent: false });
    }
  }

  onTaxAmountInput(): void {
    this.taxManuallyEdited = true;
  }

  applySuggestedTax(): void {
    this.taxManuallyEdited = false;
    this.syncAutoTax();
  }

  private resolveViewFromRoute(): void {
    const params = this.route.snapshot.queryParams;
    const id = Number(params['id']);
    const editId = Number(params['edit']);
    const shouldPrint = params['print'] === '1';
    if (editId > 0) {
      this.persistActiveDraft();
      this.openEditById(editId);
    } else if (id > 0) {
      this.persistActiveDraft();
      this.pendingPrintSaleId = shouldPrint ? id : null;
      this.openViewById(id);
    } else if (params['view'] === 'list') {
      this.persistActiveDraft();
      this.showList();
    } else if (!this.showForm || this.viewId || this.editingSaleId) {
      this.openCreateForm();
    } else {
      this.ensurePosFormReady();
    }
  }

  /** Preload customers/locations/products when the POS form opens. */
  private ensurePosFormReady(): void {
    if (!this.customers.length && !this.loadingLookups) {
      this.loadLookups();
    }
    if (!this.products.length) {
      this.ensureProductsLoaded();
    }
  }

  private openViewById(saleId: number): void {
    this.viewId = saleId;
    this.showForm = false;
    this.loadingDetail = true;
    this.viewDetail = null;
    this.api
      .get<Record<string, unknown>>(`/sales/${saleId}`)
      .pipe(finalize(() => (this.loadingDetail = false)))
      .subscribe({
        next: res => {
          this.viewDetail = res.data ?? null;
          if (this.pendingPrintSaleId === saleId) {
            this.pendingPrintSaleId = null;
            this.printSaleById(saleId);
            this.router.navigate([], {
              relativeTo: this.route,
              queryParams: { print: null },
              queryParamsHandling: 'merge',
              replaceUrl: true
            });
          }
        },
        error: () => (this.errorMessage = 'Failed to load sale detail.')
      });
  }

  get lines(): FormArray {
    return this.form.get('lines') as FormArray;
  }

  get filteredProducts(): ProductOption[] {
    // API typeahead already applies ProductSearchMode — re-filtering hides valid matches.
    return this.products;
  }

  get productSearchPlaceholderText(): string {
    return productSearchPlaceholder(this.productSearchMode);
  }

  get pickerProducts(): ProductOption[] {
    if (!this.productPickerOpen) return [];
    return this.filteredProducts.filter(p => this.hasSellableStock(p));
  }

  get showProductPicker(): boolean {
    return this.productPickerOpen && this.pickerProducts.length > 0;
  }

  get browseProducts(): TxnBrowseProduct[] {
    return this.products
      .filter(p => this.hasSellableStock(p))
      .map(p => ({
        productId: p.productId,
        productName: p.productName,
        sku: p.sku,
        serialNo: p.serialNo ?? null,
        stock: p.currentStock,
        price: p.sellingPrice
      }));
  }

  get customerSelectOptions(): SearchableSelectOption[] {
    return this._customerSelectOptions;
  }

  get locationSelectOptions(): SearchableSelectOption[] {
    return this._locationSelectOptions;
  }

  get paymentMethodSelectOptions(): SearchableSelectOption[] {
    return this._paymentMethodSelectOptions;
  }

  private rebuildSelectOptions(): void {
    this._customerSelectOptions = mapNamedOptions(this.customers);
    this._locationSelectOptions = mapNamedOptions(this.locations);
    this._paymentMethodSelectOptions = this.paymentMethods.map(pm => ({ value: pm.id, label: pm.name }));
  }

  get filledLineIndices(): number[] {
    return this.lines.controls.map((_, i) => i).filter(i => !this.isTrailingEmptyRow(i));
  }

  get displayLineIndices(): number[] {
    return this.lines.controls
      .map((_, i) => i)
      .filter(i => {
        const productId = Number(this.lines.at(i).get('productId')?.value || 0);
        return productId > 0 || this.isTrailingEmptyRow(i);
      });
  }

  /** Arrow fn so Angular’s differ keeps `this`. Track the line group, not the index. */
  trackByLineIndex = (_index: number, lineIndex: number): number => {
    const lines = this.form?.get('lines') as FormArray | undefined;
    const ctrl = lines?.at(lineIndex);
    if (!ctrl) return lineIndex;
    let key = this.lineKeys.get(ctrl);
    if (key == null) {
      key = this.lineKeySeq++;
      this.lineKeys.set(ctrl, key);
    }
    return key;
  };

  get trailingLineIndex(): number {
    const last = this.lines.length - 1;
    return last >= 0 && this.isTrailingEmptyRow(last) ? last : -1;
  }

  get subTotal(): number {
    return this.lines.controls.reduce((sum, c) => sum + this.lineTotal(c.value), 0);
  }

  get grandTotal(): number {
    const v = this.form.getRawValue();
    return Math.round((this.subTotal - Number(v.discountAmount || 0) + Number(v.taxAmount || 0)) * 100) / 100;
  }

  get invoiceDiscount(): number {
    return Number(this.form.get('discountAmount')?.value || 0);
  }

  get invoiceTax(): number {
    return Number(this.form.get('taxAmount')?.value || 0);
  }

  get previousBalanceAmount(): number {
    const current = Number(this.selectedCustomerBalance ?? 0);
    if (!this.editingSaleId || this.editOriginalBalanceAmount <= 0) return current;

    const selectedId = Number(this.form.get('customerId')?.value ?? 0);
    if (!this.editOriginalCustomerId || selectedId !== this.editOriginalCustomerId) return current;

    // Customer currentBalance already includes this bill's remaining. Show only older outstanding.
    return Math.max(0, Math.round((current - this.editOriginalBalanceAmount) * 100) / 100);
  }

  get amountDue(): number {
    return Math.round((this.grandTotal + this.previousBalanceAmount) * 100) / 100;
  }

  get changeGiven(): number {
    return Math.round(Math.max(0, this.amountReceived - this.amountDue) * 100) / 100;
  }

  get remainingDue(): number {
    return Math.round(Math.max(0, this.amountDue - this.amountReceived) * 100) / 100;
  }

  get amountReceived(): number {
    return Number(this.partialPayAmount) || 0;
  }

  get paidTotal(): number {
    if (this.amountReceived <= 0.009) return 0;
    return Math.min(this.amountReceived, this.grandTotal);
  }

  get changeDue(): number {
    if (this.showBottomButtons) return this.changeGiven;
    if (this.paymentMode !== 'cash') return 0;
    return Math.round(Math.max(0, this.amountReceived - this.grandTotal) * 100) / 100;
  }

  get balanceTotal(): number {
    return Math.round(Math.max(0, this.grandTotal - this.paidTotal) * 100) / 100;
  }

  get productShortKeyMap(): Record<string, number> {
    if (this.enableProductShortKeys && Object.keys(this.shortKeyCatalogMap).length > 0) {
      return this.shortKeyCatalogMap;
    }
    return buildProductShortKeyMap(this.products);
  }

  get paymentModeLabel(): string {
    if (this.paymentMode === 'cash') {
      if (this.changeDue > 0) return `Change to return · ${this.changeDue.toFixed(2)}`;
      if (this.balanceTotal > 0) return `Balance due · ${this.balanceTotal.toFixed(2)}`;
      return 'Paid in full';
    }
    if (this.paymentMode === 'partial') return 'Partial payment — balance on credit';
    return 'On credit — customer pays later';
  }

  createLine() {
    return this.fb.group({
      productId: [null as number | null],
      quantity: [1, [Validators.min(0.0001)]],
      unitPrice: [0, [Validators.min(0)]]
    });
  }

  isLineFilled(line: { productId?: number | null; quantity?: number }): boolean {
    return !!line.productId && Number(line.quantity) > 0;
  }

  isTrailingEmptyRow(index: number): boolean {
    return index === this.lines.length - 1 && !this.isLineFilled(this.lines.at(index).value);
  }

  canRemoveLine(index: number): boolean {
    if (this.lines.length <= 1) return false;
    if (this.isTrailingEmptyRow(index)) return false;
    return true;
  }

  onQuantityChanged(index: number): void {
    this.ensureTrailingEmptyLine();
    this.refreshStockWarning();
  }

  /** Total qty for a product across all sale lines. */
  totalQtyForProduct(productId: number): number {
    if (!productId) return 0;
    let sum = 0;
    for (let i = 0; i < this.lines.length; i++) {
      if (this.isTrailingEmptyRow(i)) continue;
      if (Number(this.lines.at(i).get('productId')?.value) === productId) {
        sum += Number(this.lines.at(i).get('quantity')?.value || 0);
      }
    }
    return sum;
  }

  isLineStockExceeded(index: number): boolean {
    if (this.allowNegativeStock || this.isTrailingEmptyRow(index)) return false;
    const productId = Number(this.lines.at(index).get('productId')?.value);
    if (!productId) return false;
    const available = this.productStock(productId);
    const needed = this.totalQtyForProduct(productId);
    return needed > available + 1e-9;
  }

  get hasInsufficientStock(): boolean {
    if (this.allowNegativeStock) return false;
    return this.filledLineIndices.some(i => this.isLineStockExceeded(i));
  }

  get canSaveSale(): boolean {
    return !this.saving
      && !this.billLockedByReturn
      && this.grandTotal > 0
      && this.filledLineIndices.length > 0
      && !this.hasInsufficientStock;
  }

  get stockBlockMessage(): string {
    if (!this.hasInsufficientStock) return '';
    const seen = new Set<number>();
    const parts: string[] = [];
    for (const i of this.filledLineIndices) {
      if (!this.isLineStockExceeded(i)) continue;
      const productId = Number(this.lines.at(i).get('productId')?.value);
      if (!productId || seen.has(productId)) continue;
      seen.add(productId);
      const name = this.productLabel(productId) || 'Item';
      const available = this.productStock(productId);
      const needed = this.totalQtyForProduct(productId);
      parts.push(`${name} (need ${needed}, available ${available})`);
    }
    return parts.length
      ? `Not enough stock: ${parts.join('; ')}. Lower Qty or remove the row — sale cannot be saved.`
      : 'Not enough stock on one or more lines. Lower Qty or remove the row.';
  }

  private refreshStockWarning(): void {
    if (this.hasInsufficientStock) {
      this.message = '';
      this.errorMessage = this.stockBlockMessage;
      return;
    }
    if (this.errorMessage && this.errorMessage.startsWith('Not enough stock')) {
      this.errorMessage = '';
    }
  }

  onProductSearchInput(): void {
    this.productPickerOpen = true;
    this.productQuery$.next(this.productSearch.trim());
    this.highlightedProductIndex = this.pickerProducts.length > 0 ? 0 : -1;
    this.scheduleLineProductPickerPosition();
  }

  onHeaderSelectOpenChange(open: boolean): void {
    if (open) this.dismissProductPicker();
  }

  private dismissProductPicker(): void {
    this.productPickerOpen = false;
    this.productSearch = '';
    this.highlightedProductIndex = -1;
    this.lineProductPickerStyle = {};
  }

  private scheduleLineProductPickerPosition(): void {
    setTimeout(() => this.positionLineProductPicker(), 0);
  }

  private positionLineProductPicker(): void {
    if (!this.showProductPicker) {
      this.lineProductPickerStyle = {};
      return;
    }

    const anchor = this.lineProductSearchInputRef?.nativeElement;
    if (!anchor) return;

    const rect = anchor.getBoundingClientRect();
    const viewportPadding = 8;
    const gap = 2;
    const panelWidth = Math.min(Math.max(rect.width + 40, 280), window.innerWidth - viewportPadding * 2);
    const left = Math.min(Math.max(viewportPadding, rect.left), window.innerWidth - panelWidth - viewportPadding);
    const itemCount = this.pickerProducts.length;
    const estimatedHeight = Math.min(itemCount * 44 + 8, 280);
    const spaceBelow = window.innerHeight - rect.bottom - viewportPadding;
    const spaceAbove = rect.top - viewportPadding;
    const openAbove = spaceBelow < estimatedHeight && spaceAbove > spaceBelow;

    if (openAbove) {
      this.lineProductPickerStyle = {
        top: 'auto',
        bottom: `${window.innerHeight - rect.top + gap}px`,
        left: `${left}px`,
        width: `${panelWidth}px`,
        maxHeight: `${Math.max(120, rect.top - viewportPadding - gap)}px`
      };
      return;
    }

    const top = rect.bottom + gap;
    const maxHeight = Math.min(280, window.innerHeight - top - viewportPadding);
    this.lineProductPickerStyle = {
      top: `${top}px`,
      left: `${left}px`,
      width: `${panelWidth}px`,
      maxHeight: `${Math.max(120, maxHeight)}px`
    };
  }

  private findLocalProduct(query: string): ProductOption | undefined {
    const match = resolveProductBySearchMode(this.products, query, this.productSearchMode);
    if (!match || !this.hasSellableStock(match)) return undefined;
    return match;
  }

  onProductSearchKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (this.productPickerOpen) {
        const list = this.pickerProducts;
        if (!list.length) return;
        this.highlightedProductIndex =
          this.highlightedProductIndex < 0 ? 0 : Math.min(this.highlightedProductIndex + 1, list.length - 1);
        this.scrollPickerHighlightIntoView();
        return;
      }
      if (this.productSearch.trim()) {
        this.openProductPicker();
        return;
      }
      this.focusAfterLines();
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (this.productPickerOpen) {
        const list = this.pickerProducts;
        if (!list.length) return;
        this.highlightedProductIndex = Math.max(this.highlightedProductIndex - 1, 0);
        this.scrollPickerHighlightIntoView();
        return;
      }
      const filled = this.filledLineIndices;
      if (!filled.length) return;
      const last = filled[filled.length - 1];
      this.activeLineIndex = last;
      focusLineField(last, 'unitPrice');
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.dismissProductPicker();
    }
  }

  private openProductPicker(): void {
    this.productPickerOpen = true;
    const q = this.productSearch.trim();
    if (q) {
      this.productQuery$.next(q);
    } else {
      // Always refresh browse list — stale 1-item search results must not stick in the dropdown.
      this.reloadProductBrowse();
    }
    this.highlightedProductIndex = this.products.length > 0 ? 0 : -1;
    this.scheduleLineProductPickerPosition();
  }

  private scrollPickerHighlightIntoView(): void {
    setTimeout(() => {
      const el = document.querySelector('#sale-line-product-picker-list .product-picker__item--active');
      el?.scrollIntoView({ block: 'nearest' });
    }, 0);
  }

  onLineProductSearchFocus(): void {
    const idx = this.trailingLineIndex;
    if (idx >= 0) this.activeLineIndex = idx;
    this.ensureProductsLoaded();
    this.scheduleLineProductPickerPosition();
  }

  onProductSearchEnter(event: Event): void {
    event.preventDefault();
    event.stopPropagation();

    const list = this.pickerProducts;
    if (list.length) {
      const pickIdx = this.highlightedProductIndex >= 0 ? this.highlightedProductIndex : 0;
      this.addProductFromPicker(list[pickIdx]);
      return;
    }

    const q = this.productSearch.trim();
    if (!q) {
      if (this.filledLineIndices.length > 0) {
        this.activeLineIndex = null;
        this.focusAfterLines();
      }
      return;
    }

    const local = this.findLocalProduct(q);
    if (local) {
      this.addProductFromPicker(local);
      return;
    }

    this.resolveProductSearchAndAdd();
  }

  addProductFromPicker(product: ProductOption): void {
    const productId = Number(product.productId);
    if (!productId) {
      this.errorMessage = 'Could not add product — invalid product id.';
      return;
    }

    this.rememberProduct(product);
    this.commitActiveLineField();
    const existingIdx = this.lines.controls.findIndex(
      (c, i) => !this.isTrailingEmptyRow(i) && Number(c.get('productId')?.value) === productId
    );
    if (existingIdx < 0 && !this.hasSellableStock(product)) {
      this.notifyProductNotAdded(product);
      return;
    }

    this.errorMessage = '';

    if (existingIdx >= 0) {
      const line = this.lines.at(existingIdx);
      const nextQty = Number(line.get('quantity')?.value || 0) + 1;
      line.get('quantity')?.setValue(nextQty);
      this.writeLineFieldInput(existingIdx, 'quantity', nextQty);
      this.dismissProductPicker();
      this.refreshStockWarning();
      this.cdr.detectChanges();
      this.focusLineAfterAdd(existingIdx);
      return;
    }

    const emptyIdx = this.lines.controls.findIndex((_, i) => this.isTrailingEmptyRow(i));
    const idx = emptyIdx >= 0 ? emptyIdx : this.lines.length - 1;
    this.lines.at(idx).patchValue({
      productId,
      quantity: 1,
      unitPrice: Number(product.sellingPrice) || 0
    });
    this.ensureTrailingEmptyLine();
    this.dismissProductPicker();
    this.refreshStockWarning();
    this.cdr.detectChanges();
    this.focusLineAfterAdd(idx);
    if (!(Number(product.sellingPrice) > 0)) {
      this.errorMessage = `${product.productName} was added, but selling price is 0. Type the price.`;
    }
  }

  private focusLineAfterAdd(index: number): void {
    this.activeLineIndex = index;
    focusLineQuantity(index);
  }

  private resolveProductSearchAndAdd(): void {
    const q = this.productSearch.trim();
    if (!q || this.resolvingProductSearch) return;

    this.resolvingProductSearch = true;
    this.errorMessage = '';
    this.api
      .get<PaginatedList<Record<string, unknown>>>('/products', {
        search: q,
        pageSize: ListPagination.pickerSearchPageSize,
        searchMode: this.productSearchMode
      })
      .pipe(finalize(() => (this.resolvingProductSearch = false)))
      .subscribe({
        next: res => {
          const items = (res.data?.items ?? [])
            .map(item => this.mapProduct(item))
            .filter((p): p is ProductOption => p !== null);
          this.rememberProducts(items);
          for (const p of items) {
            if (!this.products.some(x => x.productId === p.productId)) {
              this.products.push(p);
            }
          }
          this.highlightedProductIndex = items.length > 0 ? 0 : -1;
          const match = this.findLocalProduct(q) ?? items.find(p => this.hasSellableStock(p));
          if (match) {
            this.addProductFromPicker(match);
            return;
          }
          this.errorMessage = items.length
            ? `No stock for "${q}".`
            : `No product found for "${q}".`;
        },
        error: () => (this.errorMessage = `No product found for "${q}".`)
      });
  }

  onLineEnter(index: number, field: 'quantity' | 'unitPrice'): void {
    if (field === 'quantity') {
      this.refreshStockWarning();
      if (this.isLineStockExceeded(index)) {
        this.activeLineIndex = index;
        focusLineField(index, 'quantity');
        return;
      }
      this.activeLineIndex = index;
      focusLineField(index, this.linePriceField);
      return;
    }

    const filled = this.filledLineIndices;
    const pos = filled.indexOf(index);
    if (pos >= 0 && pos < filled.length - 1) {
      const next = filled[pos + 1];
      this.activeLineIndex = next;
      focusLineField(next, 'quantity');
      return;
    }

    this.activeLineIndex = null;
    this.focusProductSearch();
  }

  onLineTab(index: number, field: 'quantity' | 'unitPrice', event: Event): void {
    const e = event as KeyboardEvent;
    if (e.shiftKey) return;
    e.preventDefault();
    this.onLineEnter(index, field);
  }

  onLineFieldKeydown(event: KeyboardEvent, index: number): void {
    const field = ((event.target as HTMLElement).getAttribute('data-line-field') || 'quantity') as
      | 'quantity'
      | 'unitPrice';

    if (
      event.key === 'ArrowUp' ||
      event.key === 'ArrowDown' ||
      event.key === 'ArrowLeft' ||
      event.key === 'ArrowRight'
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.moveLineGrid(index, field, event.key);
      return;
    }

    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // Letters with no short-key product jump to search. Mapped keys are handled in capture.
      if (/^[a-zA-Z]$/.test(event.key) && !isNumpadKeyEvent(event)) {
        const sk = normalizeProductShortKey(event.key);
        if (!sk || !this.productShortKeyMap[sk]) {
          event.preventDefault();
          event.stopPropagation();
          this.beginProductSearchFromKey(event.key);
          return;
        }
      }

      const qtyShortcut =
        field === 'quantity' && (event.key === '+' || event.key === '=' || event.key === '-');

      // Do not swallow digits that are not assigned as short keys — they edit qty/price.
      if (this.enableProductShortKeys && !isNumpadKeyEvent(event)) {
        const sk = normalizeProductShortKey(event.key);
        if (!qtyShortcut && sk && this.productShortKeyMap[sk]) {
          event.preventDefault();
          return;
        }
      }

      const allowed =
        /[0-9.]/.test(event.key) ||
        (field === 'quantity' && (event.key === '+' || event.key === '=' || event.key === '-'));
      if (!allowed) {
        event.preventDefault();
        return;
      }
    }

    if (field === 'quantity' && (event.key === '+' || event.key === '=')) {
      event.preventDefault();
      const line = this.lines.at(index);
      line.patchValue({ quantity: Number(line.get('quantity')?.value || 0) + 1 });
      this.onQuantityChanged(index);
      return;
    }
    if (field === 'quantity' && event.key === '-') {
      event.preventDefault();
      const line = this.lines.at(index);
      const next = Math.max(1, Number(line.get('quantity')?.value || 1) - 1);
      line.patchValue({ quantity: next });
      this.onQuantityChanged(index);
      return;
    }

    if (event.key === 'Delete' && this.canRemoveLine(index)) {
      event.preventDefault();
      this.removeLineViaKeyboard(index, field);
      return;
    }
  }

  /** Capture-phase: number inputs steal Up/Down (spinner) and Left/Right has no caret. */
  private readonly onQtyPriceArrowCapture = (event: KeyboardEvent): void => {
    if (!this.showForm || this.saving || this.showSaveConfirm) return;
    const key = event.key;
    if (key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'ArrowLeft' && key !== 'ArrowRight') return;
    const target = event.target as HTMLElement | null;
    const field = target?.getAttribute?.('data-line-field');
    if (field !== 'quantity' && field !== 'unitPrice') return;
    const index = Number(target?.getAttribute('data-line-index'));
    if (!Number.isFinite(index)) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    this.moveLineGrid(index, field, key);
  };

  private shouldLeaveNumberInput(event: KeyboardEvent): boolean {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') return true;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return false;
    const input = event.target as HTMLInputElement;
    if (!(input instanceof HTMLInputElement)) return true;
    const start = input.selectionStart ?? 0;
    const end = input.selectionEnd ?? 0;
    const len = (input.value ?? '').length;
    if (len === 0 || (start === 0 && end === len)) return true;
    if (event.key === 'ArrowLeft') return start === 0 && end === 0;
    return start === len && end === len;
  }

  private moveLineGrid(index: number, field: 'quantity' | 'unitPrice', key: string): void {
    const filled = this.filledLineIndices;
    const pos = filled.indexOf(Number(index));
    if (pos < 0) return;

    if (key === 'ArrowLeft') {
      if (field === 'unitPrice') {
        this.activeLineIndex = index;
        focusLineField(index, 'quantity');
        return;
      }
      if (pos > 0) {
        const prev = filled[pos - 1];
        this.activeLineIndex = prev;
        focusLineField(prev, 'unitPrice');
      }
      return;
    }

    if (key === 'ArrowRight') {
      if (field === 'quantity') {
        this.activeLineIndex = index;
        focusLineField(index, 'unitPrice');
        return;
      }
      if (pos < filled.length - 1) {
        const next = filled[pos + 1];
        this.activeLineIndex = next;
        focusLineField(next, 'quantity');
        return;
      }
      this.focusProductSearch();
      return;
    }

    if (key === 'ArrowUp') {
      if (pos > 0) {
        const prev = filled[pos - 1];
        this.activeLineIndex = prev;
        focusLineField(prev, field);
      }
      return;
    }

    if (key === 'ArrowDown') {
      if (pos < filled.length - 1) {
        const next = filled[pos + 1];
        this.activeLineIndex = next;
        focusLineField(next, field);
        return;
      }
      this.focusProductSearch();
    }
  }

  onQuickFieldEnter(event: Event, field: string): void {
    event.preventDefault();
    focusNextHeaderField(field, SALE_HEADER_FOCUS_KEYS, () => this.focusProductSearch());
  }

  onLineFocus(index: number): void {
    this.activeLineIndex = index;
  }

  focusProductSearch(): void {
    const idx = this.trailingLineIndex;
    if (idx >= 0) this.activeLineIndex = idx;
    focusTxnElement(this.lineProductSearchInputRef?.nativeElement);
  }

  private beginProductSearchFromKey(key: string): void {
    this.commitActiveLineField();
    this.productSearch = key.toUpperCase();
    this.productPickerOpen = true;
    this.cdr.detectChanges();
    const el = this.lineProductSearchInputRef?.nativeElement;
    if (el) {
      el.value = this.productSearch;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    } else {
      this.focusProductSearch();
    }
    this.onProductSearchInput();
  }

  private commitActiveLineField(): void {
    const el = document.activeElement as HTMLInputElement | null;
    if (!el || el.tagName !== 'INPUT') return;
    const field = el.getAttribute('data-line-field');
    const index = Number(el.getAttribute('data-line-index'));
    if ((field !== 'quantity' && field !== 'unitPrice') || !Number.isFinite(index)) return;
    const num = Number(el.value);
    if (!Number.isFinite(num)) return;
    this.lines.at(index).get(field)?.setValue(num, { emitEvent: true });
  }

  private writeLineFieldInput(index: number, field: 'quantity' | 'unitPrice', value: number): void {
    const el = document.querySelector<HTMLInputElement>(
      `[data-line-index="${index}"][data-line-field="${field}"]`
    );
    if (el) el.value = String(value);
  }

  private mapProduct(raw: Record<string, unknown>): ProductOption | null {
    const productId = Number(raw['productId'] ?? raw['ProductId'] ?? 0);
    const productName = String(raw['productName'] ?? raw['ProductName'] ?? '').trim();
    if (!productId || !productName) return null;
    return {
      productId,
      productName,
      sku: String(raw['sku'] ?? raw['Sku'] ?? '').trim(),
      sellingPrice: Number(raw['sellingPrice'] ?? raw['SellingPrice'] ?? 0),
      currentStock: Number(raw['currentStock'] ?? raw['CurrentStock'] ?? 0),
      shortKey: (raw['shortKey'] ?? raw['ShortKey'] ?? null) as string | null,
      serialNo: (raw['serialNo'] ?? raw['SerialNo'] ?? null) as string | null
    };
  }

  focusCustomerField(): void {
    // Focus only — do not open the dropdown until the user clicks it.
    setTimeout(() => focusTxnSelector('[data-txn-focus="customer"]'), 30);
  }

  focusSummaryPayment(): void {
    this.focusAfterLines();
  }

  private focusAfterLines(): void {
    if (this.showBottomButtons) {
      this.focusDiscount();
      return;
    }
    focusTxnSelector(`[data-txn-focus="payment-${this.paymentMode}"]`);
  }

  private focusDiscount(): void {
    focusTxnSelector('[data-txn-focus="discount"]');
  }

  private focusReceived(): void {
    focusTxnSelector('[data-txn-focus="cash-amount"]');
  }

  onDiscountKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      this.focusReceived();
      return;
    }
    if (!this.shouldLeaveNumberInput(event)) return;
    event.preventDefault();
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      this.focusReceived();
      return;
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      this.focusProductSearch();
    }
  }

  onReceivedKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      this.requestSave();
      return;
    }
    if (!this.shouldLeaveNumberInput(event)) return;
    event.preventDefault();
    if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      this.focusDiscount();
    }
  }

  onPaymentKeydown(event: KeyboardEvent, mode: PaymentMode): void {
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault();
      const next = adjacentPaymentMode(this.paymentModes, mode, 1);
      this.setPaymentMode(next);
      focusTxnSelector(`[data-txn-focus="payment-${next}"]`);
      return;
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const prev = adjacentPaymentMode(this.paymentModes, mode, -1);
      this.setPaymentMode(prev);
      focusTxnSelector(`[data-txn-focus="payment-${prev}"]`);
      return;
    }
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (mode === 'partial') {
      focusTxnSelector('[data-txn-focus="partial-amount"]');
      return;
    }
    if (mode === 'cash') {
      focusTxnSelector('[data-txn-focus="cash-amount"]');
      return;
    }
    if (mode !== 'credit' && this.paidTotal > 0) {
      focusTxnSelector('[data-txn-focus="payment-method"]');
      return;
    }
    focusTxnSelector('[data-txn-focus="save"]');
  }

  onPartialPayEnter(event: Event): void {
    event.preventDefault();
    this.onAmountReceivedEnter();
  }

  onCashAmountEnter(event: Event): void {
    event.preventDefault();
    this.onAmountReceivedEnter();
  }

  private onAmountReceivedEnter(): void {
    if (this.paymentMode !== 'credit' && this.paidTotal > 0) {
      focusTxnSelector('[data-txn-focus="payment-method"]');
      return;
    }
    focusTxnSelector('[data-txn-focus="save"]');
  }

  onPaymentMethodEnter(event: Event): void {
    event.preventDefault();
    focusTxnSelector('[data-txn-focus="save"]');
  }

  onProductSearchShiftTab(event: Event): void {
    const e = event as KeyboardEvent;
    if (!e.shiftKey) return;
    e.preventDefault();
    focusLastLineField(this.filledLineIndices, 'unitPrice');
  }

  openProductBrowse(): void {
    this.dismissProductPicker();
    this.showDaySummary = false;
    this.productBrowseOpen = true;
    this.productQuery$.next('');
  }

  closeProductBrowse(): void {
    this.productBrowseOpen = false;
  }

  private openItemSearchFromHotkey(): void {
    if (!this.showForm) return;
    this.openProductBrowse();
  }

  closeDaySummary(): void {
    this.showDaySummary = false;
  }

  private selectedTxnDate(): string {
    const raw = this.showForm ? this.form.get('saleDate')?.value : null;
    const s = String(raw || todayIsoDate());
    return s.length >= 10 ? s.slice(0, 10) : todayIsoDate();
  }

  private toggleDaySummary(): void {
    if (this.showDaySummary) {
      this.showDaySummary = false;
      return;
    }
    this.productBrowseOpen = false;
    this.productPickerOpen = false;
    const date = this.selectedTxnDate();
    this.daySummaryTitle = `Sales · ${formatAppDate(date)}`;
    this.daySummaryError = '';
    this.daySummaryStats = [];
    this.daySummaryLoading = true;
    this.showDaySummary = true;
    this.api
      .get<{
        summary: {
          grossSales: number;
          returnsInPeriod: number;
          netSales: number;
          netProfit: number;
          discountTotal: number;
        };
        rows: unknown[];
      }>('/reports/sales', { fromDate: date, toDate: date, hideFullyReturned: false })
      .pipe(finalize(() => (this.daySummaryLoading = false)))
      .subscribe({
        next: res => {
          const s = res.data?.summary;
          const bills = res.data?.rows?.length ?? 0;
          this.daySummaryStats = [
            { label: 'Bills', value: bills, integer: true },
            { label: 'Sales', value: Number(s?.grossSales || 0) },
            { label: 'Discount', value: Number(s?.discountTotal || 0), tone: 'danger' },
            { label: 'Returns', value: Number(s?.returnsInPeriod || 0), tone: 'danger' },
            { label: 'Net sales', value: Number(s?.netSales || 0), tone: 'success' }
          ];
          if (this.showProfit) {
            this.daySummaryStats.push({
              label: 'Profit',
              value: Number(s?.netProfit || 0),
              tone: 'profit',
              masked: true
            });
          }
        },
        error: err => {
          this.daySummaryError = getApiErrorMessage(err, 'Could not load the day summary.');
        }
      });
  }

  onBrowseProductSearch(query: string): void {
    this.productQuery$.next(query.trim());
  }

  onBrowseProductSelected(row: TxnBrowseProduct): void {
    const product = this.products.find(p => p.productId === row.productId);
    if (product) this.addProductFromPicker(product);
    this.productBrowseOpen = false;
  }

  onProductShortKey(productId: number): void {
    const product = this.productCache.get(productId) ?? this.products.find(p => p.productId === productId);
    if (product) {
      this.dismissProductPicker();
      this.addProductFromPicker(product);
      return;
    }

    this.api.get<Record<string, unknown>>(`/products/${productId}`).subscribe({
      next: res => {
        const mapped = this.mapProduct(res.data ?? {});
        if (!mapped) {
          this.errorMessage = 'Short key product could not be loaded.';
          return;
        }
        this.rememberProduct(mapped);
        this.dismissProductPicker();
        this.addProductFromPicker(mapped);
      },
      error: () => {
        this.errorMessage = 'Short key product could not be loaded.';
      }
    });
  }

  private notifyProductNotAdded(product: ProductOption): void {
    const stock = this.productStock(product.productId);
    const key = (product.shortKey || '').trim().toUpperCase();
    const keyBit = key ? ` (short key ${key})` : '';
    void this.dialogs.alert(
      `${product.productName}${keyBit} has no stock (${stock}). It was not added.`,
      { title: 'No stock', severity: 'warning' }
    );
  }

  productLabel(productId: number | null): string {
    if (!productId) return '—';
    const p = this.productCache.get(productId) ?? this.products.find(x => x.productId === productId);
    return p?.productName ?? '—';
  }

  productSku(productId: number | null): string {
    if (!productId) return '';
    const p = this.productCache.get(productId) ?? this.products.find(x => x.productId === productId);
    return p?.sku ?? '';
  }

  private ensureTrailingEmptyLine(): void {
    const last = this.lines.at(this.lines.length - 1);
    if (this.isLineFilled(last.value)) {
      this.lines.push(this.createLine());
    }
  }

  removeLine(index: number): void {
    if (!this.canRemoveLine(index)) return;
    this.lines.removeAt(index);
    if (this.lines.length === 0) {
      this.lines.push(this.createLine());
    }
    this.ensureTrailingEmptyLine();
    this.refreshStockWarning();
    this.syncPaymentsFromMode();
  }

  private removeLineViaKeyboard(index: number, field: string): void {
    if (!this.canRemoveLine(index)) return;

    const filled = this.filledLineIndices;
    const pos = filled.indexOf(index);
    this.removeLine(index);

    const remaining = this.filledLineIndices;
    if (remaining.length === 0) {
      this.activeLineIndex = null;
      this.focusProductSearch();
      return;
    }

    const nextPos = Math.min(pos >= 0 ? pos : 0, remaining.length - 1);
    const targetIndex = remaining[nextPos];
    this.activeLineIndex = targetIndex;
    const focusField = field === 'unitPrice' ? 'unitPrice' : 'quantity';
    focusLineField(targetIndex, focusField);
  }

  setPaymentMode(mode: PaymentMode): void {
    this.paymentMode = mode;
    if (this.showBottomButtons) return;
    if (mode === 'partial' && this.partialPayAmount <= 0 && this.grandTotal > 0) {
      this.partialPayAmount = Math.round(this.grandTotal * 0.5 * 100) / 100;
    }
    if (mode === 'cash' && this.grandTotal > 0 && this.partialPayAmount <= 0) {
      this.partialPayAmount = this.grandTotal;
      this.lastSyncedGrandTotal = this.grandTotal;
    }
    this.syncPaymentsFromMode();
  }

  onReceivedChanged(): void {
    this.syncPaymentModeFromReceived();
  }

  private syncPaymentModeFromReceived(): void {
    const received = this.amountReceived;
    if (received <= 0.009) this.paymentMode = 'credit';
    else if (received + 0.009 < this.grandTotal) this.paymentMode = 'partial';
    else this.paymentMode = 'cash';
  }

  private syncPaymentsFromMode(preserveReceived = false): void {
    if (this.suppressReceivedSync) {
      if (this.showBottomButtons) this.syncPaymentModeFromReceived();
      return;
    }

    const target = this.showBottomButtons ? this.amountDue : this.grandTotal;
    if (this.showBottomButtons) {
      if (!preserveReceived && (this.receivedMatchesLastSynced() || this.filledLineIndices.length === 0)) {
        this.partialPayAmount = target;
      }
      this.lastSyncedGrandTotal = target;
      this.syncPaymentModeFromReceived();
      return;
    }

    if (this.grandTotal <= 0) {
      if (!preserveReceived) this.partialPayAmount = 0;
      this.lastSyncedGrandTotal = 0;
      return;
    }

    if (this.paymentMode !== 'cash') {
      this.lastSyncedGrandTotal = this.grandTotal;
      return;
    }

    if (!preserveReceived && (this.partialPayAmount <= 0 || this.receivedMatchesLastSynced())) {
      this.partialPayAmount = this.grandTotal;
    }
    this.lastSyncedGrandTotal = this.grandTotal;
  }

  private receivedMatchesLastSynced(): boolean {
    return Math.abs((Number(this.partialPayAmount) || 0) - this.lastSyncedGrandTotal) < 0.009;
  }

  productStock(productId: number | null): number {
    if (!productId) return 0;
    const p = this.productCache.get(productId) ?? this.products.find(x => x.productId === productId);
    const base = p?.currentStock ?? 0;
    // While editing, stock is already reduced by the original sale — credit it back for checks.
    const credit = this.editingSaleId ? (this.editOriginalQtyByProduct.get(productId) ?? 0) : 0;
    return base + credit;
  }

  private hasSellableStock(product: ProductOption): boolean {
    this.rememberProduct(product);
    return this.productStock(product.productId) > 0;
  }

  private rememberProduct(product: ProductOption): void {
    this.productCache.set(product.productId, product);
  }

  private rememberProducts(items: ProductOption[]): void {
    for (const p of items) this.rememberProduct(p);
  }

  private setProducts(items: ProductOption[]): void {
    this.products = items;
    this.rememberProducts(items);
    this.cdr.detectChanges();
  }

  lineTotal(line: { quantity?: number; unitPrice?: number }): number {
    const qty = Number(line.quantity || 0);
    const price = Number(line.unitPrice || 0);
    return Math.round(qty * price * 100) / 100;
  }

  loadAppSettings(): void {
    this.api.get<Array<{ settingKey: string; settingValue: string }>>('/settings/app-settings').subscribe({
      next: res => {
        const settings = res.data ?? [];
        const loc = settings.find(s => s.settingKey === 'DefaultLocationId');
        if (loc?.settingValue) {
          this.defaultLocationId = Number(loc.settingValue);
          if (this.showForm && this.defaultLocationId && !this.form.get('locationId')?.value) {
            this.form.patchValue({ locationId: this.defaultLocationId });
          }
        }
        const footer = settings.find(s => s.settingKey === 'InvoiceFooter');
        if (footer?.settingValue) this.invoiceFooter = footer.settingValue;
        const shortKeys = settings.find(s => s.settingKey === 'EnableProductShortKeys');
        this.enableProductShortKeys = shortKeys?.settingValue === 'true';
        this.loadShortKeyCatalog();
        const searchMode = settings.find(s => s.settingKey === 'ProductSearchMode');
        this.productSearchMode = parseProductSearchMode(searchMode?.settingValue);
        const autoPrint = settings.find(s => s.settingKey === 'AutoPrintSaleReceipt');
        this.autoPrintSaleReceipt = autoPrint?.settingValue !== 'false';
        const neg = settings.find(s => s.settingKey === 'AllowNegativeStock');
        this.allowNegativeStock = neg?.settingValue?.toLowerCase() === 'true';
      }
    });
    this.saleReceipt.loadSettings().subscribe();
  }

  /** Load every product short key (not just the picker browse page). */
  private loadShortKeyCatalog(): void {
    if (!this.enableProductShortKeys) {
      this.shortKeyCatalogMap = {};
      return;
    }

    this.api
      .get<PaginatedList<Record<string, unknown>>>('/products', {
        pageSize: ListPagination.masterLookupPageSize,
        pageNumber: 1,
        hasShortKey: true
      })
      .subscribe({
        next: res => {
          const items = (res.data?.items ?? [])
            .map(item => this.mapProduct(item))
            .filter((p): p is ProductOption => p !== null);
          for (const p of items) {
            if (p.shortKey) this.rememberProduct(p);
          }
          this.shortKeyCatalogMap = buildProductShortKeyMap(items);
          this.cdr.detectChanges();
        }
      });
  }

  loadCompanyProfile(): void {
    this.api.get<{ defaultTaxRate: number }>('/settings/company').subscribe({
      next: res => {
        this.defaultTaxRate = Number(res.data?.defaultTaxRate) || 0;
        this.syncAutoTax();
      }
    });
  }

  onBarcodeEnter(): void {
    const code = this.barcodeInput.trim();
    if (!code) return;
    this.api.get<{ productId: number; productName: string; sku: string; sellingPrice: number; currentStock: number }>(`/products/barcode/${encodeURIComponent(code)}`).subscribe({
      next: res => {
        const p = res.data;
        if (!p) return;
        if (!this.products.find(x => x.productId === p.productId)) {
          this.products.push({
            productId: p.productId,
            productName: p.productName,
            sku: p.sku,
            sellingPrice: p.sellingPrice,
            currentStock: p.currentStock
          });
        }
        this.addProductFromPicker({
          productId: p.productId,
          productName: p.productName,
          sku: p.sku,
          sellingPrice: p.sellingPrice,
          currentStock: p.currentStock
        });
        this.barcodeInput = '';
      },
      error: () => (this.errorMessage = `No product found for barcode: ${code}`)
    });
  }

  exportList(): void {
    this.exportPrint.exportCsv(
      'sales.csv',
      [this.documentLabel, 'Date', 'Customer', 'Total', 'Paid', 'Due', ...(this.showProfit ? ['Profit'] : [])],
      this.sales.map(s => [
        s.saleNumber,
        formatAppDate(s.saleDate),
        this.customerDisplay(s.customerName),
        s.grandTotal,
        s.paidAmount,
        s.balanceAmount,
        ...(this.showProfit ? [s.totalProfitAmount] : [])
      ])
    );
  }

  printView(): void {
    if (!this.viewId) return;
    this.printSaleById(this.viewId);
  }

  private printSaleById(saleId: number): void {
    this.message = 'Printing…';
    this.errorMessage = '';
    this.saleReceipt.printSaleReceipt(saleId).subscribe({
      next: result => {
        if (result.printed) {
          this.message = result.message || 'Receipt printed.';
          return;
        }
        this.message = '';
        this.errorMessage = result.message || 'Printer unavailable. Set the thermal printer in Settings → Receipt.';
      },
      error: err => {
        this.message = '';
        this.errorMessage = getApiErrorMessage(err, 'Print failed.');
      }
    });
  }

  toolbarSearch(): void {
    this.showBillSearch = true;
    this.billSearch = '';
    this.billSearchResults = [];
    this.billSearch$.next('');
    setTimeout(() => {
      const el = document.getElementById('sale-bill-search-input') as HTMLInputElement | null;
      el?.focus();
    }, 0);
  }

  closeBillSearch(): void {
    this.showBillSearch = false;
  }

  onBillSearchInput(): void {
    this.billSearch$.next(this.billSearch);
  }

  selectSearchedBill(item: SaleListItem): void {
    this.showBillSearch = false;
    this.navStep = 1;
    this.openEditById(item.saleId, true);
  }

  private bindBillSearch(): void {
    this.billSearch$
      .pipe(
        debounceTime(250),
        distinctUntilChanged(),
        switchMap(q => {
          this.billSearchLoading = true;
          return this.api
            .get<PaginatedList<SaleListItem>>('/sales', {
              search: q?.trim() || undefined,
              pageNumber: 1,
              pageSize: 25
            })
            .pipe(
              catchError(() => of({ data: { items: [] as SaleListItem[] } })),
              finalize(() => (this.billSearchLoading = false))
            );
        }),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: res => (this.billSearchResults = res.data?.items ?? []),
        error: () => (this.billSearchResults = [])
      });
  }

  async toolbarPrevious(): Promise<void> {
    await this.ensureSaleNavList();
    if (!this.sales.length) {
      this.errorMessage = 'No saved bills to open.';
      return;
    }
    const idx = this.editingSaleId ? this.sales.findIndex(s => s.saleId === this.editingSaleId) : -1;
    const target = idx < 0 ? 0 : idx + 1;
    if (target >= this.sales.length) {
      this.message = 'This is the last bill.';
      return;
    }
    if (!(await this.confirmLeaveSaleForm())) return;
    this.navStep = 1;
    this.openEditById(this.sales[target].saleId, true);
  }

  async toolbarNext(): Promise<void> {
    await this.ensureSaleNavList();
    if (!this.editingSaleId) {
      this.message = 'Save or open a bill first.';
      return;
    }
    const idx = this.sales.findIndex(s => s.saleId === this.editingSaleId);
    if (idx <= 0) {
      this.message = 'This is the newest bill.';
      return;
    }
    if (!(await this.confirmLeaveSaleForm())) return;
    this.navStep = -1;
    this.openEditById(this.sales[idx - 1].saleId, true);
  }

  toolbarPrint(): void {
    if (this.editingSaleId) {
      this.printSaleById(this.editingSaleId);
      return;
    }
    void this.dialogs.alert('Save the sale first, then print.', { title: 'Print' });
  }

  toolbarSave(): void {
    this.requestSave();
  }

  async toolbarDeleteBill(): Promise<void> {
    if (this.saving || this.navLoading || this.deleting) return;
    if (!this.editingSaleId) {
      await this.toolbarClear();
      return;
    }
    if (!(await this.dialogs.confirm(
      `Delete bill ${this.editingSaleNumber || ''}? Stock from this bill will be returned.`,
      { title: 'Delete Bill', severity: 'danger', confirmLabel: 'Delete' }
    ))) return;

    this.deleting = true;
    this.errorMessage = '';
    this.api
      .delete<number>(`/sales/${this.editingSaleId}`)
      .pipe(finalize(() => (this.deleting = false)))
      .subscribe({
        next: () => {
          this.sales = this.sales.filter(s => s.saleId !== this.editingSaleId);
          void this.resetToNewBill('Bill deleted.');
        },
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Could not delete this bill.'))
      });
  }

  async toolbarClear(): Promise<void> {
    await this.clearAll(true);
  }

  private async confirmLeaveSaleForm(): Promise<boolean> {
    if (this.saving || this.showSaveConfirm || this.navLoading) return false;
    if (this.editingSaleId) return true;
    if (this.filledLineIndices.length === 0 && !this.hasDraftContent()) return true;
    return this.dialogs.confirm('Leave this sale form? Unsaved lines will be lost.', {
      title: 'Open another bill',
      severity: 'warning',
      confirmLabel: 'Leave'
    });
  }

  private ensureSaleNavList(force = false): Promise<void> {
    if (!force && this.sales.length > 0) return Promise.resolve();
    return new Promise(resolve => {
      this.api
        .get<PaginatedList<SaleListItem>>('/sales', { pageNumber: 1, pageSize: 50 })
        .subscribe({
          next: res => {
            this.sales = res.data?.items ?? [];
            resolve();
          },
          error: () => resolve()
        });
    });
  }

  shareViewDigital(): void {
    if (!this.viewId) return;
    this.message = '';
    this.errorMessage = '';
    this.openDigitalReceiptPreview(this.viewId);
  }

  closeReceiptPreview(): void {
    this.showReceiptPreview = false;
    this.receiptPreviewLoading = false;
    this.receiptPreviewSafeHtml = null;
    this.pendingReceiptAutoPrint = false;
  }

  printReceiptPreview(): void {
    const frame = this.receiptPreviewFrame?.nativeElement;
    const win = frame?.contentWindow;
    if (!win || !frame?.contentDocument?.body) return;
    win.focus();
    win.print();
  }

  onReceiptPreviewLoad(): void {
    if (!this.pendingReceiptAutoPrint) return;
    this.pendingReceiptAutoPrint = false;
    setTimeout(() => this.printReceiptPreview(), 150);
  }

  private openReceiptPreview(saleId: number, options?: { autoPrint?: boolean }): void {
    this.pendingReceiptAutoPrint = options?.autoPrint ?? false;
    this.receiptPreviewLoading = true;
    this.showReceiptPreview = true;
    this.receiptPreviewSafeHtml = null;
    this.errorMessage = '';

    this.saleReceipt
      .fetchReceiptHtml(saleId)
      .pipe(finalize(() => (this.receiptPreviewLoading = false)))
      .subscribe({
        next: html => {
          if (!html) {
            this.showReceiptPreview = false;
            this.pendingReceiptAutoPrint = false;
            this.errorMessage = 'Could not load receipt preview.';
            return;
          }
          this.receiptPreviewSafeHtml = this.sanitizer.bypassSecurityTrustHtml(html);
        },
        error: err => {
          this.showReceiptPreview = false;
          this.pendingReceiptAutoPrint = false;
          this.errorMessage = getApiErrorMessage(err, 'Could not load receipt preview.');
        }
      });
  }

  private printReceiptInBrowser(saleId: number, onDone?: () => void): void {
    this.saleReceipt.fetchReceiptHtml(saleId).subscribe({
      next: html => {
        if (!html) {
          this.errorMessage = 'Could not load receipt for printing.';
          onDone?.();
          return;
        }

        const iframe = document.createElement('iframe');
        iframe.setAttribute('title', 'Receipt print');
        iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
        document.body.appendChild(iframe);

        const win = iframe.contentWindow;
        const doc = win?.document;
        if (!doc) {
          iframe.remove();
          this.errorMessage = 'Could not open print window.';
          onDone?.();
          return;
        }

        doc.open();
        doc.write(html);
        doc.close();

        const cleanup = () => setTimeout(() => iframe.remove(), 1000);
        const triggerPrint = () => {
          setTimeout(() => {
            win?.focus();
            win?.print();
            cleanup();
            onDone?.();
          }, 200);
        };

        if (doc.readyState === 'complete') {
          triggerPrint();
        } else {
          iframe.onload = triggerPrint;
        }
      },
      error: err => {
        this.errorMessage = getApiErrorMessage(err, 'Could not load receipt for printing.');
        onDone?.();
      }
    });
  }

  paymentStatusLabel(status: number): string {
    return txnPaymentStatusLabel(status);
  }

  salePaymentStatus(sale: SaleListItem): number {
    return resolveTxnPaymentStatus(sale.paidAmount, sale.balanceAmount, sale.grandTotal);
  }

  customerDisplay(name: string | null | undefined): string {
    return name?.trim() || 'Walk-in';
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
    this.errorMessage = '';
    this.api
      .get<PaginatedList<SaleListItem>>('/sales', this.pagination.queryParams({ search: this.search }))
      .pipe(finalize(() => (this.loading = false)))
      .subscribe({
        next: res => {
          this.sales = res.data?.items ?? [];
          this.pagination.applyResponse(res.data);
        },
        error: () => (this.errorMessage = 'Cannot load sales. Is the API running?')
      });
  }

  loadProducts(): void {
    this.ensureProductsLoaded(true);
  }

  /** Small catalog for POS — never dump thousands of rows over the LAN. */
  private ensureProductsLoaded(force = false): void {
    if (!force && (this.products.length > 0 || this.productsLoading)) return;
    this.reloadProductBrowse();
  }

  /** Force-load first browse page (ignores prior search result list). */
  private reloadProductBrowse(): void {
    this.productsLoading = true;
    this.api
      .get<PaginatedList<Record<string, unknown>>>('/products', {
        pageSize: ListPagination.pickerBrowsePageSize
      })
      .pipe(finalize(() => (this.productsLoading = false)))
      .subscribe({
        next: res => {
          this.setProducts(
            (res.data?.items ?? [])
              .map(item => this.mapProduct(item))
              .filter((p): p is ProductOption => p !== null)
          );
          if (this.productPickerOpen) {
            this.highlightedProductIndex = this.products.length > 0 ? 0 : -1;
            this.scheduleLineProductPickerPosition();
          }
        }
      });
  }

  private bindProductTypeahead(): void {
    this.productQuery$
      .pipe(
        debounceTime(200),
        distinctUntilChanged(),
        switchMap(q => {
          this.productsLoading = true;
          return this.api
            .get<PaginatedList<Record<string, unknown>>>('/products', {
              ...(q ? { search: q, searchMode: this.productSearchMode } : {}),
              pageSize: q ? ListPagination.pickerSearchPageSize : ListPagination.pickerBrowsePageSize
            })
            .pipe(finalize(() => (this.productsLoading = false)));
        }),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: res => {
          this.setProducts(
            (res.data?.items ?? [])
              .map(item => this.mapProduct(item))
              .filter((p): p is ProductOption => p !== null)
          );
          this.highlightedProductIndex = this.pickerProducts.length > 0 ? 0 : -1;
          this.scheduleLineProductPickerPosition();
          this.refreshStockWarning();
        }
      });
  }

  loadLookups(): void {
    this.loadingLookups = true;
    this.lookupsService
      .getLookups()
      .pipe(finalize(() => (this.loadingLookups = false)))
      .subscribe({
        next: data => {
          if (!data) return;
          this.customers = this.normalize(data.customers);
          this.locations = this.normalize(data.locations);
          this.paymentMethods = (data.paymentMethods ?? [])
            .filter(pm => !pm.isCredit)
            .map(pm => ({ id: pm.id, name: pm.name, isCash: pm.isCash, isCredit: pm.isCredit }));

          const defaultLoc = this.defaultLocationId ?? (this.locations.length === 1 ? this.locations[0].id : null);
          if (defaultLoc && !this.form.get('locationId')?.value) {
            this.form.patchValue({ locationId: defaultLoc });
          }
          this.rebuildSelectOptions();
          this.cdr.detectChanges();
        },
        error: () => this.loadCustomersFallback()
      });
  }

  private loadCustomersFallback(): void {
    this.api
      .get<PaginatedList<{ customerId: number; customerName: string }>>('/customers', {
        pageSize: ListPagination.masterLookupPageSize
      })
      .subscribe({
        next: res => {
          this.customers = (res.data?.items ?? []).map(c => ({ id: c.customerId, name: c.customerName }));
          this.rebuildSelectOptions();
          this.cdr.detectChanges();
        }
      });
  }

  private normalize(
    items: Array<{ id?: number; name?: string; Id?: number; Name?: string }> | undefined
  ): NamedOption[] {
    return (items ?? [])
      .map(i => ({ id: Number(i.id ?? i.Id), name: String(i.name ?? i.Name ?? '').trim() }))
      .filter(i => i.id > 0 && i.name);
  }

  openCreate(): void {
    this.router.navigate(['/transactions/sales']);
  }

  openList(): void {
    this.router.navigate(['/transactions/sales'], { queryParams: { view: 'list' } });
  }

  showList(): void {
    this.viewId = null;
    this.viewDetail = null;
    this.editingSaleId = null;
    this.editingSaleNumber = '';
    this.editOriginalQtyByProduct.clear();
    this.editOriginalBalanceAmount = 0;
    this.editOriginalCustomerId = null;
    this.showForm = false;
    this.load();
    setTimeout(() => focusTxnSelector('.txn-list-search'), 0);
  }

  private openCreateForm(): void {
    const draft = this.txnHold.getActiveDraft<SaleHoldFormValue>('sale');
    if (draft) {
      this.applyDraft(draft);
    } else {
      this.resetCreateForm();
    }
    this.ensureSaleNavList();
    this.ensurePosFormReady();
  }

  private resetCreateForm(successMessage = ''): void {
    this.viewId = null;
    this.viewDetail = null;
    this.editingSaleId = null;
    this.editingSaleNumber = '';
    this.billLockedByReturn = false;
    this.navLoading = false;
    this.editOriginalQtyByProduct.clear();
    this.editOriginalBalanceAmount = 0;
    this.editOriginalCustomerId = null;
    this.showForm = true;
    this.showAdvanced = false;
    this.showSaveConfirm = false;
    this.activeLineIndex = null;
    this.paymentMode = 'cash';
    this.paymentMethodId = 1;
    this.partialPayAmount = 0;
    this.lastSyncedGrandTotal = 0;
    this.productSearch = '';
    this.productPickerOpen = false;
    this.highlightedProductIndex = -1;
    this.productBrowseOpen = false;
    this.taxManuallyEdited = false;
    this.message = successMessage;
    this.errorMessage = '';
    this.pendingCustomerName = null;
    this.form.reset({
      customerId: null,
      saleDate: todayIsoDate(),
      locationId: this.defaultLocationId ?? (this.locations.length === 1 ? this.locations[0].id : null),
      discountAmount: 0,
      taxAmount: 0,
      remarks: ''
    });
    this.lines.clear();
    this.lines.push(this.createLine());
    this.syncPaymentsFromMode();
    this.syncAutoTax();
    setTimeout(() => this.focusCustomerField(), 0);
  }

  startNew(): void {
    if (this.saving || this.showSaveConfirm) return;
    if (this.viewId) {
      this.router.navigate(['/transactions/sales']);
      return;
    }
    if (!this.editingSaleId && (this.filledLineIndices.length > 0 || this.hasDraftContent())) {
      this.pauseAndNew();
      return;
    }
    this.txnHold.clearActiveDraft('sale');
    this.resetCreateForm();
  }

  private applyDraft(draft: TxnHoldDraft<SaleHoldFormValue>): void {
    this.suppressDraftPersist = true;
    this.suppressReceivedSync = true;
    this.hydrateCancel$.next();

    const draftCopy = JSON.parse(JSON.stringify(draft)) as TxnHoldDraft<SaleHoldFormValue>;
    this.viewId = null;
    this.viewDetail = null;
    this.editingSaleId = null;
    this.editingSaleNumber = '';
    this.billLockedByReturn = false;
    this.navLoading = false;
    this.editOriginalQtyByProduct.clear();
    this.editOriginalBalanceAmount = 0;
    this.editOriginalCustomerId = null;
    this.showForm = true;
    this.showSaveConfirm = false;
    this.activeLineIndex = null;
    this.showAdvanced = draftCopy.showAdvanced;
    this.paymentMode = draftCopy.paymentMode;
    this.partialPayAmount = draftCopy.partialPayAmount;
    this.paymentMethodId = draftCopy.paymentMethodId || 1;
    this.taxManuallyEdited = draftCopy.taxManuallyEdited;
    this.productSearch = '';
    this.productPickerOpen = false;
    this.highlightedProductIndex = -1;
    this.productBrowseOpen = false;
    this.message = '';
    this.errorMessage = '';

    const fv = draftCopy.formValue;
    const restorableLines = (fv.lines ?? []).filter(
      l => !!l.productId && Number(l.productId) > 0 && Number(l.quantity) > 0
    );
    const hasCustomer = fv.customerId != null && Number(fv.customerId) > 0;
    this.pendingCustomerName = !hasCustomer && draftCopy.pendingPartyName?.trim()
      ? draftCopy.pendingPartyName.trim()
      : null;

    this.lines.clear();
    this.form.patchValue(
      {
        customerId: fv.customerId ?? null,
        saleDate: fv.saleDate || todayIsoDate(),
        locationId:
          fv.locationId ?? this.defaultLocationId ?? (this.locations.length === 1 ? this.locations[0].id : null),
        discountAmount: Number(fv.discountAmount || 0),
        taxAmount: Number(fv.taxAmount || 0),
        remarks: fv.remarks || ''
      },
      { emitEvent: false }
    );

    for (const line of restorableLines) {
      const productId = Number(line.productId);
      const existing = this.productCache.get(productId) ?? this.products.find(x => x.productId === productId);
      this.productCache.set(productId, {
        productId,
        productName: line.productName || existing?.productName || '',
        sku: line.sku || existing?.sku || '',
        sellingPrice: Number(line.unitPrice ?? existing?.sellingPrice ?? 0),
        currentStock: line.currentStock ?? existing?.currentStock ?? 0,
        shortKey: line.shortKey ?? existing?.shortKey,
        serialNo: line.serialNo ?? existing?.serialNo
      });
      this.lines.push(
        this.fb.group({
          productId: [productId],
          quantity: [Number(line.quantity), [Validators.min(0.0001)]],
          unitPrice: [Number(line.unitPrice ?? 0), [Validators.min(0)]]
        })
      );
    }
    this.ensureTrailingEmptyLine();
    this.suppressReceivedSync = false;
    this.syncPaymentsFromMode(true);
    if (!this.taxManuallyEdited) this.syncAutoTax();
    this.refreshStockWarning();
    this.hydrateDraftLineProducts();

    this.suppressDraftPersist = false;
    const payload = this.buildDraftPayload();
    if (payload) this.txnHold.saveActiveDraft(payload);
    this.cdr.detectChanges();
    setTimeout(() => this.focusCustomerField(), 0);
  }

  /** Reload name/stock for draft lines after Alt+P or page resume (catalog starts empty). */
  private hydrateDraftLineProducts(): void {
    const ids = [
      ...new Set(
        this.filledLineIndices
          .map(i => Number(this.lines.at(i).get('productId')?.value))
          .filter(id => id > 0)
      )
    ];
    if (!ids.length) return;

    forkJoin(
      ids.map(id =>
        this.api.get<Record<string, unknown>>(`/products/${id}`).pipe(
          map(res => this.mapProduct((res.data ?? {}) as Record<string, unknown>)),
          catchError(() => of(null))
        )
      )
    )
      .pipe(takeUntil(this.hydrateCancel$), takeUntil(this.destroy$))
      .subscribe({
        next: products => {
          for (const p of products) {
            if (!p) continue;
            this.rememberProduct(p);
            if (!this.products.some(x => x.productId === p.productId)) {
              this.products = [...this.products, p];
            } else {
              this.products = this.products.map(x => (x.productId === p.productId ? p : x));
            }
          }
          this.refreshStockWarning();
          this.cdr.markForCheck();
        }
      });
  }

  openView(item: SaleListItem): void {
    this.router.navigate(['/transactions/sales'], { queryParams: { id: item.saleId } });
  }

  openEdit(item: SaleListItem): void {
    this.router.navigate(['/transactions/sales'], { queryParams: { edit: item.saleId } });
  }

  openEditFromView(): void {
    if (!this.viewId) return;
    this.router.navigate(['/transactions/sales'], { queryParams: { edit: this.viewId } });
  }

  private openEditById(saleId: number, stayOnForm = false): void {
    this.viewId = null;
    this.viewDetail = null;
    if (!stayOnForm) {
      this.showForm = false;
    }
    this.editingSaleId = saleId;
    this.editingSaleNumber = '';
    this.billLockedByReturn = false;
    this.loadingDetail = true;
    this.navLoading = stayOnForm;
    this.errorMessage = '';
    this.message = stayOnForm ? 'Opening bill…' : '';

    this.api
      .get<Record<string, unknown>>(`/sales/${saleId}`)
      .pipe(finalize(() => {
        this.loadingDetail = false;
        this.navLoading = false;
      }))
      .subscribe({
        next: res => {
          const sale = res.data;
          if (!sale) {
            this.errorMessage = 'Sale not found.';
            this.editingSaleId = null;
            this.message = '';
            if (!stayOnForm) this.openList();
            return;
          }

          const lines = (sale['lines'] as Array<Record<string, unknown>> | undefined) ?? [];
          const hasReturns = lines.some(l => Number(l['returnedQuantity'] ?? l['ReturnedQuantity'] ?? 0) > 0);
          if (hasReturns) {
            if (stayOnForm) {
              const idx = this.sales.findIndex(s => s.saleId === saleId);
              const nextIdx = idx + this.navStep;
              if (idx >= 0 && nextIdx >= 0 && nextIdx < this.sales.length) {
                this.openEditById(this.sales[nextIdx].saleId, true);
                return;
              }
              this.message = 'No more bills to edit.';
              return;
            }
            this.editingSaleId = null;
            this.message = '';
            void this.dialogs.alert(
              'This sale has returns, so it cannot be edited. Use Sale Return instead.',
              { title: 'Cannot edit sale', severity: 'warning' }
            );
            this.openList();
            return;
          }

          this.showForm = true;
          this.applySaleToForm(sale);
          this.billLockedByReturn = false;
          this.message = this.editingSaleNumber ? `Editing ${this.editingSaleNumber}` : '';
        },
        error: err => {
          this.editingSaleId = null;
          this.message = '';
          this.errorMessage = getApiErrorMessage(err, 'Could not load sale for edit.');
          if (!stayOnForm) this.openList();
        }
      });
  }

  private applySaleToForm(sale: Record<string, unknown>): void {
    this.suppressReceivedSync = true;
    this.editingSaleId = Number(sale['saleId'] ?? this.editingSaleId);
    this.editingSaleNumber = String(sale['saleNumber'] ?? '');
    this.editOriginalQtyByProduct.clear();
    this.showAdvanced = false;
    this.showSaveConfirm = false;
    this.activeLineIndex = null;
    this.productSearch = '';
    this.productPickerOpen = false;
    this.taxManuallyEdited = Number(sale['taxAmount'] ?? 0) > 0;
    this.pendingCustomerName = null;

    const saleDateRaw = String(sale['saleDate'] ?? '');
    const saleDate = saleDateRaw.includes('T') ? saleDateRaw.slice(0, 10) : saleDateRaw.slice(0, 10) || todayIsoDate();
    const customerId = sale['customerId'] != null ? Number(sale['customerId']) : null;

    this.form.patchValue(
      {
        customerId,
        saleDate,
        locationId: Number(sale['locationId'] ?? this.defaultLocationId),
        discountAmount: Number(sale['discountAmount'] ?? 0),
        taxAmount: Number(sale['taxAmount'] ?? 0),
        remarks: String(sale['remarks'] ?? '')
      },
      { emitEvent: false }
    );

    const rawLines = (sale['lines'] as Array<Record<string, unknown>> | undefined) ?? [];
    const payments = (sale['payments'] as Array<Record<string, unknown>> | undefined) ?? [];

    const lineGroups = rawLines.map(l => {
      const productId = Number(l['productId'] ?? l['ProductId'] ?? 0);
      const productName = String(l['productName'] ?? l['ProductName'] ?? '');
      const sku = String(l['sku'] ?? l['Sku'] ?? '');
      const qty = Number(l['quantity'] ?? l['Quantity'] ?? 0);
      const unitPrice = Number(l['unitPrice'] ?? l['UnitPrice'] ?? 0);
      if (productId > 0) {
        const existing = this.productCache.get(productId) ?? this.products.find(x => x.productId === productId);
        this.productCache.set(productId, {
          productId,
          productName: productName || existing?.productName || '',
          sku: sku || existing?.sku || '',
          sellingPrice: unitPrice,
          currentStock: existing?.currentStock ?? 0,
          shortKey: existing?.shortKey,
          serialNo: existing?.serialNo
        });
        this.editOriginalQtyByProduct.set(
          productId,
          (this.editOriginalQtyByProduct.get(productId) ?? 0) + qty
        );
      }
      return this.fb.group({
        productId: [productId > 0 ? productId : null],
        quantity: [qty > 0 ? qty : 1, [Validators.min(0.0001)]],
        unitPrice: [Number.isFinite(unitPrice) ? unitPrice : 0, [Validators.min(0)]]
      });
    });
    lineGroups.push(this.createLine());
    this.form.setControl('lines', this.fb.array(lineGroups));

    const paid = Number(sale['paidAmount'] ?? 0);
    const cashReceived = Number(sale['cashReceivedAmount'] ?? 0);
    const balance = Number(sale['balanceAmount'] ?? 0);
    this.editOriginalBalanceAmount = Math.max(0, balance);
    this.editOriginalCustomerId = customerId != null && customerId > 0 ? customerId : null;
    this.partialPayAmount = cashReceived > 0 ? cashReceived : paid;
    if (this.partialPayAmount <= 0.009) this.paymentMode = 'credit';
    else if (balance > 0.009) this.paymentMode = 'partial';
    else this.paymentMode = 'cash';
    if (payments.length) {
      this.paymentMethodId = Number(payments[0]['paymentMethodId'] ?? payments[0]['PaymentMethodId'] ?? 1);
    }

    this.suppressReceivedSync = false;
    this.syncPaymentsFromMode(true);
    this.refreshStockWarning();
    this.loadSelectedCustomerBalance(customerId);
    this.hydrateCancel$.next();
    this.hydrateDraftLineProducts();
    this.cdr.detectChanges();
    setTimeout(() => {
      if (this.editingSaleId) this.focusProductSearch();
      else this.focusCustomerField();
    }, 0);
  }

  cancel(): void {
    if (this.editingSaleId) {
      // Do not pause an edit as a new-sale draft.
      this.showForm = false;
      this.editingSaleId = null;
      this.editingSaleNumber = '';
      this.editOriginalQtyByProduct.clear();
      this.editOriginalBalanceAmount = 0;
      this.editOriginalCustomerId = null;
      this.openList();
      return;
    }
    this.persistActiveDraft();
    this.openList();
  }

  closeView(): void {
    const params = this.route.snapshot.queryParams;
    const from = params['from'];
    if (typeof from === 'string' && from.startsWith('reports')) {
      this.router.navigate([`/${from}`]);
      return;
    }
    if (params['from'] === 'sale-returns') {
      const returnId = Number(params['returnId']);
      this.router.navigate(['/transactions/sale-returns'], {
        queryParams: returnId > 0 ? { id: returnId } : { view: 'list' }
      });
      return;
    }
    this.openList();
  }

  async clearAll(fromToolbar = false): Promise<void> {
    if (this.saving || this.showSaveConfirm) return;
    if (
      this.filledLineIndices.length > 0 ||
      this.hasDraftContent() ||
      this.editingSaleId
    ) {
      const ok = await this.dialogs.confirm(
        fromToolbar
          ? 'Clear this screen and start a new bill?'
          : 'Clear this sale form? All entered lines will be removed.',
        {
          title: 'Clear',
          severity: 'warning',
          confirmLabel: 'Clear'
        }
      );
      if (!ok) return;
    }
    await this.resetToNewBill();
  }

  private async resetToNewBill(successMessage = 'Ready for a new bill.'): Promise<void> {
    this.txnHold.clearActiveDraft('sale');
    this.editingSaleId = null;
    this.editingSaleNumber = '';
    this.editOriginalQtyByProduct.clear();
    this.editOriginalBalanceAmount = 0;
    this.editOriginalCustomerId = null;
    this.showBillSearch = false;
    this.selectedCustomerBalance = null;
    await this.router.navigate(['/transactions/sales'], { replaceUrl: true, queryParams: {} });
    this.resetCreateForm();
    this.ensureProductsLoaded(true);
    this.ensureSaleNavList(true);
    this.message = successMessage;
  }

  private startNewFormAfterSave(savedMessage: string): void {
    this.txnHold.clearActiveDraft('sale');
    this.router.navigate(['/transactions/sales'], { replaceUrl: true });
    this.resetCreateForm(savedMessage);
    this.ensureSaleNavList(true);
  }

  private buildPayments(): Array<{
    paymentMethodId: number;
    accountId: null;
    amount: number;
    referenceNumber: null;
  }> {
    const amount = this.paidTotal;
    if (amount <= 0) return [];
    return [
      {
        paymentMethodId: this.paymentMethodId,
        accountId: null,
        amount,
        referenceNumber: null
      }
    ];
  }

  get saveConfirmPartyLabel(): string {
    const id = this.form.get('customerId')?.value;
    const name = this.pendingCustomerName?.trim()
      || (id ? this.customers.find(c => c.id === Number(id))?.name : null);
    return `Customer: ${this.customerDisplay(name)}`;
  }

  get saveConfirmPaymentSummary(): string {
    if (this.paymentMode === 'credit') return 'On credit';
    const pm = this.paymentMethods.find(p => p.id === this.paymentMethodId)?.name;
    const method = pm ? ` · ${pm}` : '';
    if (this.paymentMode === 'partial') {
      return `Partial · ${this.paidTotal.toFixed(2)} now${method}`;
    }
    if (this.changeDue > 0) {
      return `Cash · ${this.paidTotal.toFixed(2)} · Change ${this.changeDue.toFixed(2)}${method}`;
    }
    return `Cash · ${this.paidTotal.toFixed(2)}${method}`;
  }

  requestSave(event?: Event): void {
    event?.preventDefault();
    if (this.saving || this.showSaveConfirm) return;
    if (!this.canSaveSale) {
      if (this.hasInsufficientStock) {
        this.refreshStockWarning();
      }
      return;
    }
    if (!this.validateForSave()) return;
    if (!this.showSaveConfirmModal) {
      this.performSave('print');
      return;
    }
    this.showSaveConfirm = true;
  }

  cancelSaveConfirm(): void {
    if (this.saving) return;
    this.showSaveConfirm = false;
  }

  confirmSave(mode: TxnSaveConfirmMode): void {
    if (this.saving) return;
    this.performSave(mode || 'none');
  }

  save(): void {
    this.requestSave();
  }

  private validateForSave(): boolean {
    const v = this.form.getRawValue();
    const locationId = this.resolveLocationId(v.locationId);
    if (!locationId) {
      this.errorMessage = 'No store location is available. Add a location in Setup first.';
      return false;
    }
    if (!v.locationId) {
      this.form.patchValue({ locationId }, { emitEvent: false });
    }

    // Keep received aligned to total before balance/customer checks.
    this.syncPaymentsFromMode();

    if (this.balanceTotal > 0 && !v.customerId && !this.pendingCustomerName?.trim()) {
      // Use dialog directly (not errorMessage/ui-alert) so we control focus after OK/Enter.
      void this.dialogs
        .alert('Select a customer when there is a balance due.', {
          title: 'Customer required',
          severity: 'warning'
        })
        .then(() => this.focusCustomerField());
      return false;
    }

    if (this.paymentMode === 'partial' && this.amountReceived > this.grandTotal) {
      this.errorMessage = 'Partial payment cannot be more than the total.';
      return false;
    }

    const lines = (v.lines as Array<Record<string, unknown>>)
      .map(l => ({
        productId: Number(l['productId']),
        quantity: Number(l['quantity'])
      }))
      .filter(l => l.productId > 0 && l.quantity > 0);

    if (lines.length === 0) {
      this.errorMessage = 'Add at least one product with quantity.';
      return false;
    }

    if (this.grandTotal <= 0) {
      this.errorMessage = 'Sale total must be greater than zero.';
      return false;
    }

    if (this.hasInsufficientStock) {
      this.refreshStockWarning();
      return false;
    }

    this.errorMessage = '';
    return true;
  }

  private finishAfterSave(saleId: number, mode: TxnSaveConfirmMode, baseMessage: string): void {
    if (!(saleId > 0) || mode === 'none') {
      this.startNewFormAfterSave(baseMessage);
      return;
    }

    if (mode === 'digital') {
      // PDF preview is the only feedback — no success dialog (avoids double modals).
      this.startNewFormAfterSave('');
      this.openDigitalReceiptPreview(saleId);
      return;
    }

    // Ready for the next sale immediately — thermal print continues in the background.
    this.startNewFormAfterSave('');

    this.saleReceipt.printSaleReceipt(saleId).subscribe({
      next: result => {
        if (result.printed) {
          this.message = `${baseMessage} Receipt printed.`;
          return;
        }

        this.message = baseMessage;
        this.errorMessage = result.message || 'Printer unavailable. Set the thermal printer in Settings → Receipt.';
      },
      error: err => {
        this.message = baseMessage;
        this.errorMessage = getApiErrorMessage(err, 'Print failed.');
      }
    });
  }

  /** Build PDF and show preview modal — user can then Share / Download. */
  openDigitalReceiptPreview(saleId: number): void {
    this.closePdfReceiptPreview();
    this.pdfReceiptLoading = true;
    this.showPdfReceiptPreview = true;
    this.cdr.detectChanges();

    this.api
      .get<Record<string, unknown>>(`/sales/${saleId}`)
      .pipe(
        switchMap(saleRes => {
          const sale = saleRes.data;
          if (!sale) throw new Error('Sale not found.');
          return this.api.get<PdfCompanyInfo>('/settings/company').pipe(
            map(companyRes => ({ sale, company: companyRes.data ?? { companyName: 'Shop' } })),
            switchMap(ctx =>
              this.api.get<Array<{ settingKey: string; settingValue: string }>>('/settings/app-settings').pipe(
                map(settingsRes => {
                  const footer =
                    (settingsRes.data ?? []).find(s => s.settingKey === 'InvoiceFooter')?.settingValue ??
                    'Thank you for your business!';
                  return { ...ctx, footer };
                })
              )
            )
          );
        })
      )
      .subscribe({
        next: async ({ sale, company, footer }) => {
          try {
            const lines = (sale['lines'] as Array<Record<string, unknown>> | undefined) ?? [];
            const payments = (sale['payments'] as Array<Record<string, unknown>> | undefined) ?? [];
            const saleDateRaw = String(sale['saleDate'] ?? '');
            const saleDate = saleDateRaw ? formatAppDateTime(saleDateRaw) : todayIsoDate();
            const saleNumber = String(sale['saleNumber'] ?? saleId);

            const blob = await this.pdfDocument.buildSaleReceiptPdf(
              {
                companyName: String(company.companyName || 'Shop'),
                tradeName: company.tradeName,
                address: company.address,
                city: company.city,
                phone: company.phone,
                email: company.email,
                currencyCode: company.currencyCode || 'PKR'
              },
              {
                saleNumber,
                saleDate,
                customerName: String(sale['customerName'] ?? 'Walk-in'),
                paymentLabel: payments.length
                  ? String(payments[0]['paymentMethodName'] ?? payments[0]['PaymentMethodName'] ?? '')
                  : null,
                subTotal: Number(sale['subTotal'] ?? 0),
                discountAmount: Number(sale['discountAmount'] ?? 0),
                taxAmount: Number(sale['taxAmount'] ?? 0),
                grandTotal: Number(sale['grandTotal'] ?? 0),
                paidAmount: Number(sale['paidAmount'] ?? 0),
                balanceAmount: Number(sale['balanceAmount'] ?? 0),
                footer,
                documentTitle: this.clientProfile.isDistributorBill() ? 'SALE BILL' : 'INVOICE',
                partyHeading: this.clientProfile.isDistributorBill() ? 'CUSTOMER' : 'BILL TO',
                rateHeader: 'RATE',
                lines: lines.map(l => ({
                  productName: String(l['productName'] ?? l['ProductName'] ?? 'Item'),
                  quantity: Number(l['quantity'] ?? l['Quantity'] ?? 0),
                  unitPrice: Number(l['unitPrice'] ?? l['UnitPrice'] ?? 0),
                  lineTotal: Number(l['lineTotal'] ?? l['LineTotal'] ?? 0)
                }))
              }
            );

            this.pdfReceiptFilename = `Receipt-${saleNumber}.pdf`;
            this.pdfReceiptShareText = `Receipt ${saleNumber} — Total ${Number(sale['grandTotal'] ?? 0).toFixed(2)}`;
            this.pdfReceiptBlob = blob;
            this.pdfReceiptObjectUrl = URL.createObjectURL(blob);
            this.pdfReceiptUrl = this.sanitizer.bypassSecurityTrustResourceUrl(this.pdfReceiptObjectUrl);
          } catch {
            this.showPdfReceiptPreview = false;
            this.errorMessage = 'Could not create PDF receipt.';
          } finally {
            this.pdfReceiptLoading = false;
            this.cdr.detectChanges();
          }
        },
        error: err => {
          this.showPdfReceiptPreview = false;
          this.pdfReceiptLoading = false;
          this.errorMessage = getApiErrorMessage(err, 'Could not prepare digital receipt.');
          this.cdr.detectChanges();
        }
      });
  }

  closePdfReceiptPreview(): void {
    if (this.pdfReceiptObjectUrl) {
      URL.revokeObjectURL(this.pdfReceiptObjectUrl);
    }
    this.showPdfReceiptPreview = false;
    this.pdfReceiptLoading = false;
    this.pdfReceiptUrl = null;
    this.pdfReceiptObjectUrl = null;
    this.pdfReceiptBlob = null;
    this.pdfReceiptFilename = '';
    this.pdfReceiptShareText = '';
    this.pdfReceiptSharing = false;
  }

  downloadPdfReceipt(): void {
    if (!this.pdfReceiptBlob) return;
    this.pdfShare.downloadPdf(this.pdfReceiptBlob, this.pdfReceiptFilename || 'Receipt.pdf');
  }

  async sharePdfReceipt(): Promise<void> {
    if (!this.pdfReceiptBlob || this.pdfReceiptSharing) return;
    this.pdfReceiptSharing = true;
    this.cdr.markForCheck();
    try {
      await this.pdfShare.sharePdf(
        this.pdfReceiptBlob,
        this.pdfReceiptFilename || 'Receipt.pdf',
        this.pdfReceiptShareText || 'Sale receipt'
      );
      // No success toast — preview stays open so user can share again or close.
    } catch {
      this.errorMessage = 'Could not share PDF.';
    } finally {
      this.pdfReceiptSharing = false;
      this.cdr.detectChanges();
    }
  }

  private performSave(mode: TxnSaveConfirmMode = 'none'): void {
    if (this.saving) return;

    const v = this.form.getRawValue();
    const lines = (v.lines as Array<Record<string, unknown>>)
      .map(l => ({
        productId: Number(l['productId']),
        quantity: Number(l['quantity']),
        unitPrice: Number(l['unitPrice']),
        discountAmount: 0,
        taxAmount: 0
      }))
      .filter(l => l.productId > 0 && l.quantity > 0);

    this.saving = true;
    // Do not set this.message for print/digital progress — app-ui-alert opens a modal dialog.
    this.message = '';
    this.errorMessage = '';
    const editingId = this.editingSaleId;

    const pendingName = this.pendingCustomerName?.trim() || '';
    const resolveCustomerId$ = pendingName
      ? this.api.post<number>('/sales/quick-customer', { name: pendingName, phone: null }).pipe(
          map(res => Number(res.data))
        )
      : of(v.customerId ? Number(v.customerId) : null);

    resolveCustomerId$
      .pipe(
        switchMap(customerId => {
          if (pendingName && customerId) {
            this.lookupsService.invalidate();
            this.customers = [...this.customers, { id: customerId, name: pendingName }].sort((a, b) =>
              a.name.localeCompare(b.name)
            );
            this.rebuildSelectOptions();
            this.pendingCustomerName = null;
          }

          const body = {
            saleId: editingId ?? 0,
            customerId,
            saleDate: v.saleDate,
            locationId: this.resolveLocationId(v.locationId)!,
            discountAmount: Number(v.discountAmount || 0),
            taxAmount: Number(v.taxAmount || 0),
            remarks: v.remarks || null,
            lines,
            payments: this.buildPayments(),
            cashReceivedAmount: this.paymentMode !== 'credit' && this.amountReceived > 0
              ? this.amountReceived
              : null
          };

          if (editingId) {
            return this.api.put<number>(`/sales/${editingId}`, body);
          }
          return this.api.post<number>('/sales', body);
        }),
        finalize(() => (this.saving = false))
      )
      .subscribe({
        next: res => {
          this.showSaveConfirm = false;
          this.saveWithPrint = false;
          const saleId = Number(res.data);
          if (editingId) {
            this.applyNetSoldStock(this.editOriginalQtyByProduct, lines);
          } else {
            this.applySoldStock(lines);
          }
          this.finishAfterSave(
            saleId,
            mode,
            editingId ? 'Sale updated successfully.' : 'Sale saved successfully.'
          );
        },
        error: err => {
          this.showSaveConfirm = false;
          this.saveWithPrint = false;
          this.errorMessage = getApiErrorMessage(err, editingId ? 'Update failed.' : 'Save failed.');
        }
      });
  }

  /** Prefer selected location; otherwise default settings / only location. */
  private resolveLocationId(selected: unknown): number | null {
    const picked = Number(selected);
    if (picked > 0) return picked;
    if (this.defaultLocationId && this.defaultLocationId > 0) return this.defaultLocationId;
    if (this.locations.length === 1) return this.locations[0].id;
    if (this.locations.length > 0) return this.locations[0].id;
    return null;
  }

  /** Update POS product cache after a successful sale (prevents stale Avl / stock checks). */
  private applySoldStock(lines: Array<{ productId: number; quantity: number }>): void {
    const sold = new Map<number, number>();
    for (const line of lines) {
      sold.set(line.productId, (sold.get(line.productId) ?? 0) + Number(line.quantity || 0));
    }
    this.applyStockDelta(sold);
  }

  /** After edit: stock change is (new qty − original qty) per product. */
  private applyNetSoldStock(
    previousQty: Map<number, number>,
    newLines: Array<{ productId: number; quantity: number }>
  ): void {
    const net = new Map<number, number>();
    for (const [id, qty] of previousQty) {
      net.set(id, -(qty || 0));
    }
    for (const line of newLines) {
      net.set(line.productId, (net.get(line.productId) ?? 0) + Number(line.quantity || 0));
    }
    this.applyStockDelta(net);
  }

  /** Positive delta = stock decreases; negative = stock increases. */
  private applyStockDelta(deltaByProduct: Map<number, number>): void {
    if (!deltaByProduct.size) return;

    this.products = this.products.map(p => {
      const d = deltaByProduct.get(p.productId);
      if (!d) return p;
      return {
        ...p,
        currentStock: Math.max(0, Number(p.currentStock || 0) - d)
      };
    });

    for (const [productId, d] of deltaByProduct) {
      if (!d) continue;
      const cached = this.productCache.get(productId);
      if (!cached) continue;
      this.productCache.set(productId, {
        ...cached,
        currentStock: Math.max(0, Number(cached.currentStock || 0) - d)
      });
    }
  }
}
