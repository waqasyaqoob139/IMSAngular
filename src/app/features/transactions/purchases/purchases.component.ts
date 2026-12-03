import { ChangeDetectorRef, Component, ElementRef, HostListener, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { formatMoneyInput, parseMoneyInput } from '../../../shared/utils/money-format';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { FormArray, FormBuilder, Validators } from '@angular/forms';
import { ActivatedRoute, NavigationEnd, Router } from '@angular/router';
import {
  finalize,
  switchMap,
  of,
  map,
  from,
  Subject,
  debounceTime,
  distinctUntilChanged,
  takeUntil,
  forkJoin,
  catchError,
  filter,
  firstValueFrom
} from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { UiDialogService } from '../../../core/services/ui-dialog.service';
import {
  PurchaseHoldFormValue,
  TxnHoldDraft,
  TxnHoldService
} from '../../../core/services/txn-hold.service';
import { LookupsService } from '../../../core/services/lookups.service';
import { ClientProfileService } from '../../../core/services/client-profile.service';
import { CompanyBrandingService } from '../../../core/services/company-branding.service';
import { PdfDocumentService, PdfCompanyInfo } from '../../../core/services/pdf-document.service';
import { PdfShareService, whatsAppSendUrl } from '../../../core/services/pdf-share.service';
import { getApiErrorMessage, PaginatedList } from '../../../core/models/api.models';
import {
  adjacentPaymentMode,
  buildProductShortKeyMap,
  focusLastLineField,
  focusLineField,
  focusInputWhenReady,
  focusLineQuantity,
  focusNextHeaderField,
  focusTxnElement,
  focusTxnSelector,
  isTextEntryTarget,
  isNumpadKeyEvent,
  normalizeProductShortKey,
  PURCHASE_HEADER_FOCUS_KEYS,
  TxnPaymentMode
} from '../../../core/utils/txn-keyboard';
import { mapNamedOptions, SearchableSelectOption } from '../../../shared/components/searchable-select/searchable-select.models';
import { TxnBrowseProduct } from '../shared/txn-product-browse.component';
import { TxnSaveConfirmMode } from '../shared/txn-save-confirm.component';
import { TxnDaySummaryStat } from '../shared/txn-day-summary.component';
import { formatAppDate, formatAppDateTime, todayIsoDate } from '../../../core/utils/date-format';
import { ListPagination } from '../../../core/utils/list-pagination';
import { resolveTxnPaymentStatus, txnPaymentStatusLabel } from '../../../core/utils/txn-payment-status';
import {
  findExactSerialProduct,
  findImmediateEnterMatch,
  parseProductSearchMode,
  productSearchPlaceholder,
  ProductSearchMode,
  resolveProductBySearchMode
} from '../../../core/utils/product-search';

interface LastPurchaseRow {
  productId: number;
  productName: string;
  sku: string;
  boxCost: number;
  tradePrice: number;
  extraDiscount: number;
  retailPrice: number;
  packSize: number;
  packsPerBox: number;
  piecesPerPack: number;
  supplierName: string;
  invoiceDate: string;
  purchaseNumber: string;
}

interface PurchaseListItem {
  purchaseId: number;
  purchaseNumber: string;
  invoiceDate: string;
  supplierName: string;
  grandTotal: number;
  paidAmount: number;
  balanceAmount: number;
  paymentStatus: number;
  createdByUsername?: string | null;
}

interface ProductOption {
  productId: number;
  productName: string;
  sku: string;
  purchaseCost: number;
  sellingPrice?: number;
  piecesPerBox?: number;
  piecesPerPack?: number;
  packsPerBox?: number;
  currentStock: number;
  shortKey?: string | null;
  serialNo?: string | null;
}

interface NamedOption {
  id: number;
  name: string;
}

type PaymentMode = TxnPaymentMode;

type PurchaseLineField =
  | 'quantity'
  | 'unitCost'
  | 'packsPerBox'
  | 'piecesPerPack'
  | 'retailPrice'
  | 'lineTotalAmount';

@Component({
  selector: 'app-purchases',
  templateUrl: './purchases.component.html',
  styleUrl: './purchases.component.scss',
  standalone: false
})
export class PurchasesComponent implements OnInit, OnDestroy {
  purchases: PurchaseListItem[] = [];
  products: ProductOption[] = [];
  private readonly productCache = new Map<number, ProductOption>();
  suppliers: NamedOption[] = [];
  locations: NamedOption[] = [];
  paymentMethods: NamedOption[] = [];

  loading = false;
  saving = false;
  loadingLookups = false;
  loadingDetail = false;
  showForm = false;
  showAdvanced = false;
  showSaveConfirm = false;
  showBillSearch = false;
  billSearch = '';
  billSearchLoading = false;
  billSearchResults: PurchaseListItem[] = [];
  navLoading = false;
  deleting = false;
  selectedSupplierBalance: number | null = null;
  /** This bill's posted remaining — subtracted from supplier balance while editing. */
  private editOriginalBalanceAmount = 0;
  private editOriginalPaidAmount = 0;
  private editOriginalGrandTotal = 0;
  private editOriginalSupplierId: number | null = null;
  private readonly billSearch$ = new Subject<string>();
  showLastPurchaseCatalog = false;
  lastPurchaseSearch = '';
  lastPurchaseLoading = false;
  lastPurchaseRows: LastPurchaseRow[] = [];
  lastPurchaseTotal = 0;
  lastPurchasePage = 1;
  readonly lastPurchasePageSize = 50;
  private readonly lastPurchaseSearch$ = new Subject<string>();
  showDaySummary = false;
  daySummaryLoading = false;
  daySummaryError = '';
  daySummaryTitle = 'Day summary';
  daySummaryStats: TxnDaySummaryStat[] = [];
  activeLineIndex: number | null = null;
  viewId: number | null = null;
  viewDetail: Record<string, unknown> | null = null;
  /** When set, form is editing an existing posted purchase (reverse+repost on save). */
  editingPurchaseId: number | null = null;
  editingPurchaseNumber = '';
  private editingSupplierInvoiceNo: string | null = null;
  editingHadAttachment = false;
  editingExistingDocumentCount = 0;
  documentFiles: File[] = [];
  viewDocuments: { id: number; fileName: string; url: string; isImage: boolean }[] = [];
  loadingDocument = false;
  documentViewerOpen = false;
  documentViewerIsImage = false;
  documentViewerName = '';
  documentViewerUrl: string | null = null;
  documentViewerSafeUrl: SafeResourceUrl | null = null;

  /** Digital PDF purchase invoice preview. */
  showPdfReceiptPreview = false;
  pdfReceiptLoading = false;
  pdfReceiptError = '';
  pdfReceiptSharing = false;
  pdfReceiptUrl: SafeResourceUrl | null = null;
  private pdfReceiptObjectUrl: string | null = null;
  pdfReceiptBlob: Blob | null = null;
  pdfReceiptFilename = '';
  pdfReceiptShareText = '';
  private pdfReceiptAutoPrint = false;
  private readonly pdfPreviewCancel$ = new Subject<void>();
  private pdfPreviewSeq = 0;

  paymentMode: PaymentMode = 'cash';
  partialPayAmount = 0;
  private lastSyncedGrandTotal = 0;
  private suppressReceivedSync = false;
  productSearch = '';
  productPickerOpen = false;
  highlightedProductIndex = -1;
  private productPickerUsedKeyboard = false;
  creatingProduct = false;
  productBrowseOpen = false;
  lineProductPickerStyle: Record<string, string> = {};
  defaultTaxRate = 0;
  taxManuallyEdited = false;
  enableProductShortKeys = false;
  productSearchMode: ProductSearchMode = 'Both';
  /** All products with short keys — digits 0–9 must resolve even if not in the picker browse list. */
  private shortKeyCatalogMap: Record<string, number> = {};
  productsLoading = false;
  resolvingProductSearch = false;

  search = '';
  pagination = new ListPagination();
  message = '';
  errorMessage = '';
  pendingSupplierName: string | null = null;

  form;

  @ViewChild('lineProductSearchInput') lineProductSearchInputRef?: ElementRef<HTMLInputElement>;

  readonly paymentModes: readonly PaymentMode[] = ['credit', 'cash', 'partial'];
  private readonly destroy$ = new Subject<void>();
  private readonly hydrateCancel$ = new Subject<void>();
  private suppressDraftPersist = false;
  pausedPurchasesList: TxnHoldDraft<PurchaseHoldFormValue>[] = [];
  private readonly productQuery$ = new Subject<string>();
  private readonly supplierQuery$ = new Subject<string>();
  private _supplierSelectOptions: SearchableSelectOption[] = [];
  private _locationSelectOptions: SearchableSelectOption[] = [];
  private _paymentMethodSelectOptions: SearchableSelectOption[] = [];
  private lineKeySeq = 1;
  private readonly lineKeys = new WeakMap<object, number>();
  private readonly maxDocumentBytes = 5 * 1024 * 1024;
  private readonly allowedDocumentTypes = new Set([
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'application/pdf'
  ]);

  constructor(
    private api: ApiService,
    private fb: FormBuilder,
    private route: ActivatedRoute,
    private router: Router,
    private txnHold: TxnHoldService,
    private lookupsService: LookupsService,
    private clientProfile: ClientProfileService,
    private dialogs: UiDialogService,
    private pdfDocument: PdfDocumentService,
    private pdfShare: PdfShareService,
    private sanitizer: DomSanitizer,
    private cdr: ChangeDetectorRef,
    private branding: CompanyBrandingService
  ) {
    this.form = this.fb.group({
      supplierId: [null as number | null],
      invoiceDate: [todayIsoDate(), Validators.required],
      locationId: [null as number | null],
      discountAmount: [0, [Validators.min(0)]],
      taxAmount: [0, [Validators.min(0)]],
      additionalCharges: [0, [Validators.min(0)]],
      remarks: [''],
      lines: this.fb.array([this.createLine()])
    });

    this.form.valueChanges.subscribe(() => {
      this.syncPaymentsFromMode();
      this.syncAutoTax();
    });
  }

  ngOnInit(): void {
    this.bindProductTypeahead();
    this.bindSupplierTypeahead();
    this.loadLookups();
    this.loadAppSettings();
    this.loadCompanyProfile();
    this.clientProfile.load();
    this.rebuildSelectOptions();
    this.bindSupplierBalance();
    this.bindBillSearch();
    this.bindLastPurchaseCatalog();
    this.refreshPausedPurchases();
    this.txnHold.draftsChanged$.pipe(takeUntil(this.destroy$)).subscribe(() => this.refreshPausedPurchases());
    this.route.queryParams.pipe(takeUntil(this.destroy$)).subscribe(() => this.resolveViewFromRoute());
    this.router.events
      .pipe(
        filter((event): event is NavigationEnd => event instanceof NavigationEnd),
        takeUntil(this.destroy$)
      )
      .subscribe(() => this.onPurchaseRouteActivated());
    document.addEventListener('keydown', this.onQtyCostArrowCapture, true);
  }

  private onPurchaseRouteActivated(): void {
    const path = this.router.url.split('?')[0];
    if (path !== '/transactions/purchases') return;
    const params = this.route.snapshot.queryParams;
    if (params['id'] || params['edit'] || params['view'] === 'list') return;
    if (!this.showForm && !this.viewId && !this.editingPurchaseId) {
      this.openCreateForm();
      return;
    }
    if (this.showForm && !this.viewId && !this.editingPurchaseId) {
      this.ensureCreateFormDataLoaded();
    }
  }

  get showBottomButtons(): boolean {
    return this.clientProfile.showBottomButtons();
  }

  get showDiscountTax(): boolean {
    return this.clientProfile.showDiscountTax();
  }

  get showTpExtraDiscount(): boolean {
    return this.clientProfile.showPurchaseTpExtraDiscount();
  }

  get showSupplierBalance(): boolean {
    return this.clientProfile.showCustomerBalance();
  }

  get canGoPreviousBill(): boolean {
    if (!this.purchases.length) return true;
    if (!this.editingPurchaseId) return this.purchases.length > 0;
    const idx = this.purchases.findIndex(p => p.purchaseId === this.editingPurchaseId);
    return idx < 0 || idx < this.purchases.length - 1;
  }

  get canGoNextBill(): boolean {
    if (!this.editingPurchaseId) return false;
    const idx = this.purchases.findIndex(p => p.purchaseId === this.editingPurchaseId);
    return idx > 0;
  }

  get canSavePurchase(): boolean {
    return !this.saving && this.grandTotal > 0 && this.filledLineIndices.length > 0;
  }

  get amountReceived(): number {
    return Number(this.partialPayAmount) || 0;
  }

  /** Paid on this screen can also clear the supplier's older balance, not only this bill. */
  get paymentIncludesOlderBalance(): boolean {
    return this.showBottomButtons || this.showSupplierBalance;
  }

  get previousBalanceAmount(): number {
    const current = Number(this.selectedSupplierBalance ?? 0);
    if (!this.editingPurchaseId) return current;

    const selectedId = Number(this.form.get('supplierId')?.value ?? 0);
    if (!this.editOriginalSupplierId || selectedId !== this.editOriginalSupplierId) return current;

    // Current balance already includes this bill. Back out that effect so Previous stays the older balance.
    const excess = Math.max(0, this.editOriginalPaidAmount - this.editOriginalGrandTotal);
    const netEffect = this.editOriginalBalanceAmount - excess;
    return Math.round((current - netEffect) * 100) / 100;
  }

  get amountDue(): number {
    return Math.round((this.grandTotal + this.previousBalanceAmount) * 100) / 100;
  }

  get remainingDue(): number {
    return Math.round(Math.max(0, this.amountDue - this.amountReceived) * 100) / 100;
  }

  get changeDue(): number {
    if (this.paymentIncludesOlderBalance) return 0;
    if (this.paymentMode !== 'cash') return 0;
    return Math.round(Math.max(0, this.amountReceived - this.grandTotal) * 100) / 100;
  }

  private bindSupplierBalance(): void {
    this.form.get('supplierId')?.valueChanges.pipe(takeUntil(this.destroy$)).subscribe(id => {
      this.loadSelectedSupplierBalance(id);
    });
  }

  private loadSelectedSupplierBalance(supplierId: number | null | undefined): void {
    if ((!this.showSupplierBalance && !this.showBottomButtons) || supplierId == null || Number(supplierId) <= 0) {
      this.selectedSupplierBalance = null;
      if (!this.editingPurchaseId) this.syncPaymentsFromMode();
      return;
    }

    this.api.get<{ currentBalance: number }>(`/suppliers/${Number(supplierId)}`).subscribe({
      next: res => {
        this.selectedSupplierBalance = Number(res.data?.currentBalance ?? 0);
        if (this.editingPurchaseId) {
          if (this.showBottomButtons) this.syncPaymentModeFromReceived();
        } else {
          this.syncPaymentsFromMode();
        }
      },
      error: () => {
        this.selectedSupplierBalance = null;
        if (!this.editingPurchaseId) this.syncPaymentsFromMode();
      }
    });
  }

  private refreshPausedPurchases(): void {
    this.pausedPurchasesList = [...this.txnHold.getPausedDrafts<PurchaseHoldFormValue>('purchase')];
    this.cdr.detectChanges();
  }

  private dismissTxnOverlays(): void {
    this.productPickerOpen = false;
    this.productBrowseOpen = false;
    this.showDaySummary = false;
    this.showBillSearch = false;
    this.highlightedProductIndex = -1;
    this.showSaveConfirm = false;
  }

  ngOnDestroy(): void {
    document.removeEventListener('keydown', this.onQtyCostArrowCapture, true);
    this.pdfPreviewCancel$.next();
    this.pdfPreviewCancel$.complete();
    this.hydrateCancel$.next();
    this.hydrateCancel$.complete();
    this.persistActiveDraft();
    this.clearViewDocument();
    this.closePdfReceiptPreview();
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
    if (this.documentViewerOpen && event.key === 'Escape') {
      event.preventDefault();
      this.closePurchaseDocumentViewer();
      return;
    }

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
        this.router.navigate(['/transactions/sales']);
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

  readonly linePriceField = 'unitCost' as const;

  private lineFieldOrder(): Array<
    PurchaseLineField
  > {
    return this.showTpExtraDiscount
      ? ['quantity', 'unitCost', 'packsPerBox', 'piecesPerPack', 'retailPrice', 'lineTotalAmount']
      : ['quantity', 'unitCost', 'lineTotalAmount'];
  }

  productPack(productId: number | null | undefined): number {
    if (!productId) return 1;
    const p = this.productCache.get(Number(productId)) ?? this.products.find(x => x.productId === productId);
    const piecesPerPack = Math.max(1, Number(p?.piecesPerPack || 1));
    const packsPerBox = Math.max(1, Number(p?.packsPerBox || 1));
    const total = Math.max(1, Number(p?.piecesPerBox || piecesPerPack * packsPerBox));
    return total < 1 ? 1 : total;
  }

  linePack(index: number): number {
    const line = this.lines.at(index);
    if (!line) return 1;
    if (this.showTpExtraDiscount) {
      const packs = Math.max(1, Math.round(Number(line.get('packsPerBox')?.value) || 1));
      const pieces = Math.max(1, Math.round(Number(line.get('piecesPerPack')?.value) || 1));
      return Math.max(1, packs * pieces);
    }
    const stored = Number(line.get('packSize')?.value || 0);
    if (stored > 1) return stored;
    return 1;
  }

  isLinePacked(index: number): boolean {
    return this.showTpExtraDiscount && this.linePack(index) > 1;
  }

  get oppositeDraftHint(): string | null {
    return this.txnHold.getOppositeDraftHint('purchase');
  }

  get canPauseCurrentBill(): boolean {
    return !this.saving && !this.showSaveConfirm && !this.editingPurchaseId
      && (this.filledLineIndices.length > 0 || this.hasDraftContent());
  }

  private hasDraftContent(): boolean {
    if (this.filledLineIndices.length > 0) return true;
    const v = this.form.getRawValue() as PurchaseHoldFormValue;
    if (v.supplierId || this.pendingSupplierName?.trim()) return true;
    if (Number(v.discountAmount) || Number(v.taxAmount) || Number(v.additionalCharges)) return true;
    if ((v.remarks || '').trim()) return true;
    return false;
  }

  private persistActiveDraft(): void {
    if (this.suppressDraftPersist || !this.showForm || this.saving || this.editingPurchaseId) return;
    const payload = this.buildDraftPayload();
    if (!payload) {
      this.txnHold.clearActiveDraft('purchase');
      return;
    }
    this.txnHold.saveActiveDraft(payload);
  }

  private buildDraftPayload(): Omit<TxnHoldDraft<PurchaseHoldFormValue>, 'id' | 'heldAt'> | null {
    if (!this.hasDraftContent() && this.filledLineIndices.length === 0) return null;

    const v = this.form.getRawValue() as PurchaseHoldFormValue;
    const lines = this.collectFilledPurchaseLines();
    if (!lines.length && !this.hasDraftContent()) return null;

    const supplierName = this.pendingSupplierName?.trim()
      || this.suppliers.find(s => s.id === Number(v.supplierId))?.name
      || 'No supplier';

    return {
      kind: 'purchase',
      partyName: supplierName,
      pendingPartyName: this.pendingSupplierName?.trim() || undefined,
      lineCount: lines.length,
      grandTotal: this.grandTotal,
      paymentMode: this.paymentMode,
      partialPayAmount: this.partialPayAmount,
      taxManuallyEdited: this.taxManuallyEdited,
      showAdvanced: this.showAdvanced,
      formValue: JSON.parse(JSON.stringify({ ...v, lines })) as PurchaseHoldFormValue
    };
  }

  pauseAndNew(): void {
    if (this.saving || this.showSaveConfirm || this.editingPurchaseId) return;
    if (this.filledLineIndices.length === 0 && !this.hasDraftContent()) {
      this.resetCreateForm();
      return;
    }
    const payload = this.buildDraftPayload();
    if (payload) {
      this.txnHold.pushPausedDraft(payload);
    }
    this.txnHold.clearActiveDraft('purchase');
    this.resetCreateForm('Bill paused. New purchase started.');
    this.refreshPausedPurchases();
  }

  resumePausedPurchase(draftId: string, event?: Event): void {
    event?.preventDefault();
    event?.stopPropagation();
    if (this.saving || this.showSaveConfirm || this.editingPurchaseId || !draftId) return;

    this.dismissTxnOverlays();
    this.hydrateCancel$.next();

    const stash =
      this.filledLineIndices.length > 0 || this.hasDraftContent() ? this.buildDraftPayload() : null;

    const resumed = this.txnHold.swapToPausedDraft<PurchaseHoldFormValue>('purchase', draftId, stash);
    if (!resumed) {
      this.errorMessage = 'Could not resume that paused bill.';
      this.refreshPausedPurchases();
      return;
    }

    this.applyDraft(resumed);
    this.message = stash
      ? `Switched to ${resumed.partyName} (previous bill re-paused)`
      : `Resumed: ${resumed.partyName}`;
    this.refreshPausedPurchases();
    this.cdr.detectChanges();
  }

  async deletePausedPurchase(draftId: string, event?: Event): Promise<void> {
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
    this.txnHold.deletePausedDraft<PurchaseHoldFormValue>('purchase', draftId);
    this.refreshPausedPurchases();
  }

  trackPausedBill(_index: number, draft: TxnHoldDraft<PurchaseHoldFormValue>): string {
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

  loadCompanyProfile(): void {
    this.api.get<{ defaultTaxRate: number }>('/settings/company').subscribe({
      next: res => {
        this.defaultTaxRate = Number(res.data?.defaultTaxRate) || 0;
        this.syncAutoTax();
      }
    });
  }

  loadAppSettings(): void {
    this.api.get<Array<{ settingKey: string; settingValue: string }>>('/settings/app-settings').subscribe({
      next: res => {
        const settings = res.data ?? [];
        const shortKeys = settings.find(s => s.settingKey === 'EnableProductShortKeys');
        this.enableProductShortKeys = shortKeys?.settingValue === 'true';
        this.loadShortKeyCatalog();
        const searchMode = settings.find(s => s.settingKey === 'ProductSearchMode');
        this.productSearchMode = parseProductSearchMode(searchMode?.settingValue);
      }
    });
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
      }, { skipGlobalLoading: true })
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

  private resolveViewFromRoute(): void {
    const params = this.route.snapshot.queryParams;
    const id = Number(params['id']);
    const editId = Number(params['edit']);
    if (editId > 0) {
      this.persistActiveDraft();
      this.openEditById(editId);
    } else if (id > 0) {
      this.persistActiveDraft();
      this.openViewById(id);
    } else if (params['view'] === 'list') {
      this.persistActiveDraft();
      this.showList();
    } else if (!this.showForm || this.viewId || this.editingPurchaseId) {
      this.openCreateForm();
    } else {
      this.ensureCreateFormDataLoaded();
    }
  }

  private ensureCreateFormDataLoaded(): void {
    if (!this.suppliers.length && !this.loadingLookups) {
      this.loadLookups();
    }
    if (!this.products.length) this.reloadProductBrowse();
    this.cdr.markForCheck();
  }

  private openViewById(purchaseId: number): void {
    this.viewId = purchaseId;
    this.showForm = false;
    this.loadingDetail = true;
    this.viewDetail = null;
    this.clearDocumentSelection();
    this.clearViewDocument();
    this.api
      .get<Record<string, unknown>>(`/purchases/${purchaseId}`)
      .pipe(finalize(() => (this.loadingDetail = false)))
      .subscribe({
        next: res => {
          this.viewDetail = (res.data as Record<string, unknown>) ?? null;
          if (this.viewDetail?.['hasAttachmentDocument']) {
            this.loadViewDocuments(purchaseId);
          }
        },
        error: () => (this.errorMessage = 'Failed to load purchase detail.')
      });
  }

  private loadViewDocuments(purchaseId: number): void {
    const raw = (this.viewDetail?.['documents'] as Array<Record<string, unknown>> | undefined) ?? [];
    const docs = raw
      .map(d => ({
        id: Number(d['purchaseDocumentId'] ?? d['PurchaseDocumentId'] ?? 0),
        fileName: String(d['fileName'] ?? d['FileName'] ?? 'document')
      }))
      .filter(d => d.fileName);

    const toLoad =
      docs.length > 0
        ? docs
        : [{ id: 0, fileName: String(this.viewDetail?.['attachmentFileName'] ?? 'document') }];

    this.loadingDocument = true;
    forkJoin(
      toLoad.map(doc => {
        const url =
          doc.id > 0
            ? `/purchases/${purchaseId}/documents/${doc.id}`
            : `/purchases/${purchaseId}/document`;
        return this.api.getBlob(url).pipe(
          map(blob => ({
            id: doc.id,
            fileName: doc.fileName,
            url: URL.createObjectURL(blob),
            isImage: blob.type.startsWith('image/')
          })),
          catchError(() => of(null))
        );
      })
    )
      .pipe(finalize(() => (this.loadingDocument = false)))
      .subscribe({
        next: items => {
          this.clearViewDocument();
          this.viewDocuments = items.filter((x): x is NonNullable<typeof x> => x != null);
          if (this.viewDocuments.length === 0) {
            this.errorMessage = 'Could not load purchase document.';
          }
        },
        error: () => (this.errorMessage = 'Could not load purchase document.')
      });
  }

  onDocumentSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const selected = Array.from(input.files ?? []);
    if (selected.length === 0) return;

    const next = [...this.documentFiles];
    for (const file of selected) {
      if (file.size > this.maxDocumentBytes) {
        this.errorMessage = `${file.name} must be 5 MB or smaller.`;
        continue;
      }

      const typeOk =
        this.allowedDocumentTypes.has(file.type) ||
        /\.(jpe?g|png|webp|gif|pdf)$/i.test(file.name);
      if (!typeOk) {
        this.errorMessage = `${file.name} must be an image (JPG, PNG, WEBP, GIF) or PDF.`;
        continue;
      }

      const duplicate = next.some(existing => existing.name === file.name && existing.size === file.size);
      if (duplicate) continue;
      if (next.length >= 10) {
        this.errorMessage = 'You can attach up to 10 bill pages at a time.';
        break;
      }
      next.push(file);
    }

    this.documentFiles = next;
    input.value = '';
    if (this.documentFiles.length > 0 && !this.errorMessage.includes('must be')) {
      this.errorMessage = '';
    }
  }

  removeDocumentFile(index: number, input?: HTMLInputElement): void {
    this.documentFiles = this.documentFiles.filter((_, i) => i !== index);
    if (input) input.value = '';
  }

  get documentAttachLabel(): string {
    const n = this.documentFiles.length;
    if (n > 0) return n === 1 ? '1 page selected' : `${n} pages selected`;
    if (this.editingPurchaseId && this.editingExistingDocumentCount > 0) {
      return `Add pages (${this.editingExistingDocumentCount} saved)`;
    }
    return 'Attach pages';
  }

  clearDocumentSelection(input?: HTMLInputElement): void {
    this.documentFiles = [];
    if (input) input.value = '';
  }

  openPurchaseDocument(doc: { fileName: string; url: string; isImage: boolean }): void {
    this.documentViewerOpen = true;
    this.documentViewerIsImage = doc.isImage;
    this.documentViewerName = doc.fileName;
    this.documentViewerUrl = doc.url;
    this.documentViewerSafeUrl = this.sanitizer.bypassSecurityTrustResourceUrl(doc.url);
  }

  closePurchaseDocumentViewer(): void {
    this.documentViewerOpen = false;
    this.documentViewerIsImage = false;
    this.documentViewerName = '';
    this.documentViewerUrl = null;
    this.documentViewerSafeUrl = null;
  }

  private clearViewDocument(): void {
    this.closePurchaseDocumentViewer();
    for (const doc of this.viewDocuments) {
      URL.revokeObjectURL(doc.url);
    }
    this.viewDocuments = [];
    this.loadingDocument = false;
  }

  get lines(): FormArray {
    return this.form.get('lines') as FormArray;
  }

  get filteredProducts(): ProductOption[] {
    // API typeahead already applies ProductSearchMode — re-filtering hides valid matches.
    return this.products;
  }

  get productSearchPlaceholderText(): string {
    return productSearchPlaceholder(this.productSearchMode, this.clientProfile.productSerialSearchWord());
  }

  get productSerialSearchWord(): string {
    return this.clientProfile.usesShortNameForSerial() ? 'short name' : 'serial';
  }

  get pickerProducts(): ProductOption[] {
    if (!this.productPickerOpen) return [];
    return this.filteredProducts;
  }

  get showProductPicker(): boolean {
    return this.productPickerOpen && this.pickerProducts.length > 0;
  }

  get browseProducts(): TxnBrowseProduct[] {
    return this.products.map(p => ({
      productId: p.productId,
      productName: p.productName,
      sku: p.sku,
      serialNo: p.serialNo ?? null,
      stock: p.currentStock,
      price: p.purchaseCost
    }));
  }

  get supplierSelectOptions(): SearchableSelectOption[] {
    return this._supplierSelectOptions;
  }

  get locationSelectOptions(): SearchableSelectOption[] {
    return this._locationSelectOptions;
  }

  get paymentMethodSelectOptions(): SearchableSelectOption[] {
    return this._paymentMethodSelectOptions;
  }

  private rebuildSelectOptions(): void {
    this._supplierSelectOptions = mapNamedOptions(this.suppliers);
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
    return (
      Math.round(
        (this.subTotal -
          Number(v.discountAmount || 0) +
          Number(v.taxAmount || 0) +
          Number(v.additionalCharges || 0)) *
          100
      ) / 100
    );
  }

  get invoiceDiscount(): number {
    return Number(this.form.get('discountAmount')?.value || 0);
  }

  get invoiceTax(): number {
    return Number(this.form.get('taxAmount')?.value || 0);
  }

  get invoiceFreight(): number {
    return Number(this.form.get('additionalCharges')?.value || 0);
  }

  get paidTotal(): number {
    if (this.paymentMode === 'credit') return 0;
    const received = Number(this.partialPayAmount) || 0;
    if (received <= 0.009) return 0;
    // Keep the full amount typed in Paid. Anything above this bill pays the supplier's older balance.
    if (this.paymentIncludesOlderBalance) return Math.round(received * 100) / 100;
    return Math.min(received, this.grandTotal);
  }

  get balanceTotal(): number {
    return Math.round((this.grandTotal - this.paidTotal) * 100) / 100;
  }

  get productShortKeyMap(): Record<string, number> {
    if (this.enableProductShortKeys && Object.keys(this.shortKeyCatalogMap).length > 0) {
      return this.shortKeyCatalogMap;
    }
    return buildProductShortKeyMap(this.products);
  }

  get paymentModeLabel(): string {
    if (this.showBottomButtons) {
      if (this.remainingDue > 0) return `Balance due · ${this.remainingDue.toFixed(2)}`;
      return 'Paid in full';
    }
    if (this.paymentMode === 'cash') return 'Paid in full';
    if (this.paymentMode === 'partial') return 'Partial payment — balance on credit';
    return 'On credit — pay supplier later';
  }

  createLine() {
    return this.fb.group({
      productId: [null as number | null],
      quantity: [1, [Validators.min(0.0001)]],
      unitCost: [0, [Validators.min(0)]],
      lineTotalAmount: [0, [Validators.min(0)]],
      tradePrice: [0, [Validators.min(0)]],
      discountAmount: [0, [Validators.min(0)]],
      retailPrice: [0, [Validators.min(0)]],
      packsPerBox: [1, [Validators.min(1)]],
      piecesPerPack: [1, [Validators.min(1)]],
      packSize: [1, [Validators.min(1)]]
    });
  }

  /** Gross line amount Qty × Cost (no TP / Extra). */
  private lineGrossAmount(qty: number, unitCost: number): number {
    return Math.round(Math.max(0, qty) * Math.max(0, unitCost) * 100) / 100;
  }

  /** Keep Total in sync when Qty or Cost changes. */
  syncLineGrossTotal(index: number): void {
    const line = this.lines.at(index);
    if (!line) return;
    const qty = Number(line.get('quantity')?.value || 0);
    const cost = Number(line.get('unitCost')?.value || 0);
    const total = this.lineGrossAmount(qty, cost);
    line.get('lineTotalAmount')?.setValue(total, { emitEvent: false });
    this.writeLineFieldInput(index, 'lineTotalAmount', total);
  }

  /** Total typed → Cost = Total ÷ Qty (no TP / discount). */
  onLineTotalChanged(index: number): void {
    const line = this.lines.at(index);
    if (!line) return;
    const qty = Number(line.get('quantity')?.value || 0);
    const total = Math.max(0, Number(line.get('lineTotalAmount')?.value || 0));
    if (!(qty > 0)) return;
    const cost = Math.round((total / qty) * 100) / 100;
    line.get('unitCost')?.setValue(cost, { emitEvent: false });
    this.writeLineFieldInput(index, 'unitCost', cost);
  }

  onUnitCostChanged(index: number): void {
    this.syncLineGrossTotal(index);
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
    this.syncLineGrossTotal(index);
    this.ensureTrailingEmptyLine();
  }

  onProductSearchInput(): void {
    this.productPickerOpen = true;
    this.productPickerUsedKeyboard = false;
    this.productQuery$.next(this.productSearch.trim());
    this.highlightedProductIndex = this.pickerProducts.length > 0 ? 0 : -1;
    this.scheduleLineProductPickerPosition();
  }

  onHeaderSelectOpenChange(open: boolean): void {
    if (open) {
      this.dismissProductPicker();
      if (!this.suppliers.length) this.supplierQuery$.next('');
    }
  }

  onSupplierSearch(query: string): void {
    this.supplierQuery$.next(query);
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
    return resolveProductBySearchMode(this.products, query, this.productSearchMode);
  }

  onProductSearchKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!this.productPickerOpen) {
        this.openProductPicker();
        return;
      }

      const list = this.pickerProducts;
      if (!list.length) return;

      this.productPickerUsedKeyboard = true;
      this.highlightedProductIndex =
          this.highlightedProductIndex < 0 ? 0 : Math.min(this.highlightedProductIndex + 1, list.length - 1);
      this.scrollPickerHighlightIntoView();
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!this.productPickerOpen) return;
      const list = this.pickerProducts;
      if (!list.length) return;
      this.productPickerUsedKeyboard = true;
      this.highlightedProductIndex = Math.max(this.highlightedProductIndex - 1, 0);
      this.scrollPickerHighlightIntoView();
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
    this.productPickerUsedKeyboard = false;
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

  onProductSearchEnter(event: Event): void {
    event.preventDefault();
    event.stopPropagation();

    const list = this.pickerProducts;
    const q = this.productSearch.trim();

    if (this.productPickerUsedKeyboard && list.length) {
      const pickIdx = this.highlightedProductIndex >= 0 ? this.highlightedProductIndex : 0;
      this.addProductFromPicker(list[pickIdx]);
      return;
    }

    if (q) {
      const local =
        findImmediateEnterMatch(list, q, this.productSearchMode) ??
        findImmediateEnterMatch(this.products, q, this.productSearchMode);
      if (local) {
        this.addProductFromPicker(local);
        return;
      }
      this.resolveProductSearchAndAdd();
      return;
    }

    if (list.length) {
      const pickIdx = this.highlightedProductIndex >= 0 ? this.highlightedProductIndex : 0;
      this.addProductFromPicker(list[pickIdx]);
      return;
    }

    if (this.filledLineIndices.length > 0) {
      this.activeLineIndex = null;
      this.focusSummaryPayment();
    }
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
          for (const p of items) this.rememberProduct(p);
          this.products = [
            ...items,
            ...this.products.filter(p => !items.some(x => x.productId === p.productId))
          ];
          this.highlightedProductIndex = items.length > 0 ? 0 : -1;
          const serialMatch =
            this.productSearchMode === 'Name' ? undefined : findExactSerialProduct(items, q);
          const match = serialMatch ?? this.findLocalProduct(q) ?? items[0];
          if (match) {
            this.addProductFromPicker(match);
            return;
          }
          this.quickCreateProductAndAdd();
        },
        error: () => this.quickCreateProductAndAdd()
      });
  }

  private quickCreateProductAndAdd(): void {
    const name = this.productSearch.trim();
    if (!name || this.creatingProduct) return;

    this.creatingProduct = true;
    this.errorMessage = '';
    this.api
      .post<{
        productId: number;
        productName: string;
        sku: string;
        purchaseCost: number;
        currentStock: number;
      }>('/purchases/quick-product', { name })
      .pipe(finalize(() => (this.creatingProduct = false)))
      .subscribe({
        next: res => {
          const p = res.data!;
          const product: ProductOption = {
            productId: p.productId,
            productName: p.productName,
            sku: p.sku,
            purchaseCost: p.purchaseCost,
            sellingPrice: 0,
            piecesPerBox: 1,
            piecesPerPack: 1,
            packsPerBox: 1,
            currentStock: p.currentStock
          };
          if (!this.products.some(x => x.productId === product.productId)) {
            this.products = [...this.products, product].sort((a, b) =>
              a.productName.localeCompare(b.productName)
            );
          }
          this.addProductFromPicker(product);
        },
        error: err => {
          this.errorMessage = getApiErrorMessage(err, 'Could not create product.');
        }
      });
  }

  private scrollPickerHighlightIntoView(): void {
    setTimeout(() => {
      const el = document.querySelector('#purchase-line-product-picker-list .product-picker__item--active');
      el?.scrollIntoView({ block: 'nearest' });
    }, 0);
  }

  onLineProductSearchFocus(): void {
    const idx = this.trailingLineIndex;
    if (idx >= 0) this.activeLineIndex = idx;
    const q = this.productSearch.trim();
    if (q) {
      this.productQuery$.next(q);
    } else if (this.products.length === 0) {
      this.reloadProductBrowse();
    }
    this.scheduleLineProductPickerPosition();
  }

  addProductFromPicker(product: ProductOption): void {
    this.rememberProduct(product);
    this.commitActiveLineField();
    const existingIdx = this.lines.controls.findIndex(
      (c, i) => !this.isTrailingEmptyRow(i) && Number(c.get('productId')?.value) === product.productId
    );

    if (existingIdx >= 0) {
      const line = this.lines.at(existingIdx);
      const nextQty = Number(line.get('quantity')?.value || 0) + 1;
      line.get('quantity')?.setValue(nextQty);
      this.writeLineFieldInput(existingIdx, 'quantity', nextQty);
      this.syncLineGrossTotal(existingIdx);
      this.dismissProductPicker();
      this.focusLineAfterAdd(existingIdx);
      return;
    }

    this.ensureTrailingEmptyLine();
    const emptyIdx = this.lines.controls.findIndex((_, i) => this.isTrailingEmptyRow(i));
    const idx = emptyIdx >= 0 ? emptyIdx : this.lines.length - 1;
    const row = this.lines.at(idx);
    if (!row) return;
    const packLevels = this.packingFromProduct(product);
    const sell = Number(product.sellingPrice || 0);
    const boxRetail = packLevels.pack > 1 && sell > 0 && sell <= 50
      ? Math.round(sell * packLevels.pack * 100) / 100
      : sell;
    const qty = 1;
    const unitCost = Number(product.purchaseCost || 0);
    row.patchValue({
      productId: product.productId,
      quantity: qty,
      unitCost,
      lineTotalAmount: this.lineGrossAmount(qty, unitCost),
      tradePrice: 0,
      discountAmount: 0,
      retailPrice: boxRetail,
      packsPerBox: packLevels.packs,
      piecesPerPack: packLevels.pieces,
      packSize: packLevels.pack
    });
    this.ensureTrailingEmptyLine();
    this.dismissProductPicker();
    this.focusLineAfterAdd(idx);
  }

  private focusLineAfterAdd(index: number): void {
    this.activeLineIndex = index;
    focusLineQuantity(index);
  }

  onLineEnter(
    index: number,
    field: PurchaseLineField
  ): void {
    const order = this.lineFieldOrder();
    const at = order.indexOf(field);
    if (at >= 0 && at < order.length - 1) {
      this.activeLineIndex = index;
      focusLineField(index, order[at + 1]);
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

  onLineTab(
    index: number,
    field: PurchaseLineField,
    event: Event
  ): void {
    const e = event as KeyboardEvent;
    if (e.shiftKey) return;
    e.preventDefault();
    this.onLineEnter(index, field);
  }

  onLineFieldKeydown(event: KeyboardEvent, index: number): void {
    const field = ((event.target as HTMLElement).getAttribute('data-line-field') || 'quantity') as PurchaseLineField;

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

      if (this.enableProductShortKeys && !isNumpadKeyEvent(event)) {
        const sk = normalizeProductShortKey(event.key);
        if (!qtyShortcut && sk && this.productShortKeyMap[sk]) {
          event.preventDefault();
          return;
        }
      }

      const integerField = field === 'packsPerBox' || field === 'piecesPerPack';
      const allowed =
        (integerField ? /[0-9]/.test(event.key) : /[0-9.,]/.test(event.key)) ||
        (field === 'quantity' && (event.key === '+' || event.key === '=' || event.key === '-'));
      if (!allowed) {
        event.preventDefault();
        return;
      }
    }

    if (field === 'quantity' && (event.key === '+' || event.key === '=')) {
      event.preventDefault();
      const line = this.lines.at(index);
      const nextQty = Number(line.get('quantity')?.value || 0) + 1;
      line.patchValue({ quantity: nextQty });
      this.writeLineFieldInput(index, 'quantity', nextQty);
      this.onQuantityChanged(index);
      return;
    }
    if (field === 'quantity' && event.key === '-') {
      event.preventDefault();
      const line = this.lines.at(index);
      const next = Math.max(1, Number(line.get('quantity')?.value || 1) - 1);
      line.patchValue({ quantity: next });
      this.writeLineFieldInput(index, 'quantity', next);
      this.onQuantityChanged(index);
      return;
    }

    if (event.key === 'Delete' && this.canRemoveLine(index)) {
      event.preventDefault();
      this.removeLineViaKeyboard(index, field);
      return;
    }
  }

  private readonly onQtyCostArrowCapture = (event: KeyboardEvent): void => {
    if (!this.showForm || this.saving || this.showSaveConfirm) return;
    const key = event.key;
    if (key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'ArrowLeft' && key !== 'ArrowRight') return;
    const target = event.target as HTMLElement | null;
    const field = target?.getAttribute?.('data-line-field');
    if (
      field !== 'quantity'
      && field !== 'unitCost'
      && field !== 'packsPerBox'
      && field !== 'piecesPerPack'
      && field !== 'retailPrice'
      && field !== 'lineTotalAmount'
    ) {
      return;
    }
    const index = Number(target?.getAttribute('data-line-index'));
    if (!Number.isFinite(index)) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    this.moveLineGrid(index, field, key);
  };

  private moveLineGrid(
    index: number,
    field: PurchaseLineField,
    key: string
  ): void {
    const filled = this.filledLineIndices;
    const pos = filled.indexOf(Number(index));
    if (pos < 0) return;
    const order = this.lineFieldOrder();
    const fieldPos = order.indexOf(field);

    if (key === 'ArrowLeft') {
      if (fieldPos > 0) {
        this.activeLineIndex = index;
        focusLineField(index, order[fieldPos - 1]);
        return;
      }
      if (pos > 0) {
        const prev = filled[pos - 1];
        this.activeLineIndex = prev;
        focusLineField(prev, order[order.length - 1]);
      }
      return;
    }

    if (key === 'ArrowRight') {
      if (fieldPos >= 0 && fieldPos < order.length - 1) {
        this.activeLineIndex = index;
        focusLineField(index, order[fieldPos + 1]);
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
    focusNextHeaderField(field, PURCHASE_HEADER_FOCUS_KEYS, () => this.focusProductSearch());
  }

  onLineFocus(index: number): void {
    this.activeLineIndex = index;
  }

  focusSupplierField(): void {
    focusTxnSelector('[data-txn-focus="supplier"]');
  }

  focusProductSearch(): void {
    const idx = this.trailingLineIndex;
    if (idx >= 0) this.activeLineIndex = idx;
    const el = this.lineProductSearchInputRef?.nativeElement;
    if (el?.isConnected) {
      focusTxnElement(el);
      return;
    }
    focusTxnSelector('#purchase-line-product-search');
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
    if (
      (field !== 'quantity'
        && field !== 'unitCost'
        && field !== 'packsPerBox'
        && field !== 'piecesPerPack'
        && field !== 'retailPrice'
        && field !== 'lineTotalAmount')
      || !Number.isFinite(index)
    ) {
      return;
    }
    const num = el.value.trim() === '' ? 0 : parseMoneyInput(el.value);
    if (num == null) return;
    const controlName = el.getAttribute('formcontrolname') || field;
    this.lines.at(index).get(controlName)?.setValue(num, { emitEvent: true });
    if (field === 'lineTotalAmount') this.onLineTotalChanged(index);
    else if (field === 'packsPerBox' || field === 'piecesPerPack') this.onPackingChanged(index);
    else if (field === 'quantity' || field === 'unitCost') this.syncLineGrossTotal(index);
  }

  private writeLineFieldInput(
    index: number,
    field: PurchaseLineField,
    value: number
  ): void {
    const el = document.querySelector<HTMLInputElement>(
      `[data-line-index="${index}"][data-line-field="${field}"]`
    );
    if (!el) return;
    const money = field === 'unitCost' || field === 'retailPrice' || field === 'lineTotalAmount';
    el.value = money ? formatMoneyInput(value) : String(value);
  }

  focusSummaryPayment(): void {
    if (this.showBottomButtons) {
      this.focusDiscount();
      return;
    }
    focusTxnSelector(`[data-txn-focus="payment-${this.paymentMode}"]`);
  }

  private focusDiscount(): void {
    focusTxnSelector('[data-txn-focus="discount"]');
  }

  private focusPaidAmount(): void {
    focusTxnSelector('[data-txn-focus="cash-amount"]');
  }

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

  onDiscountKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      this.focusPaidAmount();
      return;
    }
    if (!this.shouldLeaveNumberInput(event)) return;
    event.preventDefault();
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      this.focusPaidAmount();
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

  onCashAmountEnter(event: Event): void {
    event.preventDefault();
    focusTxnSelector('[data-txn-focus="save"]');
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
    focusTxnSelector('[data-txn-focus="save"]');
  }

  onPartialPayEnter(event: Event): void {
    event.preventDefault();
    focusTxnSelector('[data-txn-focus="save"]');
  }

  onProductSearchShiftTab(event: Event): void {
    const e = event as KeyboardEvent;
    if (!e.shiftKey) return;
    e.preventDefault();
    const order = this.lineFieldOrder();
    focusLastLineField(this.filledLineIndices, order[order.length - 1]);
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
    const raw = this.showForm ? this.form.get('invoiceDate')?.value : null;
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
    this.daySummaryTitle = `Purchases · ${formatAppDate(date)}`;
    this.daySummaryError = '';
    this.daySummaryStats = [];
    this.daySummaryLoading = true;
    this.showDaySummary = true;
    this.api
      .get<{
        summary: {
          grossPurchases: number;
          returnsInPeriod: number;
          netPurchases: number;
          discountTotal: number;
        };
        rows: unknown[];
      }>('/reports/purchases', { fromDate: date, toDate: date, hideFullyReturned: false })
      .pipe(finalize(() => (this.daySummaryLoading = false)))
      .subscribe({
        next: res => {
          const s = res.data?.summary;
          const bills = res.data?.rows?.length ?? 0;
          this.daySummaryStats = [
            { label: 'Bills', value: bills, integer: true },
            { label: 'Purchases', value: Number(s?.grossPurchases || 0) },
            { label: 'Discount', value: Number(s?.discountTotal || 0), tone: 'danger' },
            { label: 'Returns', value: Number(s?.returnsInPeriod || 0), tone: 'danger' },
            { label: 'Net purchases', value: Number(s?.netPurchases || 0), tone: 'success' }
          ];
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
        if (!mapped) return;
        this.rememberProduct(mapped);
        this.dismissProductPicker();
        this.addProductFromPicker(mapped);
      }
    });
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
    if (this.lines.length === 0) {
      this.lines.push(this.createLine());
      return;
    }
    const last = this.lines.at(this.lines.length - 1);
    if (!last || this.isLineFilled(last.value)) {
      this.lines.push(this.createLine());
    }
  }

  addLine(): void {
    this.lines.push(this.createLine());
  }

  removeLine(index: number): void {
    if (!this.canRemoveLine(index)) return;
    this.lines.removeAt(index);
    if (this.lines.length === 0) {
      this.lines.push(this.createLine());
    }
    this.ensureTrailingEmptyLine();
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
    const order = this.lineFieldOrder();
    const focusField = order.includes(field as typeof order[number])
      ? field
      : 'quantity';
    focusLineField(targetIndex, focusField);
  }

  setPaymentMode(mode: PaymentMode): void {
    this.paymentMode = mode;
    if (mode === 'credit') {
      this.partialPayAmount = 0;
      this.lastSyncedGrandTotal = -1;
    } else if (!this.showBottomButtons) {
      if (mode === 'cash' && this.grandTotal > 0) {
        this.partialPayAmount = this.grandTotal;
        this.lastSyncedGrandTotal = this.grandTotal;
      } else if (mode === 'partial' && this.grandTotal > 0 && (this.partialPayAmount <= 0 || this.receivedMatchesLastSynced())) {
        this.partialPayAmount = Math.round(this.grandTotal * 0.5 * 100) / 100;
        this.lastSyncedGrandTotal = -1;
      }
    }
    if (this.showBottomButtons) return;
    this.syncPaymentsFromMode();
  }

  onReceivedChanged(): void {
    this.syncPaymentModeFromReceived();
  }

  private syncPaymentModeFromReceived(): void {
    const received = this.amountReceived;
    const target = this.showBottomButtons ? this.amountDue : this.grandTotal;
    if (received <= 0.009) this.paymentMode = 'credit';
    else if (received + 0.009 < target) this.paymentMode = 'partial';
    else this.paymentMode = 'cash';
  }

  private receivedMatchesLastSynced(): boolean {
    return Math.abs((Number(this.partialPayAmount) || 0) - this.lastSyncedGrandTotal) < 0.009;
  }

  private syncPaymentsFromMode(preserveReceived = false): void {
    if (this.suppressReceivedSync) {
      if (this.showBottomButtons && this.paymentMode !== 'credit') this.syncPaymentModeFromReceived();
      return;
    }

    const target = this.showBottomButtons ? this.amountDue : this.grandTotal;
    if (this.paymentMode === 'credit') {
      if (!preserveReceived) this.partialPayAmount = 0;
      this.lastSyncedGrandTotal = target;
      return;
    }

    if (this.showBottomButtons) {
      if (!preserveReceived && this.receivedMatchesLastSynced()) {
        this.partialPayAmount = target;
      }
      this.lastSyncedGrandTotal = target;
      this.syncPaymentModeFromReceived();
      return;
    }

    if (this.paymentMode === 'partial') {
      this.lastSyncedGrandTotal = this.grandTotal;
      return;
    }

    if (!preserveReceived && this.receivedMatchesLastSynced()) {
      this.partialPayAmount = this.grandTotal;
    }
    this.lastSyncedGrandTotal = this.grandTotal;
    this.syncPaymentModeFromReceived();
  }

  lineTotal(line: {
    quantity?: number;
    unitCost?: number;
  }): number {
    return this.lineGrossAmount(Number(line.quantity || 0), Number(line.unitCost || 0));
  }

  onPackingInput(index: number): void {
    const line = this.lines.at(index);
    if (!line) return;
    const packs = Math.max(1, Math.round(Number(line.get('packsPerBox')?.value) || 1));
    const pieces = Math.max(1, Math.round(Number(line.get('piecesPerPack')?.value) || 1));
    line.get('packSize')?.setValue(Math.max(1, packs * pieces), { emitEvent: false });
    this.rememberLinePacking(Number(line.get('productId')?.value || 0), packs, pieces);
  }

  onPackingChanged(index: number): void {
    const line = this.lines.at(index);
    if (!line) return;
    let packs = Math.round(Number(line.get('packsPerBox')?.value));
    let pieces = Math.round(Number(line.get('piecesPerPack')?.value));
    if (!Number.isFinite(packs) || packs < 1) packs = 1;
    if (!Number.isFinite(pieces) || pieces < 1) pieces = 1;
    const pack = Math.max(1, packs * pieces);
    line.patchValue({ packsPerBox: packs, piecesPerPack: pieces, packSize: pack }, { emitEvent: false });
    this.writeLineFieldInput(index, 'packsPerBox', packs);
    this.writeLineFieldInput(index, 'piecesPerPack', pieces);
    this.rememberLinePacking(Number(line.get('productId')?.value || 0), packs, pieces);
  }

  private normalizePacking(packsRaw: unknown, piecesRaw: unknown, packSizeRaw: unknown): { packs: number; pieces: number; pack: number } {
    let packs = Math.round(Number(packsRaw));
    let pieces = Math.round(Number(piecesRaw));
    const packSize = Math.max(1, Math.round(Number(packSizeRaw) || 1));
    if (!Number.isFinite(packs) || packs < 1) packs = 1;
    if (!Number.isFinite(pieces) || pieces < 1) pieces = 1;
    if (packs === 1 && pieces === 1 && packSize > 1) pieces = packSize;
    return { packs, pieces, pack: Math.max(1, packs * pieces) };
  }

  private packingFromProduct(product: { piecesPerPack?: number; packsPerBox?: number; piecesPerBox?: number }): { packs: number; pieces: number; pack: number } {
    return this.normalizePacking(product.packsPerBox, product.piecesPerPack, product.piecesPerBox);
  }

  private rememberLinePacking(productId: number, packs: number, pieces: number): void {
    if (!productId) return;
    const cached = this.productCache.get(productId) ?? this.products.find(x => x.productId === productId);
    if (!cached) return;
    cached.packsPerBox = packs;
    cached.piecesPerPack = pieces;
    cached.piecesPerBox = Math.max(1, packs * pieces);
    this.productCache.set(productId, cached);
  }

  linePieceQty(line: {
    quantity?: number;
    packSize?: number;
    packsPerBox?: number;
    piecesPerPack?: number;
    productId?: number | null;
  }): number {
    const qty = Number(line.quantity || 0);
    const packs = Math.round(Number(line.packsPerBox || 0));
    const pieces = Math.round(Number(line.piecesPerPack || 0));
    const fromLevels = packs >= 1 && pieces >= 1 ? packs * pieces : 0;
    const pack = Math.max(1, fromLevels || Number(line.packSize || this.productPack(line.productId) || 1));
    return pack > 1 ? Math.round(qty * pack * 10000) / 10000 : qty;
  }

  /** e.g. "10 pack × 10 pc" when product has packet level. */
  productPacksHint(productId: number | null | undefined): string | null {
    if (!productId) return null;
    const p = this.productCache.get(Number(productId)) ?? this.products.find(x => x.productId === productId);
    const piecesPerPack = Math.max(1, Number(p?.piecesPerPack || 1));
    const packsPerBox = Math.max(1, Number(p?.packsPerBox || 1));
    if (piecesPerPack <= 1 || packsPerBox <= 1) return null;
    return `${packsPerBox} pack × ${piecesPerPack} pc`;
  }

  /** Packing note under product name (not under Qty — that column is too narrow). */
  linePackHintText(index: number): string {
    const line = this.lines.at(index);
    if (!line || !this.isLinePacked(index)) return '';
    const pieces = this.linePieceQty(line.value).toLocaleString(undefined, {
      maximumFractionDigits: 2
    });
    const packs = Math.max(1, Math.round(Number(line.get('packsPerBox')?.value) || 1));
    const perPack = Math.max(1, Math.round(Number(line.get('piecesPerPack')?.value) || 1));
    if (packs > 1 || perPack > 1) return `box · ${pieces} pieces (${packs} pack × ${perPack} pc)`;
    return `box · ${pieces} pieces`;
  }

  paymentStatusLabel(status: number): string {
    return txnPaymentStatusLabel(status);
  }

  purchasePaymentStatus(purchase: PurchaseListItem): number {
    return resolveTxnPaymentStatus(purchase.paidAmount, purchase.balanceAmount, purchase.grandTotal);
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
      .get<PaginatedList<PurchaseListItem>>('/purchases', this.pagination.queryParams({ search: this.search }))
      .pipe(finalize(() => (this.loading = false)))
      .subscribe({
        next: res => {
          this.purchases = res.data?.items ?? [];
          this.pagination.applyResponse(res.data);
        },
        error: () => (this.errorMessage = 'Cannot load purchases. Is the API running?')
      });
  }

  loadProducts(): void {
    this.reloadProductBrowse();
  }

  /** Force-load first browse page (ignores prior search result list). */
  private reloadProductBrowse(): void {
    this.productsLoading = true;
    this.api
      .get<PaginatedList<Record<string, unknown>>>('/products', {
        pageSize: ListPagination.pickerBrowsePageSize
      }, { skipGlobalLoading: true })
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
        },
        error: () => this.setProducts([])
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
              pageSize: q
                ? ListPagination.pickerSearchPageSize
                : ListPagination.pickerBrowsePageSize
            })
            .pipe(finalize(() => (this.productsLoading = false)));
        }),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: res => {
          const found = (res.data?.items ?? [])
            .map(item => this.mapProduct(item))
            .filter((p): p is ProductOption => p !== null);
          this.setProducts(found);
          this.productPickerUsedKeyboard = false;
          this.highlightedProductIndex = this.pickerProducts.length > 0 ? 0 : -1;
          this.scheduleLineProductPickerPosition();
        },
        error: () => this.setProducts([])
      });
  }

  private setProducts(items: ProductOption[]): void {
    this.products = items;
    for (const p of items) this.productCache.set(p.productId, p);
  }

  private mapProduct(raw: Record<string, unknown>): ProductOption | null {
    const productId = Number(raw['productId'] ?? raw['ProductId'] ?? 0);
    const productName = String(raw['productName'] ?? raw['ProductName'] ?? '').trim();
    if (!productId || !productName) return null;
    return {
      productId,
      productName,
      sku: String(raw['sku'] ?? raw['Sku'] ?? '').trim(),
      purchaseCost: Number(raw['purchaseCost'] ?? raw['PurchaseCost'] ?? 0),
      sellingPrice: Number(raw['sellingPrice'] ?? raw['SellingPrice'] ?? 0),
      piecesPerBox: Math.max(1, Number(raw['piecesPerBox'] ?? raw['PiecesPerBox'] ?? 1)),
      piecesPerPack: Math.max(1, Number(raw['piecesPerPack'] ?? raw['PiecesPerPack'] ?? 1)),
      packsPerBox: Math.max(1, Number(raw['packsPerBox'] ?? raw['PacksPerBox'] ?? 1)),
      currentStock: Number(raw['currentStock'] ?? raw['CurrentStock'] ?? 0),
      shortKey: (raw['shortKey'] ?? raw['ShortKey'] ?? null) as string | null,
      serialNo: (raw['serialNo'] ?? raw['SerialNo'] ?? null) as string | null
    };
  }

  private rememberProduct(product: ProductOption): void {
    this.productCache.set(product.productId, product);
  }

  private bindSupplierTypeahead(): void {
    this.supplierQuery$
      .pipe(
        debounceTime(200),
        distinctUntilChanged(),
        switchMap(q => this.lookupsService.searchSuppliers(q)),
        takeUntil(this.destroy$)
      )
      .subscribe(items => {
        this.suppliers = this.lookupsService.mergeNamedOptions(
          this.suppliers,
          items,
          this.form.get('supplierId')?.value
        );
        this.rebuildSelectOptions();
        this.cdr.markForCheck();
      });
  }

  loadLookups(): void {
    this.loadingLookups = true;
    this.supplierQuery$.next('');
    this.lookupsService.getPosLookups().pipe(finalize(() => (this.loadingLookups = false))).subscribe({
      next: data => {
        this.locations = this.normalize(data.locations);
        if (data.paymentMethods?.length) {
          this.paymentMethods = data.paymentMethods
            .map(p => ({
              id: Number(p.id),
              name: String(p.name ?? '')
            }))
            .filter(p => p.id > 0 && p.name);
        }
        if (this.locations.length && !this.form.get('locationId')?.value) {
          this.form.patchValue({ locationId: this.locations[0].id });
        }
        this.rebuildSelectOptions();
        this.cdr.markForCheck();
      },
      error: () => undefined
    });
    this.lookupsService.getLookups().subscribe({
      next: data => {
        if (!data) return;
        this.locations = this.normalize(data.locations);
        this.paymentMethods = (data.paymentMethods ?? [])
          .map(p => ({
            id: Number((p as { id?: number; Id?: number }).id ?? (p as { Id?: number }).Id),
            name: String(
              (p as { name?: string; Name?: string }).name ?? (p as { Name?: string }).Name ?? ''
            )
          }))
          .filter(p => p.id > 0 && p.name);

        if (this.locations.length && !this.form.get('locationId')?.value) {
          this.form.patchValue({ locationId: this.locations[0].id });
        }
        this.rebuildSelectOptions();
        this.cdr.markForCheck();
      },
      error: () => this.loadSuppliersFallback()
    });
  }

  private loadSuppliersFallback(): void {
    this.lookupsService.searchSuppliers().subscribe(items => {
      this.suppliers = this.lookupsService.mergeNamedOptions(
        this.suppliers,
        items,
        this.form.get('supplierId')?.value
      );
      this.rebuildSelectOptions();
      this.cdr.markForCheck();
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
    this.router.navigate(['/transactions/purchases']);
  }

  openList(): void {
    this.router.navigate(['/transactions/purchases'], { queryParams: { view: 'list' } });
  }

  showList(): void {
    this.viewId = null;
    this.viewDetail = null;
    this.editingPurchaseId = null;
    this.editingPurchaseNumber = '';
    this.editingSupplierInvoiceNo = null;
    this.editingHadAttachment = false;
    this.editingExistingDocumentCount = 0;
    this.showForm = false;
    this.clearDocumentSelection();
    this.clearViewDocument();
    this.load();
    setTimeout(() => focusTxnSelector('.txn-list-search'), 0);
  }

  private openCreateForm(): void {
    const draft = this.txnHold.getActiveDraft<PurchaseHoldFormValue>('purchase');
    if (draft) {
      this.applyDraft(draft);
      return;
    }
    this.resetCreateForm();
  }

  private resetCreateForm(successMessage = ''): void {
    this.viewId = null;
    this.viewDetail = null;
    this.editingPurchaseId = null;
    this.editingPurchaseNumber = '';
    this.editingSupplierInvoiceNo = null;
    this.editingHadAttachment = false;
    this.editingExistingDocumentCount = 0;
    this.clearDocumentSelection();
    this.clearViewDocument();
    this.showForm = true;
    this.showAdvanced = false;
    this.showSaveConfirm = false;
    this.activeLineIndex = null;
    this.paymentMode = 'cash';
    this.partialPayAmount = 0;
    this.lastSyncedGrandTotal = 0;
    this.productSearch = '';
    this.productPickerOpen = false;
    this.highlightedProductIndex = -1;
    this.productBrowseOpen = false;
    this.taxManuallyEdited = false;
    this.message = successMessage;
    this.errorMessage = '';
    this.pendingSupplierName = null;
    this.selectedSupplierBalance = null;
    this.editOriginalBalanceAmount = 0;
    this.editOriginalPaidAmount = 0;
    this.editOriginalGrandTotal = 0;
    this.editOriginalSupplierId = null;
    this.form.reset({
      supplierId: null,
      invoiceDate: todayIsoDate(),
      locationId: this.locations.length === 1 ? this.locations[0].id : null,
      discountAmount: 0,
      taxAmount: 0,
      additionalCharges: 0,
      remarks: ''
    });
    this.lines.clear();
    this.lines.push(this.createLine());
    this.syncPaymentsFromMode();
    this.syncAutoTax();
    this.ensureCreateFormDataLoaded();
    this.focusNewBillItemSearch();
  }

  startNew(): void {
    if (this.saving || this.showSaveConfirm) return;
    if (this.viewId) {
      this.router.navigate(['/transactions/purchases']);
      return;
    }
    if (!this.editingPurchaseId && (this.filledLineIndices.length > 0 || this.hasDraftContent())) {
      this.pauseAndNew();
      return;
    }
    this.txnHold.clearActiveDraft('purchase');
    this.resetCreateForm();
  }

  private applyDraft(draft: TxnHoldDraft<PurchaseHoldFormValue>): void {
    this.suppressDraftPersist = true;
    this.suppressReceivedSync = true;
    this.hydrateCancel$.next();

    const draftCopy = JSON.parse(JSON.stringify(draft)) as TxnHoldDraft<PurchaseHoldFormValue>;
    this.viewId = null;
    this.viewDetail = null;
    this.editingPurchaseId = null;
    this.editingPurchaseNumber = '';
    this.editingSupplierInvoiceNo = null;
    this.editingHadAttachment = false;
    this.editingExistingDocumentCount = 0;
    this.showForm = true;
    this.showSaveConfirm = false;
    this.activeLineIndex = null;
    this.showAdvanced = draftCopy.showAdvanced;
    this.paymentMode = draftCopy.paymentMode;
    this.partialPayAmount = draftCopy.partialPayAmount;
    this.taxManuallyEdited = draftCopy.taxManuallyEdited;
    this.productSearch = '';
    this.productPickerOpen = false;
    this.highlightedProductIndex = -1;
    this.productBrowseOpen = false;
    this.message = '';
    this.errorMessage = '';

    const fv = draftCopy.formValue ?? ({} as PurchaseHoldFormValue);
    const restorableLines = this.normalizeHoldPurchaseLines(fv?.lines);
    const hasSupplier = fv.supplierId != null && Number(fv.supplierId) > 0;
    this.pendingSupplierName = !hasSupplier && draftCopy.pendingPartyName?.trim()
      ? draftCopy.pendingPartyName.trim()
      : null;

    this.lines.clear();
    this.form.patchValue(
      {
        supplierId: fv.supplierId ?? null,
        invoiceDate: fv.invoiceDate || todayIsoDate(),
        locationId: fv.locationId ?? (this.locations.length === 1 ? this.locations[0].id : null),
        discountAmount: Number(fv.discountAmount || 0),
        taxAmount: Number(fv.taxAmount || 0),
        additionalCharges: Number(fv.additionalCharges || 0),
        remarks: fv.remarks || ''
      },
      { emitEvent: false }
    );

    try {
      for (const line of restorableLines) {
        const productId = Number(line.productId);
        const existing = this.productCache.get(productId) ?? this.products.find(x => x.productId === productId);
        this.productCache.set(productId, {
          productId,
          productName: line.productName || existing?.productName || '',
          sku: line.sku || existing?.sku || '',
          purchaseCost: Number(line.unitCost ?? existing?.purchaseCost ?? 0),
          sellingPrice: Number(line.retailPrice ?? existing?.sellingPrice ?? 0),
          piecesPerBox: Number(line.packSize ?? existing?.piecesPerBox ?? 1),
          piecesPerPack: Number(line.piecesPerPack ?? existing?.piecesPerPack ?? 1),
          packsPerBox: Number(line.packsPerBox ?? existing?.packsPerBox ?? 1),
          currentStock: line.currentStock ?? existing?.currentStock ?? 0,
          shortKey: line.shortKey ?? existing?.shortKey,
          serialNo: line.serialNo ?? existing?.serialNo
        });
        const qty = Number(line.quantity);
        const unitCost = Number(line.unitCost ?? 0);
        const lineTotalAmount =
          line.lineTotalAmount != null && Number(line.lineTotalAmount) > 0
            ? Number(line.lineTotalAmount)
            : this.lineGrossAmount(qty, unitCost);
        this.lines.push(
          this.fb.group({
            productId: [productId],
            quantity: [qty, [Validators.min(0.0001)]],
            unitCost: [unitCost, [Validators.min(0)]],
            lineTotalAmount: [lineTotalAmount, [Validators.min(0)]],
            tradePrice: [0, [Validators.min(0)]],
            discountAmount: [0, [Validators.min(0)]],
            retailPrice: [Number(line.retailPrice ?? 0), [Validators.min(0)]],
            packsPerBox: [Math.max(1, Number(line.packsPerBox ?? 1)), [Validators.min(1)]],
            piecesPerPack: [Math.max(1, Number(line.piecesPerPack ?? line.packSize ?? 1)), [Validators.min(1)]],
            packSize: [Math.max(1, Number(line.packSize ?? 1)), [Validators.min(1)]]
          })
        );
      }
    } finally {
      this.ensureTrailingEmptyLine();
    }
    this.suppressReceivedSync = false;
    this.syncPaymentsFromMode(true);
    if (!this.taxManuallyEdited) this.syncAutoTax();
    this.hydrateDraftLineProducts();

    this.suppressDraftPersist = false;
    const payload = this.buildDraftPayload();
    if (payload) this.txnHold.saveActiveDraft(payload);
    if (!this.products.length) this.reloadProductBrowse();
    this.cdr.detectChanges();
    setTimeout(() => {
      if (this.filledLineIndices.length > 0) {
        focusLineQuantity(this.filledLineIndices[this.filledLineIndices.length - 1]);
      } else {
        this.focusProductSearch();
      }
    }, 0);
  }

  private collectFilledPurchaseLines(): PurchaseHoldFormValue['lines'] {
    return this.lines.controls
      .map(c => c.getRawValue() as PurchaseHoldFormValue['lines'][number])
      .filter(l => Number(l?.productId) > 0 && Number(l?.quantity) > 0)
      .map(l => {
        const productId = Number(l.productId);
        const p = this.productCache.get(productId) ?? this.products.find(x => x.productId === productId);
        const quantity = Number(l.quantity);
        const unitCost = Number(l.unitCost ?? p?.purchaseCost ?? 0);
        return {
          ...l,
          productId,
          quantity,
          unitCost,
          lineTotalAmount:
            l.lineTotalAmount != null && Number(l.lineTotalAmount) > 0
              ? Number(l.lineTotalAmount)
              : this.lineGrossAmount(quantity, unitCost),
          tradePrice: 0,
          discountAmount: 0,
          retailPrice: Number(l.retailPrice ?? 0),
          packsPerBox: Math.max(1, Number(l.packsPerBox ?? 1)),
          piecesPerPack: Math.max(1, Number(l.piecesPerPack ?? l.packSize ?? 1)),
          packSize: Math.max(1, Number(l.packSize ?? p?.piecesPerBox ?? 1)),
          productName: p?.productName ?? l.productName,
          sku: p?.sku ?? l.sku,
          currentStock: p?.currentStock ?? l.currentStock,
          shortKey: p?.shortKey ?? l.shortKey,
          serialNo: p?.serialNo ?? l.serialNo
        };
      });
  }

  private normalizeHoldPurchaseLines(raw: unknown): PurchaseHoldFormValue['lines'] {
    const list = Array.isArray(raw) ? raw : [];
    const out: PurchaseHoldFormValue['lines'] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const productId = Number(rec['productId'] ?? rec['ProductId'] ?? 0);
      const quantity = Number(rec['quantity'] ?? rec['Quantity'] ?? 0);
      if (!(productId > 0) || !(quantity > 0)) continue;
      const unitCost = Number(rec['unitCost'] ?? rec['UnitCost'] ?? rec['unitPrice'] ?? rec['UnitPrice'] ?? 0);
      const storedTotal = Number(rec['lineTotalAmount'] ?? rec['LineTotalAmount'] ?? 0);
      const packing = this.normalizePacking(
        rec['packsPerBox'] ?? rec['PacksPerBox'],
        rec['piecesPerPack'] ?? rec['PiecesPerPack'],
        rec['packSize'] ?? rec['PackSize']
      );
      out.push({
        productId,
        quantity,
        unitCost,
        lineTotalAmount: storedTotal > 0 ? storedTotal : Math.round(quantity * unitCost * 100) / 100,
        tradePrice: 0,
        discountAmount: 0,
        retailPrice: Number(rec['retailPrice'] ?? rec['RetailPrice'] ?? 0),
        packsPerBox: packing.packs,
        piecesPerPack: packing.pieces,
        packSize: packing.pack,
        productName: String(rec['productName'] ?? rec['ProductName'] ?? ''),
        sku: String(rec['sku'] ?? rec['Sku'] ?? ''),
        currentStock: Number(rec['currentStock'] ?? rec['CurrentStock'] ?? 0),
        shortKey: (rec['shortKey'] ?? rec['ShortKey'] ?? null) as string | null,
        serialNo: (rec['serialNo'] ?? rec['SerialNo'] ?? null) as string | null
      });
    }
    return out;
  }

  /** Reload name/stock for draft lines after Alt+P or page resume. */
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
          this.cdr.markForCheck();
        }
      });
  }

  openView(item: PurchaseListItem): void {
    this.router.navigate(['/transactions/purchases'], { queryParams: { id: item.purchaseId } });
  }

  openEdit(item: PurchaseListItem): void {
    this.router.navigate(['/transactions/purchases'], { queryParams: { edit: item.purchaseId } });
  }

  openEditFromView(): void {
    if (!this.viewId) return;
    this.router.navigate(['/transactions/purchases'], { queryParams: { edit: this.viewId } });
  }

  private openEditById(purchaseId: number, stayOnForm = false): void {
    this.viewId = null;
    this.viewDetail = null;
    if (!stayOnForm) {
      this.showForm = false;
    }
    this.editingPurchaseId = purchaseId;
    this.editingPurchaseNumber = '';
    this.editingSupplierInvoiceNo = null;
    this.editingHadAttachment = false;
    this.editingExistingDocumentCount = 0;
    this.clearDocumentSelection();
    this.clearViewDocument();
    this.loadingDetail = true;
    this.errorMessage = '';
    this.message = '';

    this.api
      .get<Record<string, unknown>>(`/purchases/${purchaseId}`)
      .pipe(finalize(() => (this.loadingDetail = false)))
      .subscribe({
        next: res => {
          const purchase = res.data;
          if (!purchase) {
            this.errorMessage = 'Purchase not found.';
            this.editingPurchaseId = null;
            this.openList();
            return;
          }

          const lines = (purchase['lines'] as Array<Record<string, unknown>> | undefined) ?? [];
          const returnedLines = lines.filter(l => Number(l['returnedQuantity'] ?? l['ReturnedQuantity'] ?? 0) > 0);
          if (returnedLines.length > 0) {
            const names = returnedLines
              .map(l => String(l['productName'] ?? l['ProductName'] ?? 'item'))
              .filter((n, i, arr) => arr.indexOf(n) === i)
              .slice(0, 5);
            const more = returnedLines.length > names.length ? ` (+${returnedLines.length - names.length} more)` : '';
            void this.dialogs.alert(
              `This purchase has returns (${names.join(', ')}${more}). ` +
                'You can still edit cost, packing, payments, and increase qty. ' +
                'You cannot remove those lines or reduce qty below sold/returned pieces.',
              { title: 'Editing purchase with returns', severity: 'warning' }
            );
          }

          this.showForm = true;
          this.applyPurchaseToForm(purchase);
        },
        error: err => {
          this.editingPurchaseId = null;
          this.errorMessage = getApiErrorMessage(err, 'Could not load purchase for edit.');
          this.openList();
        }
      });
  }

  private applyPurchaseToForm(purchase: Record<string, unknown>): void {
    this.suppressReceivedSync = true;
    this.editingPurchaseId = Number(purchase['purchaseId'] ?? this.editingPurchaseId);
    this.editingPurchaseNumber = String(purchase['purchaseNumber'] ?? '');
    const inv = purchase['supplierInvoiceNo'];
    this.editingSupplierInvoiceNo = inv != null && String(inv).trim() ? String(inv).trim() : null;
    this.editingHadAttachment = !!purchase['hasAttachmentDocument'];
    const existingDocs = (purchase['documents'] as Array<unknown> | undefined) ?? [];
    this.editingExistingDocumentCount = existingDocs.length || (this.editingHadAttachment ? 1 : 0);
    this.showAdvanced = false;
    this.showSaveConfirm = false;
    this.activeLineIndex = null;
    this.productSearch = '';
    this.productPickerOpen = false;
    this.taxManuallyEdited = Number(purchase['taxAmount'] ?? 0) > 0;
    this.pendingSupplierName = null;
    this.clearDocumentSelection();

    const dateRaw = String(purchase['invoiceDate'] ?? '');
    const invoiceDate = dateRaw.includes('T') ? dateRaw.slice(0, 10) : dateRaw.slice(0, 10) || todayIsoDate();

    this.form.reset({
      supplierId: Number(purchase['supplierId'] ?? null),
      invoiceDate,
      locationId: Number(purchase['locationId'] ?? null),
      discountAmount: Number(purchase['discountAmount'] ?? 0),
      taxAmount: Number(purchase['taxAmount'] ?? 0),
      additionalCharges: Number(purchase['additionalCharges'] ?? 0),
      remarks: String(purchase['remarks'] ?? '')
    });

    const lines = (purchase['lines'] as Array<Record<string, unknown>> | undefined) ?? [];
    const payments = (purchase['payments'] as Array<Record<string, unknown>> | undefined) ?? [];

    this.lines.clear();
    for (const l of lines) {
      const productId = Number(l['productId'] ?? l['ProductId'] ?? 0);
      const productName = String(l['productName'] ?? l['ProductName'] ?? '');
      const sku = String(l['sku'] ?? l['Sku'] ?? '');
      const pieceQty = Number(l['quantity'] ?? l['Quantity'] ?? 0);
      const packSize = Math.max(1, Number(l['packSize'] ?? l['PackSize'] ?? 1));
      const boxQuantity = Number(l['boxQuantity'] ?? l['BoxQuantity'] ?? 0);
      const boxCost = Number(l['boxCost'] ?? l['BoxCost'] ?? 0);
      const unitCostNet = Number(l['unitCost'] ?? l['UnitCost'] ?? 0);
      const enteredQty =
        packSize > 1
          ? boxQuantity > 0
            ? boxQuantity
            : pieceQty / packSize
          : pieceQty;
      const enteredCost = boxCost > 0 ? boxCost : packSize > 1 ? unitCostNet * packSize : unitCostNet;
      const packing = this.normalizePacking(
        l['packsPerBox'] ?? l['PacksPerBox'],
        l['piecesPerPack'] ?? l['PiecesPerPack'],
        packSize
      );
      const retailPrice = Number(l['retailPrice'] ?? l['RetailPrice'] ?? 0);
      if (productId > 0) {
        const existing = this.productCache.get(productId) ?? this.products.find(x => x.productId === productId);
        this.productCache.set(productId, {
          productId,
          productName: productName || existing?.productName || '',
          sku: sku || existing?.sku || '',
          purchaseCost: enteredCost,
          sellingPrice: retailPrice || existing?.sellingPrice || 0,
          piecesPerBox: packing.pack,
          piecesPerPack: packing.pieces,
          packsPerBox: packing.packs,
          currentStock: existing?.currentStock ?? 0,
          shortKey: existing?.shortKey,
          serialNo: existing?.serialNo
        });
      }
      const qty = enteredQty || 1;
      this.lines.push(
        this.fb.group({
          productId: [productId || null],
          quantity: [qty, [Validators.min(0.0001)]],
          unitCost: [enteredCost, [Validators.min(0)]],
          lineTotalAmount: [this.lineGrossAmount(qty, enteredCost), [Validators.min(0)]],
          tradePrice: [0, [Validators.min(0)]],
          discountAmount: [0, [Validators.min(0)]],
          retailPrice: [retailPrice, [Validators.min(0)]],
          packsPerBox: [packing.packs, [Validators.min(1)]],
          piecesPerPack: [packing.pieces, [Validators.min(1)]],
          packSize: [packing.pack, [Validators.min(1)]]
        })
      );
    }
    this.lines.push(this.createLine());

    const paid = Number(purchase['paidAmount'] ?? 0);
    const balance = Number(purchase['balanceAmount'] ?? 0);
    const grand = Number(purchase['grandTotal'] ?? 0);
    const supplierId = Number(purchase['supplierId'] ?? 0) || null;
    this.editOriginalBalanceAmount = Math.max(0, balance);
    this.editOriginalPaidAmount = Math.max(0, paid);
    this.editOriginalGrandTotal = Math.max(0, grand);
    this.editOriginalSupplierId = supplierId;
    if (paid <= 0) this.paymentMode = 'credit';
    else if (balance > 0.009) this.paymentMode = 'partial';
    else this.paymentMode = 'cash';
    this.partialPayAmount = paid;

    this.suppressReceivedSync = false;
    this.syncPaymentsFromMode(true);
    this.loadSelectedSupplierBalance(supplierId);
    setTimeout(() => this.focusProductSearch(), 0);
  }

  closeView(): void {
    const from = this.route.snapshot.queryParams['from'];
    if (typeof from === 'string' && from.startsWith('reports')) {
      this.router.navigate([`/${from}`]);
      return;
    }
    this.openList();
  }

  cancel(): void {
    if (this.editingPurchaseId) {
      // Do not pause an edit as a new-purchase draft.
      this.showForm = false;
      this.editingPurchaseId = null;
      this.editingPurchaseNumber = '';
      this.editingSupplierInvoiceNo = null;
      this.editingHadAttachment = false;
    this.editingExistingDocumentCount = 0;
      this.clearDocumentSelection();
      this.openList();
      return;
    }
    this.persistActiveDraft();
    this.openList();
  }

  async clearAll(fromToolbar = false): Promise<void> {
    if (this.saving || this.showSaveConfirm) return;
    if (
      this.filledLineIndices.length > 0 ||
      this.hasDraftContent()
    ) {
      if (!(await this.dialogs.confirm(
        fromToolbar
          ? 'Clear this screen and start a new bill?'
          : 'Clear this purchase form? All entered lines will be removed.',
        {
          title: 'Clear Purchase',
          severity: 'warning',
          confirmLabel: 'Clear'
        }
      ))) return;
    }
    await this.resetToNewBill();
  }

  private async resetToNewBill(successMessage = 'Ready for a new bill.'): Promise<void> {
    this.txnHold.clearActiveDraft('purchase');
    this.editingPurchaseId = null;
    this.editingPurchaseNumber = '';
    this.editingSupplierInvoiceNo = null;
    this.editingHadAttachment = false;
    this.editingExistingDocumentCount = 0;
    this.editOriginalBalanceAmount = 0;
    this.editOriginalPaidAmount = 0;
    this.editOriginalGrandTotal = 0;
    this.editOriginalSupplierId = null;
    this.showBillSearch = false;
    this.selectedSupplierBalance = null;
    await this.router.navigate(['/transactions/purchases'], { replaceUrl: true, queryParams: {} });
    this.resetCreateForm();
    await this.ensurePurchaseNavList(true);
    this.message = successMessage;
  }

  toolbarSearch(): void {
    this.showBillSearch = true;
    this.billSearch = '';
    this.billSearchLoading = true;
    this.billSearch$.next('');
    setTimeout(() => {
      const el = document.getElementById('purchase-bill-search-input') as HTMLInputElement | null;
      el?.focus();
    }, 0);
  }

  closeBillSearch(): void {
    this.showBillSearch = false;
  }

  onBillSearchInput(): void {
    this.billSearch$.next(this.billSearch);
  }

  openLastPurchaseCatalog(): void {
    this.showLastPurchaseCatalog = true;
    this.lastPurchaseSearch = '';
    this.lastPurchasePage = 1;
    this.lastPurchaseLoading = true;
    this.lastPurchaseSearch$.next('');
    setTimeout(() => {
      const el = document.getElementById('purchase-last-purchase-search-input') as HTMLInputElement | null;
      el?.focus();
    }, 0);
  }

  closeLastPurchaseCatalog(): void {
    this.showLastPurchaseCatalog = false;
  }

  onLastPurchaseSearchInput(): void {
    this.lastPurchasePage = 1;
    this.lastPurchaseSearch$.next(this.lastPurchaseSearch);
  }

  lastPurchasePrevPage(): void {
    if (this.lastPurchasePage <= 1 || this.lastPurchaseLoading) return;
    this.lastPurchasePage -= 1;
    this.lastPurchaseSearch$.next(this.lastPurchaseSearch);
  }

  lastPurchaseNextPage(): void {
    const maxPage = Math.max(1, Math.ceil(this.lastPurchaseTotal / this.lastPurchasePageSize));
    if (this.lastPurchasePage >= maxPage || this.lastPurchaseLoading) return;
    this.lastPurchasePage += 1;
    this.lastPurchaseSearch$.next(this.lastPurchaseSearch);
  }

  get lastPurchaseMaxPage(): number {
    return Math.max(1, Math.ceil(this.lastPurchaseTotal / this.lastPurchasePageSize));
  }

  get lastPurchasePageLabel(): string {
    return `Page ${this.lastPurchasePage} of ${this.lastPurchaseMaxPage}`;
  }

  selectLastPurchaseRow(row: LastPurchaseRow): void {
    void this.applyLastPurchaseRow(row);
  }

  private async applyLastPurchaseRow(row: LastPurchaseRow): Promise<void> {
    let product = this.productCache.get(row.productId);
    if (!product) {
      try {
        const res = await firstValueFrom(
          this.api.get<Record<string, unknown>>(`/products/${row.productId}`, undefined, { skipGlobalLoading: true })
        );
        const mapped = this.mapProduct(res.data ?? {});
        if (mapped) {
          product = mapped;
          this.rememberProduct(mapped);
        }
      } catch {
        this.errorMessage = 'Could not load product.';
        return;
      }
    }
    if (!product) return;

    const packing = this.normalizePacking(row.packsPerBox, row.piecesPerPack, row.packSize);
    const pack = packing.pack;
    const boxCost = row.boxCost > 0 ? row.boxCost : product.purchaseCost;
    let boxRetail = row.retailPrice;
    if (pack > 1 && boxRetail > 0 && boxRetail <= 50) {
      boxRetail = Math.round(boxRetail * pack * 100) / 100;
    }

    this.commitActiveLineField();
    const existingIdx = this.lines.controls.findIndex(
      (c, i) => !this.isTrailingEmptyRow(i) && Number(c.get('productId')?.value) === row.productId
    );

    if (existingIdx >= 0) {
      const line = this.lines.at(existingIdx);
      const qty = Number(line.get('quantity')?.value || 1);
      line.patchValue({
        unitCost: boxCost,
        lineTotalAmount: this.lineGrossAmount(qty, boxCost),
        tradePrice: 0,
        discountAmount: 0,
        retailPrice: boxRetail > 0 ? boxRetail : Number(line.get('retailPrice')?.value || 0),
        packsPerBox: packing.packs,
        piecesPerPack: packing.pieces,
        packSize: pack
      });
      this.rememberLinePacking(row.productId, packing.packs, packing.pieces);
      this.closeLastPurchaseCatalog();
      this.focusLineAfterAdd(existingIdx);
      return;
    }

    this.ensureTrailingEmptyLine();
    const emptyIdx = this.lines.controls.findIndex((_, i) => this.isTrailingEmptyRow(i));
    const idx = emptyIdx >= 0 ? emptyIdx : this.lines.length - 1;
    const lineRow = this.lines.at(idx);
    if (!lineRow) return;
    const qty = 1;
    lineRow.patchValue({
      productId: row.productId,
      quantity: qty,
      unitCost: boxCost,
      lineTotalAmount: this.lineGrossAmount(qty, boxCost),
      tradePrice: 0,
      discountAmount: 0,
      retailPrice: boxRetail,
      packsPerBox: packing.packs,
      piecesPerPack: packing.pieces,
      packSize: pack
    });
    this.rememberLinePacking(row.productId, packing.packs, packing.pieces);
    this.ensureTrailingEmptyLine();
    this.closeLastPurchaseCatalog();
    this.focusLineAfterAdd(idx);
  }

  private bindLastPurchaseCatalog(): void {
    this.lastPurchaseSearch$
      .pipe(
        debounceTime(200),
        switchMap(() => {
          this.lastPurchaseLoading = true;
          const q = this.lastPurchaseSearch.trim();
          return this.api
            .get<PaginatedList<Record<string, unknown>>>('/purchases/last-purchases', {
              search: q || undefined,
              pageNumber: this.lastPurchasePage,
              pageSize: this.lastPurchasePageSize
            }, { skipGlobalLoading: true })
            .pipe(
              catchError(() => {
                this.errorMessage = 'Could not load last purchase rates.';
                return of({
                  data: {
                    items: [],
                    totalCount: 0,
                    pageNumber: 1,
                    pageSize: this.lastPurchasePageSize,
                    totalPages: 0,
                    hasPrevious: false,
                    hasNext: false
                  }
                });
              }),
              finalize(() => (this.lastPurchaseLoading = false))
            );
        }),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: res => {
          const items = res.data?.items ?? [];
          this.lastPurchaseRows = items
            .map(row => this.mapLastPurchaseRow(row))
            .filter(r => r.productId > 0);
          this.lastPurchaseTotal = Number(res.data?.totalCount ?? this.lastPurchaseRows.length);
        },
        error: () => {
          this.lastPurchaseRows = [];
          this.lastPurchaseTotal = 0;
        }
      });
  }

  private mapLastPurchaseRow(raw: Record<string, unknown>): LastPurchaseRow {
    return {
      productId: Number(raw['productId'] ?? raw['ProductId'] ?? 0),
      productName: String(raw['productName'] ?? raw['ProductName'] ?? '').trim(),
      sku: String(raw['sku'] ?? raw['Sku'] ?? '').trim(),
      boxCost: Number(raw['boxCost'] ?? raw['BoxCost'] ?? 0),
      tradePrice: Number(raw['tradePrice'] ?? raw['TradePrice'] ?? 0),
      extraDiscount: Number(raw['extraDiscount'] ?? raw['ExtraDiscount'] ?? 0),
      retailPrice: Number(raw['retailPrice'] ?? raw['RetailPrice'] ?? 0),
      packSize: Math.max(1, Number(raw['packSize'] ?? raw['PackSize'] ?? 1)),
      packsPerBox: Math.max(1, Number(raw['packsPerBox'] ?? raw['PacksPerBox'] ?? 1)),
      piecesPerPack: Math.max(1, Number(raw['piecesPerPack'] ?? raw['PiecesPerPack'] ?? raw['packSize'] ?? raw['PackSize'] ?? 1)),
      supplierName: String(raw['supplierName'] ?? raw['SupplierName'] ?? '').trim(),
      invoiceDate: String(raw['invoiceDate'] ?? raw['InvoiceDate'] ?? ''),
      purchaseNumber: String(raw['purchaseNumber'] ?? raw['PurchaseNumber'] ?? '').trim()
    };
  }

  selectSearchedBill(item: PurchaseListItem): void {
    this.showBillSearch = false;
    this.openEditById(item.purchaseId, true);
  }

  private bindBillSearch(): void {
    this.billSearch$
      .pipe(
        debounceTime(200),
        switchMap(q => {
          this.billSearchLoading = true;
          return this.api
            .get<PaginatedList<PurchaseListItem>>('/purchases', {
              search: q?.trim() || undefined,
              pageNumber: 1,
              pageSize: 25
            }, { skipGlobalLoading: true })
            .pipe(
              catchError(() => {
                this.errorMessage = 'Cannot load bills. Is the API running?';
                return of({ data: { items: [] as PurchaseListItem[] } });
              }),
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
    await this.ensurePurchaseNavList();
    if (!this.purchases.length) {
      this.errorMessage = 'No saved bills to open.';
      return;
    }
    const idx = this.editingPurchaseId ? this.purchases.findIndex(p => p.purchaseId === this.editingPurchaseId) : -1;
    const target = idx < 0 ? 0 : idx + 1;
    if (target >= this.purchases.length) {
      this.message = 'This is the last bill.';
      return;
    }
    if (!(await this.confirmLeavePurchaseForm())) return;
    this.openEditById(this.purchases[target].purchaseId, true);
  }

  async toolbarNext(): Promise<void> {
    await this.ensurePurchaseNavList();
    if (!this.editingPurchaseId) {
      this.message = 'Save or open a bill first.';
      return;
    }
    const idx = this.purchases.findIndex(p => p.purchaseId === this.editingPurchaseId);
    if (idx <= 0) {
      this.message = 'This is the newest bill.';
      return;
    }
    if (!(await this.confirmLeavePurchaseForm())) return;
    this.openEditById(this.purchases[idx - 1].purchaseId, true);
  }

  toolbarPrint(): void {
    if (this.editingPurchaseId) {
      this.openDigitalReceiptPreview(this.editingPurchaseId, { autoPrint: true });
      return;
    }
    void this.dialogs.alert('Save the purchase first, then print.', { title: 'Print' });
  }

  toolbarSave(): void {
    this.requestSave();
  }

  async toolbarDeleteBill(): Promise<void> {
    if (this.saving || this.navLoading || this.deleting) return;
    if (!this.editingPurchaseId) {
      await this.toolbarClear();
      return;
    }
    await this.deletePurchaseById(
      this.editingPurchaseId,
      this.editingPurchaseNumber,
      () => {
        this.purchases = this.purchases.filter(p => p.purchaseId !== this.editingPurchaseId);
        void this.resetToNewBill('Bill deleted.');
      }
    );
  }

  async deletePurchaseFromList(item: PurchaseListItem): Promise<void> {
    if (this.loading || this.deleting) return;
    await this.deletePurchaseById(item.purchaseId, item.purchaseNumber, () => {
      this.purchases = this.purchases.filter(p => p.purchaseId !== item.purchaseId);
      this.message = `Purchase ${item.purchaseNumber} deleted. Stock and ledger updated.`;
    });
  }

  async deletePurchaseFromView(): Promise<void> {
    if (!this.viewId || this.deleting || this.loadingDetail) return;
    const number = String(this.viewDetail?.['purchaseNumber'] ?? '');
    await this.deletePurchaseById(this.viewId, number, () => {
      this.purchases = this.purchases.filter(p => p.purchaseId !== this.viewId);
      this.closeView();
      this.message = `Purchase ${number || ''} deleted. Stock and ledger updated.`;
    });
  }

  private async deletePurchaseById(
    purchaseId: number,
    purchaseNumber: string,
    onSuccess: () => void
  ): Promise<void> {
    if (!(await this.dialogs.confirm(
      `Delete bill ${purchaseNumber || ''}? Sales will stay. Only this purchase will be removed, and unsold leftover stock / supplier ledger will be reversed.`,
      { title: 'Delete Bill', severity: 'danger', confirmLabel: 'Delete' }
    ))) return;

    this.deleting = true;
    this.errorMessage = '';
    this.api
      .delete<number>(`/purchases/${purchaseId}`)
      .pipe(finalize(() => (this.deleting = false)))
      .subscribe({
        next: () => onSuccess(),
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Could not delete this bill.'))
      });
  }

  async toolbarClear(): Promise<void> {
    await this.clearAll(true);
  }

  private async confirmLeavePurchaseForm(): Promise<boolean> {
    if (this.saving || this.showSaveConfirm || this.navLoading) return false;
    if (this.editingPurchaseId) return true;
    if (this.filledLineIndices.length === 0 && !this.hasDraftContent()) return true;
    return this.dialogs.confirm('Leave this purchase form? Unsaved lines will be lost.', {
      title: 'Open another bill',
      severity: 'warning',
      confirmLabel: 'Leave'
    });
  }

  private ensurePurchaseNavList(force = false): Promise<void> {
    if (!force && this.purchases.length > 0) return Promise.resolve();
    return new Promise(resolve => {
      this.api
        .get<PaginatedList<PurchaseListItem>>('/purchases', { pageNumber: 1, pageSize: 50 }, { skipGlobalLoading: true })
        .subscribe({
          next: res => {
            this.purchases = res.data?.items ?? [];
            resolve();
          },
          error: () => resolve()
        });
    });
  }

  private startNewFormAfterSave(savedMessage: string): void {
    this.txnHold.clearActiveDraft('purchase');
    void this.router.navigate(['/transactions/purchases'], { replaceUrl: true, queryParams: {} }).then(() => {
      this.focusNewBillItemSearch();
    });
    this.resetCreateForm(savedMessage);
  }

  /** Item search on a fresh bill — after the line grid and save dialog have finished updating. */
  private focusNewBillItemSearch(): void {
    const idx = this.trailingLineIndex;
    if (idx >= 0) this.activeLineIndex = idx;
    focusInputWhenReady('purchase-line-product-search');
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
        paymentMethodId: 1,
        accountId: null,
        amount,
        referenceNumber: null
      }
    ];
  }

  get saveConfirmPartyLabel(): string {
    const id = this.form.get('supplierId')?.value;
    const name = this.pendingSupplierName?.trim()
      || (id ? this.suppliers.find(s => s.id === Number(id))?.name : null);
    return name ? `Supplier: ${name}` : 'Supplier: not selected';
  }

  get saveConfirmPaymentSummary(): string {
    if (this.paymentMode === 'credit') return 'On credit';
    if (this.paymentMode === 'partial') {
      return `Partial · ${this.paidTotal.toFixed(2)} now`;
    }
    return `Cash · ${this.paidTotal.toFixed(2)}`;
  }

  requestSave(event?: Event): void {
    event?.preventDefault();
    if (this.saving || this.showSaveConfirm) return;
    if (!this.validateForSave()) return;
    if (this.clientProfile.showSaveConfirm() === false) {
      this.performSave('none');
      return;
    }
    this.showSaveConfirm = true;
  }

  cancelSaveConfirm(): void {
    if (this.saving) return;
    this.showSaveConfirm = false;
  }

  confirmSave(mode: TxnSaveConfirmMode = 'none'): void {
    if (this.saving) return;
    this.performSave(mode || 'none');
  }

  save(): void {
    this.requestSave();
  }

  shareViewDigital(): void {
    if (!this.viewId) return;
    this.openDigitalReceiptPreview(this.viewId);
  }

  printView(): void {
    if (!this.viewId) return;
    this.openDigitalReceiptPreview(this.viewId, { autoPrint: true });
  }

  private finishAfterSave(purchaseId: number, mode: TxnSaveConfirmMode, baseMessage: string): void {
    if (!(purchaseId > 0) || mode === 'none') {
      this.startNewFormAfterSave(baseMessage);
      return;
    }

    if (mode === 'digital') {
      this.openDigitalReceiptPreview(purchaseId);
      this.startNewFormAfterSave('');
      return;
    }

    // Print: prepare PDF preview then open browser print.
    this.openDigitalReceiptPreview(purchaseId, { autoPrint: true });
    this.startNewFormAfterSave('');
  }

  openDigitalReceiptPreview(purchaseId: number, options?: { autoPrint?: boolean }): void {
    const requestId = ++this.pdfPreviewSeq;
    this.pdfPreviewCancel$.next();
    this.closePdfReceiptPreview();
    this.pdfReceiptAutoPrint = !!options?.autoPrint;
    this.pdfReceiptError = '';
    this.pdfReceiptLoading = true;
    this.showPdfReceiptPreview = true;
    this.pdfDocument.prefetchPdfLibs();
    this.cdr.detectChanges();

    this.api
      .get<Record<string, unknown>>(`/purchases/${purchaseId}`)
      .pipe(
        switchMap(purchaseRes => {
          const purchase = purchaseRes.data;
          if (!purchase) throw new Error('Purchase not found.');
          return this.api.get<PdfCompanyInfo>('/settings/company').pipe(
            map(companyRes => ({ purchase, company: companyRes.data ?? { companyName: 'Shop' } })),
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
        }),
        switchMap(({ purchase, company, footer }) => {
          const lines = (purchase['lines'] as Array<Record<string, unknown>> | undefined) ?? [];
          const payments = (purchase['payments'] as Array<Record<string, unknown>> | undefined) ?? [];
          const dateRaw = String(purchase['invoiceDate'] ?? '');
          const invoiceDate = dateRaw ? formatAppDateTime(dateRaw) : todayIsoDate();
          const purchaseNumber = String(purchase['purchaseNumber'] ?? purchaseId);
          return from(this.branding.ensureLogo()).pipe(
            switchMap(logoDataUrl =>
              from(
                this.pdfDocument.buildSaleReceiptPdf(
                  {
                    companyName: String(company.companyName || 'Shop'),
                    tradeName: company.tradeName,
                    address: company.address,
                    city: company.city,
                    phone: company.phone,
                    email: company.email,
                    currencyCode: company.currencyCode || 'PKR',
                    logoDataUrl
                  },
              {
                documentTitle: 'PURCHASE',
                partyHeading: 'SUPPLIER',
                rateHeader: 'UNIT COST',
                saleNumber: purchaseNumber,
                saleDate: invoiceDate,
                customerName: String(purchase['supplierName'] ?? 'Supplier'),
                paymentLabel: payments.length
                  ? String(payments[0]['paymentMethodName'] ?? payments[0]['PaymentMethodName'] ?? '')
                  : null,
                subTotal: Number(purchase['subTotal'] ?? 0),
                discountAmount: Number(purchase['discountAmount'] ?? 0),
                taxAmount: Number(purchase['taxAmount'] ?? 0),
                additionalCharges: Number(purchase['additionalCharges'] ?? 0),
                grandTotal: Number(purchase['grandTotal'] ?? 0),
                paidAmount: Number(purchase['paidAmount'] ?? 0),
                balanceAmount: Number(purchase['balanceAmount'] ?? 0),
                footer,
                lines: lines.map(l => ({
                  productName: String(l['productName'] ?? l['ProductName'] ?? 'Item'),
                  quantity: Number(l['quantity'] ?? l['Quantity'] ?? 0),
                  unitPrice: Number(l['unitCost'] ?? l['UnitCost'] ?? 0),
                  lineTotal: Number(l['lineTotal'] ?? l['LineTotal'] ?? 0)
                }))
              }
                )
              )
            ),
            map(blob => ({
              blob,
              purchaseNumber,
              grandTotal: Number(purchase['grandTotal'] ?? 0)
            }))
          );
        }),
        takeUntil(this.pdfPreviewCancel$),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: ({ blob, purchaseNumber, grandTotal }) => {
          if (requestId !== this.pdfPreviewSeq) return;
          this.showPdfPreview(
            blob,
            `Purchase-${purchaseNumber}.pdf`,
            `Purchase ${purchaseNumber} — Total ${grandTotal.toFixed(2)}`
          );
        },
        error: err => {
          if (requestId !== this.pdfPreviewSeq) return;
          this.pdfReceiptLoading = false;
          this.pdfReceiptError = getApiErrorMessage(err, 'Could not prepare digital purchase PDF.');
          this.cdr.detectChanges();
        }
      });
  }

  private showPdfPreview(blob: Blob, filename: string, shareText: string): void {
    this.pdfReceiptFilename = filename;
    this.pdfReceiptShareText = shareText;
    this.pdfReceiptBlob = blob;
    this.pdfReceiptError = '';
    this.pdfReceiptLoading = false;
    this.showPdfReceiptPreview = true;
    this.cdr.detectChanges();

    setTimeout(() => {
      if (!this.showPdfReceiptPreview || this.pdfReceiptBlob !== blob) return;
      if (this.pdfReceiptObjectUrl) URL.revokeObjectURL(this.pdfReceiptObjectUrl);
      this.pdfReceiptObjectUrl = URL.createObjectURL(blob);
      this.pdfReceiptUrl = this.sanitizer.bypassSecurityTrustResourceUrl(this.pdfReceiptObjectUrl);
      this.cdr.detectChanges();
      setTimeout(() => {
        const frame = document.querySelector('.receipt-preview__frame--pdf') as HTMLIFrameElement | null;
        if (frame && this.pdfReceiptObjectUrl) {
          frame.src = this.pdfReceiptObjectUrl;
        }
        if (this.pdfReceiptAutoPrint) {
          setTimeout(() => this.printPdfReceipt(), 400);
        }
      }, 0);
    }, 50);
  }

  closePdfReceiptPreview(): void {
    if (this.pdfReceiptObjectUrl) {
      URL.revokeObjectURL(this.pdfReceiptObjectUrl);
    }
    this.showPdfReceiptPreview = false;
    this.pdfReceiptLoading = false;
    this.pdfReceiptError = '';
    this.pdfReceiptUrl = null;
    this.pdfReceiptObjectUrl = null;
    this.pdfReceiptBlob = null;
    this.pdfReceiptFilename = '';
    this.pdfReceiptShareText = '';
    this.pdfReceiptSharing = false;
    this.pdfReceiptAutoPrint = false;
  }

  downloadPdfReceipt(): void {
    if (!this.pdfReceiptBlob) return;
    this.pdfShare.downloadPdf(this.pdfReceiptBlob, this.pdfReceiptFilename || 'Purchase.pdf');
  }

  printPdfReceipt(): void {
    if (!this.pdfReceiptObjectUrl) return;
    const win = window.open(this.pdfReceiptObjectUrl, '_blank');
    if (!win) {
      this.errorMessage = 'Pop-up blocked. Allow pop-ups to print, or use Download.';
      return;
    }
    setTimeout(() => {
      try {
        win.focus();
        win.print();
      } catch {
        /* ignore */
      }
    }, 500);
  }

  get whatsappShareHref(): string {
    return whatsAppSendUrl(this.pdfReceiptShareText || 'Purchase invoice');
  }

  onSharePdfClick(event: MouseEvent): void {
    if (!this.pdfReceiptBlob || this.pdfReceiptLoading) {
      event.preventDefault();
      return;
    }
    this.message = 'WhatsApp opened.';
  }

  private validateForSave(): boolean {
    const v = this.form.getRawValue();
    if (!v.supplierId && !this.pendingSupplierName?.trim()) {
      this.form.markAllAsTouched();
      this.errorMessage = 'Please select a supplier.';
      return false;
    }

    if (!this.paymentIncludesOlderBalance && this.paymentMode === 'partial' && this.paidTotal > this.grandTotal) {
      this.errorMessage = 'Payment amount cannot be more than the total.';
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
      this.errorMessage = 'Purchase total must be greater than zero.';
      return false;
    }

    this.errorMessage = '';
    return true;
  }

  private performSave(mode: TxnSaveConfirmMode = 'none'): void {
    if (this.saving) return;

    const v = this.form.getRawValue();
    const lines = (v.lines as Array<Record<string, unknown>>)
      .map(l => {
        const productId = Number(l['productId']);
        const quantity = Number(l['quantity']);
        const unitCost = Number(l['unitCost'] || 0);
        const packSize = this.showTpExtraDiscount
          ? Math.max(1, Number(l['packsPerBox'] || 1) * Number(l['piecesPerPack'] || 1))
          : 1;
        const packsPerBox = this.showTpExtraDiscount ? Math.max(1, Math.round(Number(l['packsPerBox'] || 1))) : 0;
        const piecesPerPack = this.showTpExtraDiscount ? Math.max(1, Math.round(Number(l['piecesPerPack'] || 1))) : 0;
        const retailPrice = this.showTpExtraDiscount
          ? Math.max(0, Number(l['retailPrice'] || 0))
          : 0;
        return {
          productId,
          quantity,
          unitCost,
          tradePrice: 0,
          discountAmount: 0,
          retailPrice,
          packSize,
          packsPerBox,
          piecesPerPack,
          taxAmount: 0
        };
      })
      .filter(l => l.productId > 0 && l.quantity > 0);

    this.saving = true;
    this.message = '';
    this.errorMessage = '';
    const editingId = this.editingPurchaseId;

    const pendingName = this.pendingSupplierName?.trim() || '';
    const resolveSupplierId$ = pendingName
      ? this.api.post<number>('/purchases/quick-supplier', { name: pendingName, phone: null }).pipe(
          map(res => Number(res.data))
        )
      : of(Number(v.supplierId));

    resolveSupplierId$
      .pipe(
        switchMap(supplierId => {
          if (pendingName && supplierId) {
            this.lookupsService.invalidate();
            this.suppliers = [...this.suppliers, { id: supplierId, name: pendingName }].sort((a, b) =>
              a.name.localeCompare(b.name)
            );
            this.rebuildSelectOptions();
            this.pendingSupplierName = null;
          }

          const body = {
            purchaseId: editingId ?? 0,
            supplierId,
            supplierInvoiceNo: editingId ? this.editingSupplierInvoiceNo : null,
            invoiceDate: v.invoiceDate,
            locationId: Number(v.locationId),
            discountAmount: Number(v.discountAmount || 0),
            taxAmount: Number(v.taxAmount || 0),
            additionalCharges: Number(v.additionalCharges || 0),
            remarks: v.remarks || null,
            lines,
            payments: this.buildPayments(),
            keepExistingAttachment: true
          };

          const formData = new FormData();
          formData.append('purchaseJson', JSON.stringify(body));
          for (const file of this.documentFiles) {
            formData.append('documents', file, file.name);
          }

          if (editingId) {
            return this.api.putForm<number>(`/purchases/${editingId}`, formData);
          }
          return this.api.postForm<number>('/purchases', formData);
        }),
        finalize(() => (this.saving = false))
      )
      .subscribe({
        next: res => {
          this.showSaveConfirm = false;
          this.clearDocumentSelection();
          const purchaseId = Number(res.data) || editingId || 0;
          this.finishAfterSave(
            purchaseId,
            mode,
            editingId ? 'Purchase updated successfully.' : 'Purchase saved successfully.'
          );
        },
        error: err => {
          this.showSaveConfirm = false;
          this.errorMessage = getApiErrorMessage(err, editingId ? 'Update failed.' : 'Save failed.');
        }
      });
  }
}
