import { Component, ChangeDetectorRef, ElementRef, HostListener, OnDestroy, OnInit, ViewChild, inject } from '@angular/core';
import { formatMoneyInput, parseMoneyInput } from '../../../shared/utils/money-format';
import { DomSanitizer, SafeHtml, SafeResourceUrl } from '@angular/platform-browser';
import { FormArray, FormBuilder, Validators } from '@angular/forms';
import { ActivatedRoute, NavigationEnd, Router } from '@angular/router';
import { finalize, switchMap, of, map, from, Subject, debounceTime, distinctUntilChanged, takeUntil, forkJoin, catchError, filter, firstValueFrom } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { ExportPrintService } from '../../../core/services/export-print.service';
import { SaleReceiptService } from '../../../core/services/sale-receipt.service';
import { PdfDocumentService, PdfCompanyInfo } from '../../../core/services/pdf-document.service';
import { PdfShareService, whatsAppSendUrl } from '../../../core/services/pdf-share.service';
import { LookupsService } from '../../../core/services/lookups.service';
import { ClientProfileService } from '../../../core/services/client-profile.service';
import { CompanyBrandingService } from '../../../core/services/company-branding.service';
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
  focusInputWhenReady,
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
  findBestProductMatch,
  findImmediateEnterMatch,
  parseProductSearchMode,
  productSearchPlaceholder,
  ProductSearchMode,
  serialsMatch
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
  purchaseCost: number;
  lastGrossCost?: number;
  lastTpPercent?: number;
  lastExtraPerUnit?: number;
  lastRetailPrice?: number;
  piecesPerBox?: number;
  piecesPerPack?: number;
  packsPerBox?: number;
  currentStock: number;
  shortKey?: string | null;
  serialNo?: string | null;
  /** Open purchase lot — one picker row per batch when packing sale is on. */
  inventoryLayerId?: number;
  /** Same box cost / TP / extra / retail — stock merged on sale picker. */
  batchGroupKey?: string;
  /** Gross cost per box from that purchase (as on purchase bill, before TP). */
  layerBoxCost?: number;
  layerTpPercent?: number;
  layerExtraPerBox?: number;
}

interface ProductSaleBatch {
  inventoryLayerId: number;
  receivedDate: string;
  remainingQuantity: number;
  retailPrice: number;
  unitCost: number;
  leftover?: number;
}

type SaleUnit = 'piece' | 'pack' | 'box';
type SaleLineField = 'saleUnit' | 'quantity' | 'unitPrice' | 'discountAmount';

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
  /** FIFO purchase lots (remaining + packet retail) for packing / batch pricing. */
  private readonly batchCache = new Map<number, ProductSaleBatch[]>();
  /** Picker rows keyed by product or lot (L123). */
  private readonly pickerOptionCache = new Map<string, ProductOption>();
  private applyingBatchQty = false;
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
  private readonly branding = inject(CompanyBrandingService);
  allowNegativeStock = false;
  pendingPrintSaleId: number | null = null;

  loading = false;
  exporting = false;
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
  private readonly listReload$ = new Subject<void>();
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
  pdfReceiptError = '';
  pdfReceiptUrl: SafeResourceUrl | null = null;
  private pdfReceiptObjectUrl: string | null = null;
  pdfReceiptBlob: Blob | null = null;
  pdfReceiptFilename = '';
  pdfReceiptShareText = '';
  pdfReceiptSharing = false;
  private readonly pdfPreviewCancel$ = new Subject<void>();
  private pdfPreviewSeq = 0;

  paymentMode: PaymentMode = 'cash';
  partialPayAmount = 0;
  private lastSyncedGrandTotal = 0;
  /** Book layout: keep Received = amount due until the cashier edits Received. */
  private receivedAmountTouched = false;
  private suppressReceivedSync = false;
  productSearch = '';
  productPickerOpen = false;
  highlightedProductIndex = -1;
  /** Query the open dropdown was loaded for. Enter must not use a stale list. */
  private productSearchApplied = '';
  private productPickerUsedKeyboard = false;
  productBrowseOpen = false;
  productsLoading = false;
  private readonly destroy$ = new Subject<void>();
  private readonly hydrateCancel$ = new Subject<void>();
  private suppressDraftPersist = false;
  pausedSalesList: TxnHoldDraft<SaleHoldFormValue>[] = [];
  private readonly productQuery$ = new Subject<string>();
  private readonly customerQuery$ = new Subject<string>();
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
    this.bindProductTypeahead();
    this.bindCustomerTypeahead();
    this.loadLookups();
    this.loadAppSettings();
    this.loadCompanyProfile();
    this.clientProfile.load();
    this.bindCustomerBalance();
    this.bindBillSearch();
    this.bindListReload();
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
    this.form.get('locationId')?.valueChanges.pipe(
      distinctUntilChanged(),
      takeUntil(this.destroy$)
    ).subscribe(() => {
      this.batchCache.clear();
      this.pickerOptionCache.clear();
      if (this.showForm) this.reloadProductBrowse();
    });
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

  get showLineDiscount(): boolean {
    return this.clientProfile.showLineDiscount();
  }

  get isPercentLineDiscount(): boolean {
    return this.clientProfile.isPercentLineDiscount();
  }

  get showLineCost(): boolean {
    return this.clientProfile.showLineCost() || this.showPurchasePacking;
  }

  get showPurchasePacking(): boolean {
    return this.clientProfile.showPurchaseTpExtraDiscount();
  }

  /** Live bill profit on the sale form when profit is enabled in settings. */
  get showBillProfit(): boolean {
    return this.showProfit;
  }

  /** Each purchase lot sells at its own Retail (the price printed on the packet). */
  get useBatchRetail(): boolean {
    return this.showPurchasePacking || this.clientProfile.isPurchaseBatchPricing();
  }

  get lineDiscHeader(): string {
    return this.isPercentLineDiscount ? 'Disc %' : 'Disc Rs';
  }

  productPack(productId: number | null | undefined): number {
    if (!productId) return 1;
    const p = this.productCache.get(Number(productId)) ?? this.products.find(x => x.productId === productId);
    const piecesPerPack = Math.max(1, Number(p?.piecesPerPack || 1));
    const packsPerBox = Math.max(1, Number(p?.packsPerBox || 1));
    const stored = Math.max(1, Number(p?.piecesPerBox || 0));
    const computed = piecesPerPack * packsPerBox;
    return Math.max(stored, computed, 1);
  }

  productPiecesPerPack(productId: number | null | undefined): number {
    if (!productId) return 1;
    const p = this.productCache.get(Number(productId)) ?? this.products.find(x => x.productId === productId);
    const n = Number(p?.piecesPerPack || 1);
    return n < 1 ? 1 : n;
  }

  productPacksPerBox(productId: number | null | undefined): number {
    if (!productId) return 1;
    const p = this.productCache.get(Number(productId)) ?? this.products.find(x => x.productId === productId);
    const n = Number(p?.packsPerBox || 1);
    return n < 1 ? 1 : n;
  }

  private saleUnitFactor(productId: number | null | undefined, unit: string): number {
    const u = String(unit || 'piece');
    if (u === 'pack') return this.productPiecesPerPack(productId);
    if (u === 'box') return this.productPack(productId);
    return 1;
  }

  lineCanSellPack(index: number): boolean {
    if (!this.showPurchasePacking) return false;
    const productId = this.lines.at(index)?.get('productId')?.value;
    return this.productPiecesPerPack(productId) > 1;
  }

  lineCanSellBox(index: number): boolean {
    if (!this.showPurchasePacking) return false;
    return this.productPack(this.lines.at(index)?.get('productId')?.value) > 1;
  }

  lineHasSaleUnits(index: number): boolean {
    return this.lineCanSellPack(index) || this.lineCanSellBox(index);
  }

  /** Show Pack/Box buttons whenever packing feature is on (even if product not configured yet). */
  showSaleUnitChooser(index: number): boolean {
    return this.showPurchasePacking && !!this.lines.at(index)?.get('productId')?.value;
  }

  lineSaleUnit(index: number): SaleUnit {
    const raw = String(this.lines.at(index)?.get('saleUnit')?.value || 'piece');
    if (raw === 'pack' || raw === 'box') return raw;
    return 'piece';
  }

  lineSaleUnitLabel(index: number): string {
    const u = this.lineSaleUnit(index);
    if (u === 'pack') return 'Packet';
    if (u === 'box') return 'Box';
    return 'Piece';
  }

  /**
   * Purchase and stock adjustment already store cost and retail per piece.
   * Do not divide by pieces-per-box again (39 per piece in a 64-pack was becoming 0.61).
   */
  private asPerPiece(amount: number, _productId: number | null): number {
    return amount > 0 ? amount : 0;
  }

  private productCostPerPiece(productId: number | null): number {
    return this.asPerPiece(this.productCost(productId), productId);
  }

  linePurchaseBreakdown(index: number): { gross: number; net: number; tp: number; extra: number; tpPercent: number } {
    const line = this.lines.at(index);
    const empty = { gross: 0, net: 0, tp: 0, extra: 0, tpPercent: 0 };
    if (!line) return empty;
    const productId = Number(line.get('productId')?.value || 0);
    if (!productId) return empty;
    const factor = this.saleUnitFactor(productId, this.lineSaleUnit(index));
    const layerOpt = this.getLinePickerOption(index);
    if (layerOpt && Number(layerOpt.layerBoxCost || 0) > 0) {
      const pack = this.productPack(productId);
      const tpPercent = Math.min(100, Math.max(0, Number(layerOpt.layerTpPercent || 0)));
      const extraEach = pack > 1
        ? Math.round((Number(layerOpt.layerExtraPerBox || 0) / pack) * 10000) / 10000
        : Number(layerOpt.layerExtraPerBox || 0);
      const grossEach = pack > 1
        ? Math.round((Number(layerOpt.layerBoxCost) / pack) * 10000) / 10000
        : Number(layerOpt.layerBoxCost);
      const gross = Math.round(grossEach * factor * 100) / 100;
      const tp = Math.round(gross * tpPercent / 100 * 100) / 100;
      const extra = Math.round(extraEach * factor * 100) / 100;
      const net = Math.round((gross - tp - extra) * 100) / 100;
      return { gross, net, tp, extra, tpPercent };
    }
    const lot = this.lineOpenBatch(index);
    if (lot && Number(lot.unitCost) > 0) {
      const net = Math.round(this.asPerPiece(Number(lot.unitCost), productId) * factor * 100) / 100;
      return { gross: net, net, tp: 0, extra: 0, tpPercent: 0 };
    }
    const p = this.productCache.get(productId) ?? this.products.find(x => x.productId === productId);
    const tpPercent = Math.min(100, Math.max(0, Number(p?.lastTpPercent || 0)));
    const extraEach = this.asPerPiece(Number(p?.lastExtraPerUnit || 0), productId);
    let grossEach = this.asPerPiece(Number(p?.lastGrossCost || 0), productId);
    if (grossEach <= 0) {
      const netEach = this.productCostPerPiece(productId);
      grossEach = tpPercent > 0 && tpPercent < 100
        ? Math.round((netEach / (1 - tpPercent / 100)) * 10000) / 10000
        : netEach + extraEach;
    }
    const gross = Math.round(grossEach * factor * 100) / 100;
    const tp = Math.round(gross * tpPercent / 100 * 100) / 100;
    const extra = Math.round(extraEach * factor * 100) / 100;
    const net = Math.round((gross - tp - extra) * 100) / 100;
    return { gross, net, tp, extra, tpPercent };
  }

  /** Net purchase cost after TP + Extra, for the selected sale unit. */
  lineNetCost(index: number): number {
    return this.linePurchaseBreakdown(index).net;
  }

  private lineUnitShort(index: number): string {
    const u = this.lineSaleUnitLabel(index);
    if (u === 'Piece') return 'pc';
    if (u === 'Packet') return 'pkt';
    if (u === 'Box') return 'box';
    return u.toLowerCase();
  }

  private lineRetailForUnit(index: number): number {
    const productId = Number(this.lines.at(index)?.get('productId')?.value || 0);
    if (!productId) return 0;
    const factor = this.saleUnitFactor(productId, this.lineSaleUnit(index));
    return Math.round(this.lineRetailPerPiece(index) * factor * 100) / 100;
  }

  private priceMatchesAnyUnitRetail(index: number, price: number): boolean {
    const productId = Number(this.lines.at(index)?.get('productId')?.value || 0);
    const perPiece = this.lineRetailPerPiece(index);
    if (!productId || !(perPiece > 0) || !(price > 0)) return false;
    return (['piece', 'pack', 'box'] as SaleUnit[]).some(unit => {
      const retail = Math.round(perPiece * this.saleUnitFactor(productId, unit) * 100) / 100;
      return Math.abs(price - retail) <= 0.02;
    });
  }

  linePurchaseCostText(index: number): string {
    const u = this.lineUnitShort(index);
    const b = this.linePurchaseBreakdown(index);
    const parts: string[] = [];

    parts.push(`Buy ${b.gross.toFixed(2)}/${u}`);
    if (b.tpPercent > 0) {
      parts.push(`TP ${b.tp.toFixed(2)} (${b.tpPercent}%)`);
    }
    if (b.extra > 0.009) {
      parts.push(`Extra ${b.extra.toFixed(2)}`);
    }
    if (b.gross > b.net + 0.009) {
      parts.push(`After disc ${b.net.toFixed(2)}/${u}`);
    }

    const retail = this.lineRetailForUnit(index);
    if (retail > 0) {
      parts.push(`Retail ${retail.toFixed(2)}/${u}`);
    }

    const salePrice = Number(this.lines.at(index)?.get('unitPrice')?.value || 0);
    if (salePrice > 0) {
      parts.push(`Sale ${salePrice.toFixed(2)}/${u}`);
    }

    return parts.join(' · ');
  }

  setLineSaleUnit(index: number, unit: SaleUnit): void {
    const line = this.lines.at(index);
    if (!line) return;
    if (unit === 'pack' && !this.lineCanSellPack(index)) {
      this.errorMessage = 'Packet is off until product has Pieces/packet (Setup → Products).';
      line.patchValue({ saleUnit: 'piece' });
      this.applyRetailPriceForUnit(index);
      return;
    }
    if (unit === 'box' && !this.lineCanSellBox(index)) {
      this.errorMessage = 'Box is off until product has Packets/box (Setup → Products).';
      line.patchValue({ saleUnit: 'piece' });
      this.applyRetailPriceForUnit(index);
      return;
    }
    this.errorMessage = '';
    const currentPrice = Number(line.get('unitPrice')?.value || 0);
    const keepTypedPrice = currentPrice > 0 && !this.priceMatchesAnyUnitRetail(index, currentPrice);
    line.patchValue({ saleUnit: unit });
    if (keepTypedPrice) {
      // Changing Piece/Packet/Box is not extra qty — keep one row and the typed price.
      this.writeLineFieldInput(index, 'unitPrice', currentPrice);
      this.syncLineDiscountFromPercent(index);
    } else {
      this.applyRetailPriceForUnit(index);
    }
    this.refreshStockWarning();
  }

  onSaleUnitChanged(index: number): void {
    this.setLineSaleUnit(index, this.lineSaleUnit(index));
  }

  linePieceQty(line: {
    productId?: number | null;
    quantity?: number;
    saleUnit?: string;
  }): number {
    const qty = Number(line.quantity || 0);
    return qty * this.saleUnitFactor(line.productId, String(line.saleUnit || 'piece'));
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
    this.pdfPreviewCancel$.next();
    this.pdfPreviewCancel$.complete();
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

  get canPauseCurrentBill(): boolean {
    return !this.saving && !this.showSaveConfirm && !this.editingSaleId
      && (this.filledLineIndices.length > 0 || this.hasDraftContent());
  }

  private hasDraftContent(): boolean {
    if (this.filledLineIndices.length > 0) return true;
    const v = this.form.getRawValue() as SaleHoldFormValue;
    if (v.customerId || this.pendingCustomerName?.trim()) return true;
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
    const lines = this.collectFilledSaleLines();
    if (!lines.length) return null;

    const v = this.form.getRawValue() as SaleHoldFormValue;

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
    return productSearchPlaceholder(this.productSearchMode, this.clientProfile.productSerialSearchWord());
  }

  get productSerialSearchWord(): string {
    return this.clientProfile.usesShortNameForSerial() ? 'short name' : 'serial';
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
        inventoryLayerId: p.inventoryLayerId ?? 0,
        batchGroupKey: p.batchGroupKey,
        productName: p.inventoryLayerId || p.batchGroupKey
          ? `${p.productName} · ${this.productPickerMeta(p)}`
          : p.productName,
        sku: p.sku,
        serialNo: p.serialNo ?? null,
        stock: p.currentStock,
        price: this.pickerDisplayPrice(p)
      }));
  }

  productPickerMeta(p: ProductOption): string {
    if (!p.inventoryLayerId && !p.batchGroupKey) return '';
    const pack = this.productPack(p.productId);
    const pieceRetail = Number(p.lastRetailPrice || 0);
    const boxCost = Number(p.layerBoxCost || 0);
    // Purchase rows have a box cost, so show the carton price. Stock adjustments are already per piece.
    const retailShown = boxCost > 0 && pack > 1
      ? Math.round(pieceRetail * pack * 100) / 100
      : pieceRetail;
    const costShown = boxCost > 0 ? boxCost : Number(p.purchaseCost || 0);
    return `Cost ${costShown.toFixed(0)} · Retail ${retailShown.toFixed(0)} · Stock ${p.currentStock} pc`;
  }

  pickerDisplayPrice(p: ProductOption): number {
    const retail = Number(p.lastRetailPrice || p.sellingPrice || 0);
    const pack = this.productPack(p.productId);
    if (this.showPurchasePacking && pack > 1 && Number(p.layerBoxCost || 0) > 0) {
      return Math.round(retail * pack * 100) / 100;
    }
    return retail;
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

  lineCostAmount(index: number): number {
    const line = this.lines.at(index);
    if (!line || this.isTrailingEmptyRow(index) || !this.isLineFilled(line.value)) return 0;
    const qty = Number(line.get('quantity')?.value || 0);
    return Math.round(this.linePurchaseBreakdown(index).net * qty * 100) / 100;
  }

  get billCost(): number {
    return this.filledLineIndices.reduce((sum, i) => sum + this.lineCostAmount(i), 0);
  }

  /** Sale (after line + bill discount, before tax) minus net purchase cost. */
  get billProfit(): number {
    return Math.round((this.subTotal - this.invoiceDiscount - this.billCost) * 100) / 100;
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
    if (this.paymentMode === 'credit') return 0;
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
      selectedName: [''],
      inventoryLayerId: [null as number | null],
      batchGroupKey: [null as string | null],
      quantity: [1, [Validators.min(0.0001)]],
      unitPrice: [0, [Validators.min(0)]],
      discountAmount: [0, [Validators.min(0)]],
      discountPercent: [0, [Validators.min(0)]],
      saleUnit: ['piece' as SaleUnit]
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
    this.syncLineDiscountFromPercent(index);
    this.ensureTrailingEmptyLine();
    this.refreshStockWarning();
    void this.syncBatchPricing(index);
  }

  /** Total qty in pieces for a product across all sale lines. */
  totalQtyForProduct(productId: number): number {
    if (!productId) return 0;
    let sum = 0;
    for (let i = 0; i < this.lines.length; i++) {
      if (this.isTrailingEmptyRow(i)) continue;
      const line = this.lines.at(i).value;
      if (Number(line.productId) === productId) {
        sum += this.linePieceQty(line);
      }
    }
    return sum;
  }

  totalQtyForLayer(inventoryLayerId: number): number {
    if (!inventoryLayerId) return 0;
    let sum = 0;
    for (let i = 0; i < this.lines.length; i++) {
      if (this.isTrailingEmptyRow(i)) continue;
      const line = this.lines.at(i).value;
      if (Number(line.inventoryLayerId) === inventoryLayerId) {
        sum += this.linePieceQty(line);
      }
    }
    return sum;
  }

  totalQtyForBatchGroup(productId: number, batchGroupKey: string): number {
    const gk = batchGroupKey.trim();
    if (!productId || !gk) return 0;
    let sum = 0;
    for (let i = 0; i < this.lines.length; i++) {
      if (this.isTrailingEmptyRow(i)) continue;
      const line = this.lines.at(i).value;
      if (Number(line.productId) !== productId) continue;
      if (String(line.batchGroupKey || '').trim() !== gk) continue;
      sum += this.linePieceQty(line);
    }
    return sum;
  }

  layerStockAvailable(inventoryLayerId: number): number {
    const opt =
      this.pickerOptionCache.get(`L${inventoryLayerId}`)
      ?? this.products.find(p => p.inventoryLayerId === inventoryLayerId);
    return Number(opt?.currentStock || 0);
  }

  batchGroupStockAvailable(productId: number, batchGroupKey: string): number {
    const gk = batchGroupKey.trim();
    if (!gk || !productId) return 0;
    const opt =
      this.pickerOptionCache.get(`G${productId}|${gk}`)
      ?? this.products.find(p => p.productId === productId && p.batchGroupKey === gk);
    return Number(opt?.currentStock || 0);
  }

  isLineStockExceeded(index: number): boolean {
    if (this.allowNegativeStock || this.isTrailingEmptyRow(index)) return false;
    const lineCtrl = this.lines.at(index);
    const productId = Number(lineCtrl.get('productId')?.value);
    if (!productId) return false;
    const layerId = Number(lineCtrl.get('inventoryLayerId')?.value || 0);
    if (layerId > 0) {
      const available = this.layerStockAvailable(layerId);
      const needed = this.totalQtyForLayer(layerId);
      return needed > available + 1e-9;
    }
    const groupKey = String(lineCtrl.get('batchGroupKey')?.value || '').trim();
    if (groupKey) {
      const available = this.batchGroupStockAvailable(productId, groupKey);
      const needed = this.totalQtyForBatchGroup(productId, groupKey);
      return needed > available + 1e-9;
    }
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
    this.productPickerUsedKeyboard = false;
    this.productQuery$.next(this.productSearch.trim());
    this.highlightedProductIndex = -1;
    this.scheduleLineProductPickerPosition();
  }

  onHeaderSelectOpenChange(open: boolean): void {
    if (open) {
      this.dismissProductPicker();
      if (!this.customers.length) this.customerQuery$.next('');
    }
  }

  onCustomerSearch(query: string): void {
    this.customerQuery$.next(query);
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

  private findLocalProduct(query: string, pool: ProductOption[] = this.products): ProductOption | undefined {
    const match = findBestProductMatch(pool, query, this.productSearchMode);
    if (!match) return undefined;
    if (this.productSearchMode !== 'Name' && serialsMatch(match.serialNo, query)) {
      return match;
    }
    if (!this.hasSellableStock(match)) return undefined;
    return match;
  }

  onProductSearchKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (this.productPickerOpen) {
        const list = this.pickerProducts;
        if (!list.length) return;
        this.productPickerUsedKeyboard = true;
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
        this.productPickerUsedKeyboard = true;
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
    const q = this.productSearch.trim();

    // Arrow keys chose a row. The mouse resting on the list must not.
    if (this.productPickerUsedKeyboard && this.productPickerOpen && list.length) {
      const pickIdx = this.highlightedProductIndex >= 0 ? this.highlightedProductIndex : 0;
      const chosen = list[pickIdx];
      if (chosen) this.addProductFromPicker(chosen);
      return;
    }

    if (q) {
      const fresh = this.productSearchApplied === q;
      const pool = fresh && list.length ? list : this.products;
      const exact =
        findImmediateEnterMatch(pool, q, this.productSearchMode) ??
        findImmediateEnterMatch(this.products, q, this.productSearchMode);
      if (exact) {
        this.addProductFromPicker(exact);
        return;
      }

      if (fresh) {
        const best = findBestProductMatch(list, q, this.productSearchMode);
        if (best) {
          this.addProductFromPicker(best);
          return;
        }
        if (list.length) {
          this.highlightedProductIndex = -1;
          this.productPickerOpen = true;
          this.errorMessage = `Several products match "${q}". Pick the correct one from the list.`;
          this.scheduleLineProductPickerPosition();
          return;
        }
      }

      this.resolveProductSearchAndAdd();
      return;
    }

    if (this.productPickerOpen && list.length) {
      const pickIdx = this.highlightedProductIndex >= 0 ? this.highlightedProductIndex : 0;
      const chosen = list[pickIdx];
      if (chosen) this.addProductFromPicker(chosen);
      return;
    }

    if (this.filledLineIndices.length > 0) {
      this.activeLineIndex = null;
      this.focusAfterLines();
    }
  }

  addProductFromPicker(product: ProductOption): void {
    void this.addProductFromPickerAsync(product);
  }

  private async addProductFromPickerAsync(product: ProductOption): Promise<void> {
    const productId = Number(product.productId);
    if (!productId) {
      this.errorMessage = 'Could not add product — invalid product id.';
      return;
    }

    this.rememberProduct(product);
    this.commitActiveLineField();
    const layerId = Number(product.inventoryLayerId || 0);
    const groupKey = this.useBatchRetail ? this.batchGroupKeyFromProduct(product) : '';
    let existingIdx = -1;
    if (this.useBatchRetail) {
      if (layerId > 0) {
        existingIdx = this.findLineToIncrement(productId, layerId);
      } else if (groupKey) {
        existingIdx = this.findLineToIncrementByGroup(productId, groupKey);
      }
    }
    if (existingIdx < 0) {
      existingIdx = this.lines.controls.findIndex((c, i) => {
        if (this.isTrailingEmptyRow(i)) return false;
        if (Number(c.get('productId')?.value) !== productId) return false;
        if (groupKey) {
          return String(c.get('batchGroupKey')?.value || '').trim() === groupKey;
        }
        if (layerId > 0) return Number(c.get('inventoryLayerId')?.value) === layerId;
        return !Number(c.get('inventoryLayerId')?.value) && !String(c.get('batchGroupKey')?.value || '').trim();
      });
    }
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
      this.applyRetailPriceForUnit(existingIdx);
    this.dismissProductPicker();
    this.refreshStockWarning();
    void this.syncBatchPricing(existingIdx);
    this.syncPaymentsFromMode();
    this.cdr.detectChanges();
    this.focusLineAfterAdd(existingIdx);
    return;
    }

    this.ensureTrailingEmptyLine();
    const emptyIdx = this.lines.controls.findIndex((_, i) => this.isTrailingEmptyRow(i));
    const idx = emptyIdx >= 0 ? emptyIdx : this.lines.length - 1;
    const row = this.lines.at(idx);
    if (!row) {
      this.errorMessage = 'Could not add product. Please try again.';
      return;
    }
    row.patchValue({
      productId,
      selectedName: product.productName,
      inventoryLayerId: layerId > 0 ? layerId : null,
      batchGroupKey: groupKey || null,
      quantity: 1,
      unitPrice: Number(product.sellingPrice) || 0,
      discountAmount: 0,
      discountPercent: 0,
      saleUnit: 'piece'
    });
    this.applyRetailPriceForUnit(idx);
    this.writeLineFieldInput(idx, 'unitPrice', Number(row.get('unitPrice')?.value || 0));
    this.ensureTrailingEmptyLine();
    this.dismissProductPicker();
    this.refreshStockWarning();
    this.syncPaymentsFromMode();
    this.cdr.detectChanges();
    this.focusLineAfterAdd(idx);
    if (!(this.lineRetailPerPiece(idx) > 0)) {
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
    this.fetchPickerProducts(q)
      .pipe(finalize(() => (this.resolvingProductSearch = false)))
      .subscribe({
        next: items => {
          this.productSearchApplied = q;
          this.setProducts(items);
          this.productPickerOpen = true;
          this.productPickerUsedKeyboard = false;
          const match = findBestProductMatch(items, q, this.productSearchMode);
          if (match) {
            this.addProductFromPicker(match);
            return;
          }
          this.highlightedProductIndex = -1;
          this.scheduleLineProductPickerPosition();
          this.errorMessage = items.length
            ? `Several products match "${q}". Pick the correct one from the list or type the full name.`
            : `No product found for "${q}".`;
        },
        error: () => (this.errorMessage = `No product found for "${q}".`)
      });
  }

  private lineFieldOrder(index?: number): SaleLineField[] {
    const rest: SaleLineField[] = this.showLineDiscount
      ? ['quantity', 'unitPrice', 'discountAmount']
      : ['quantity', 'unitPrice'];
    if (this.showPurchasePacking && (index == null || this.showSaleUnitChooser(index))) {
      return ['saleUnit', ...rest];
    }
    return rest;
  }

  private applyRetailPriceForUnit(index: number): void {
    const line = this.lines.at(index);
    if (!line) return;
    const productId = Number(line.get('productId')?.value || 0);
    const retail = this.lineRetailPerPiece(index);
    if (!(retail > 0)) return;
    const factor = this.saleUnitFactor(productId, this.lineSaleUnit(index));
    const price = Math.round(retail * factor * 100) / 100;
    line.patchValue({ unitPrice: price });
    this.writeLineFieldInput(index, 'unitPrice', price);
    this.syncLineDiscountFromPercent(index);
  }

  onLineEnter(index: number, field: SaleLineField): void {
    if (field === 'saleUnit') {
      this.activeLineIndex = index;
      focusLineField(index, 'quantity');
      return;
    }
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

    if (field === 'unitPrice' && this.showLineDiscount) {
      this.activeLineIndex = index;
      focusLineField(index, 'discountAmount');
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

  onLineTab(index: number, field: SaleLineField, event: Event): void {
    const e = event as KeyboardEvent;
    if (e.shiftKey) return;
    e.preventDefault();
    this.onLineEnter(index, field);
  }

  onLineFieldKeydown(event: KeyboardEvent, index: number): void {
    const field = ((event.target as HTMLElement).getAttribute('data-line-field') || 'quantity') as SaleLineField;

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
        /[0-9.,]/.test(event.key) ||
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
    if (field !== 'saleUnit' && field !== 'quantity' && field !== 'unitPrice' && field !== 'discountAmount') return;
    const index = Number(target?.getAttribute('data-line-index'));
    if (!Number.isFinite(index)) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    this.moveLineGrid(index, field as SaleLineField, key);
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

  private moveLineGrid(
    index: number,
    field: SaleLineField,
    key: string
  ): void {
    const filled = this.filledLineIndices;
    const pos = filled.indexOf(Number(index));
    if (pos < 0) return;
    const fields = this.lineFieldOrder(index);
    const fieldPos = fields.indexOf(field);
    if (fieldPos < 0) return;

    if (key === 'ArrowLeft') {
      if (fieldPos > 0) {
        this.activeLineIndex = index;
        focusLineField(index, fields[fieldPos - 1]);
        return;
      }
      if (pos > 0) {
        const prev = filled[pos - 1];
        this.activeLineIndex = prev;
        const prevFields = this.lineFieldOrder(prev);
        this.focusLineGridField(prev, prevFields[prevFields.length - 1] || 'quantity');
      }
      return;
    }

    if (key === 'ArrowRight') {
      if (fieldPos < fields.length - 1) {
        this.activeLineIndex = index;
        this.focusLineGridField(index, fields[fieldPos + 1]);
        return;
      }
      if (pos < filled.length - 1) {
        const next = filled[pos + 1];
        this.activeLineIndex = next;
        this.focusLineGridField(next, this.lineFieldOrder(next)[0] || 'quantity');
        return;
      }
      this.focusProductSearch();
      return;
    }

    if (key === 'ArrowUp') {
      if (pos > 0) {
        const prev = filled[pos - 1];
        this.activeLineIndex = prev;
        this.focusLineGridField(prev, field);
      }
      return;
    }

    if (key === 'ArrowDown') {
      if (pos < filled.length - 1) {
        const next = filled[pos + 1];
        this.activeLineIndex = next;
        this.focusLineGridField(next, field);
        return;
      }
      this.focusProductSearch();
    }
  }

  private focusLineGridField(index: number, field: SaleLineField): void {
    const fields = this.lineFieldOrder(index);
    const dest = fields.includes(field) ? field : 'quantity';
    focusLineField(index, dest);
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
    const el = this.lineProductSearchInputRef?.nativeElement;
    if (el?.isConnected) {
      focusTxnElement(el);
      return;
    }
    focusTxnSelector('#sale-line-product-search');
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
      (field !== 'quantity' && field !== 'unitPrice' && field !== 'discountAmount')
      || !Number.isFinite(index)
    ) {
      return;
    }
    const num = el.value.trim() === '' ? 0 : parseMoneyInput(el.value);
    if (num == null) return;
    const controlName = el.getAttribute('formcontrolname') || field;
    this.lines.at(index).get(controlName)?.setValue(num, { emitEvent: true });
  }

  private writeLineFieldInput(
    index: number,
    field: 'quantity' | 'unitPrice' | 'discountAmount',
    value: number
  ): void {
    const el = document.querySelector<HTMLInputElement>(
      `[data-line-index="${index}"][data-line-field="${field}"]`
    );
    if (!el) return;
    const controlName = el.getAttribute('formcontrolname');
    const money = (field === 'unitPrice' || field === 'discountAmount') && controlName !== 'discountPercent';
    el.value = money ? formatMoneyInput(value) : String(value);
  }

  private mapProduct(raw: Record<string, unknown>): ProductOption | null {
    const productId = Number(raw['productId'] ?? raw['ProductId'] ?? 0);
    const productName = String(raw['productName'] ?? raw['ProductName'] ?? '').trim();
    if (!productId || !productName) return null;
    const lastPurchase = Number(raw['lastPurchaseCost'] ?? raw['LastPurchaseCost'] ?? 0);
    const wac = Number(raw['weightedAverageCost'] ?? raw['WeightedAverageCost'] ?? 0);
    const purchaseCost = Number(raw['purchaseCost'] ?? raw['PurchaseCost'] ?? 0);
    return {
      productId,
      productName,
      sku: String(raw['sku'] ?? raw['Sku'] ?? '').trim(),
      sellingPrice: Number(raw['sellingPrice'] ?? raw['SellingPrice'] ?? 0),
      purchaseCost: lastPurchase > 0 ? lastPurchase : purchaseCost > 0 ? purchaseCost : wac,
      lastGrossCost: Number(raw['lastGrossCost'] ?? raw['LastGrossCost'] ?? 0),
      lastTpPercent: Number(raw['lastTpPercent'] ?? raw['LastTpPercent'] ?? 0),
      lastExtraPerUnit: Number(raw['lastExtraPerUnit'] ?? raw['LastExtraPerUnit'] ?? 0),
      lastRetailPrice: Number(raw['lastRetailPrice'] ?? raw['LastRetailPrice'] ?? 0),
      piecesPerBox: Math.max(1, Number(raw['piecesPerBox'] ?? raw['PiecesPerBox'] ?? 1)),
      piecesPerPack: Math.max(1, Number(raw['piecesPerPack'] ?? raw['PiecesPerPack'] ?? 1)),
      packsPerBox: Math.max(1, Number(raw['packsPerBox'] ?? raw['PacksPerBox'] ?? 1)),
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
    const layerId = Number(row.inventoryLayerId || 0);
    const groupKey = String(row.batchGroupKey || '').trim();
    const product = groupKey
      ? this.findPickerProduct(row.productId, 0, groupKey)
      : this.findPickerProduct(row.productId, layerId);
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

  productLabel(productId: number | null, lineIndex?: number): string {
    if (!productId) return '—';
    const line = lineIndex != null ? this.lines.at(lineIndex) : null;
    const selectedName = String(line?.get('selectedName')?.value || '').trim();
    const opt = lineIndex != null ? this.getLinePickerOption(lineIndex) : undefined;
    const sameProduct = !!opt && Number(opt.productId) === Number(productId);
    const name =
      selectedName ||
      (sameProduct ? opt?.productName : '') ||
      this.productCache.get(productId)?.productName ||
      this.products.find(x => x.productId === productId)?.productName ||
      '—';
    if (sameProduct && (opt?.inventoryLayerId || opt?.batchGroupKey)) {
      return `${name} (${this.productPickerMeta(opt)})`;
    }
    return name;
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

  removeLine(index: number): void {
    if (!this.canRemoveLine(index)) return;
    this.lines.removeAt(index);
    if (this.lines.length === 0) {
      this.lines.push(this.createLine());
    }
    this.ensureTrailingEmptyLine();
    this.refreshStockWarning();
    this.resetSummaryIfBillEmpty();
    this.syncPaymentsFromMode();
    this.cdr.detectChanges();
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
    const focusField =
      field === 'discountAmount' || field === 'unitPrice' ? field : 'quantity';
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
    this.receivedAmountTouched = true;
    this.syncPaymentModeFromReceived();
  }

  private syncPaymentModeFromReceived(): void {
    const received = this.amountReceived;
    if (
      this.showBottomButtons
      && this.grandTotal <= 0.009
      && this.previousBalanceAmount <= 0.009
    ) {
      this.paymentMode = 'cash';
      return;
    }
    if (received <= 0.009) this.paymentMode = 'credit';
    else if (received + 0.009 < this.grandTotal) this.paymentMode = 'partial';
    else this.paymentMode = 'cash';
  }

  private isBillEmptyForSummary(): boolean {
    return this.filledLineIndices.length === 0 || this.grandTotal <= 0.009;
  }

  /** Clear discount/tax and payment snapshot when the last sale line is removed. */
  private resetSummaryIfBillEmpty(): void {
    if (!this.isBillEmptyForSummary()) return;
    if (!this.editingSaleId) {
      const disc = Number(this.form.get('discountAmount')?.value || 0);
      const tax = Number(this.form.get('taxAmount')?.value || 0);
      if (disc > 0 || tax > 0) {
        this.form.patchValue({ discountAmount: 0, taxAmount: 0 }, { emitEvent: false });
        this.taxManuallyEdited = false;
      }
    }
    this.receivedAmountTouched = false;
    this.paymentMode = 'cash';
    this.lastSyncedGrandTotal = -1;
  }

  private syncPaymentsFromMode(preserveReceived = false): void {
    if (this.suppressReceivedSync) {
      if (this.showBottomButtons && this.paymentMode !== 'credit') this.syncPaymentModeFromReceived();
      return;
    }

    const target = this.showBottomButtons ? this.amountDue : this.grandTotal;
    const billEmpty = this.isBillEmptyForSummary();

    // Book layout first — empty bill sets paymentMode=credit; that must not block filling Received later.
    if (this.showBottomButtons) {
      if (!preserveReceived) {
        if (billEmpty || !this.receivedAmountTouched || this.receivedMatchesLastSynced()) {
          this.partialPayAmount = target;
        }
      }
      this.lastSyncedGrandTotal = target;
      this.syncPaymentModeFromReceived();
      return;
    }

    if (this.paymentMode === 'credit') {
      if (!preserveReceived) this.partialPayAmount = 0;
      this.lastSyncedGrandTotal = target;
      return;
    }

    if (billEmpty || this.grandTotal <= 0) {
      if (!preserveReceived) {
        this.partialPayAmount = billEmpty ? target : 0;
        if (billEmpty) this.receivedAmountTouched = false;
      }
      this.lastSyncedGrandTotal = target;
      return;
    }

    if (this.paymentMode === 'partial') {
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
    this.rememberPickerOption(product);
    if (this.allowNegativeStock) return true;
    if (product.inventoryLayerId || product.batchGroupKey) {
      return Number(product.currentStock || 0) > 0;
    }
    return this.productStock(product.productId) > 0;
  }

  private buildBatchGroupKey(
    boxCost: number,
    tpPercent: number,
    extraPerBox: number,
    retailPerPiece: number
  ): string {
    const r = (n: number) => Math.round(n * 10000) / 10000;
    return `${r(boxCost)}|${r(tpPercent)}|${r(extraPerBox)}|${r(retailPerPiece)}`;
  }

  private batchGroupKeyFromProduct(product: ProductOption): string {
    if (product.batchGroupKey) return product.batchGroupKey;
    const retail = this.asPerPiece(Number(product.lastRetailPrice || 0), product.productId);
    if (!(Number(product.layerBoxCost || 0) > 0) && !(retail > 0)) return '';
    return this.buildBatchGroupKey(
      Number(product.layerBoxCost || 0),
      Number(product.layerTpPercent || 0),
      Number(product.layerExtraPerBox || 0),
      retail
    );
  }

  private lineBatchGroupKey(index: number): string {
    return String(this.lines.at(index)?.get('batchGroupKey')?.value || '').trim();
  }

  private batchRetailKey(retailPerPiece: number): number {
    return Math.round(retailPerPiece * 10000) / 10000;
  }

  private pickerKey(
    productId: number,
    inventoryLayerId?: number | null,
    batchGroupKey?: string | null
  ): string {
    const layer = Number(inventoryLayerId || 0);
    if (layer > 0) return `L${layer}`;
    const gk = String(batchGroupKey || '').trim();
    if (gk) return `G${productId}|${gk}`;
    return `P${productId}`;
  }

  private rememberPickerOption(product: ProductOption): void {
    const gk = this.batchGroupKeyFromProduct(product);
    const withKey = gk && !product.batchGroupKey ? { ...product, batchGroupKey: gk } : product;
    this.pickerOptionCache.set(
      this.pickerKey(withKey.productId, withKey.inventoryLayerId, withKey.batchGroupKey),
      withKey
    );
    this.productCache.set(product.productId, product);
  }

  private findPickerProduct(
    productId: number,
    inventoryLayerId = 0,
    batchGroupKey = ''
  ): ProductOption | undefined {
    const layer = Number(inventoryLayerId || 0);
    const gk = String(batchGroupKey || '').trim();
    if (gk) {
      return this.pickerOptionCache.get(`G${productId}|${gk}`)
        ?? this.products.find(p => p.productId === productId && p.batchGroupKey === gk);
    }
    if (layer > 0) {
      return this.pickerOptionCache.get(`L${layer}`)
        ?? this.products.find(p => p.productId === productId && p.inventoryLayerId === layer);
    }
    return this.pickerOptionCache.get(`P${productId}`)
      ?? this.products.find(p => p.productId === productId && !p.inventoryLayerId && !p.batchGroupKey);
  }

  private getLinePickerOption(index: number): ProductOption | undefined {
    const line = this.lines.at(index);
    if (!line) return undefined;
    const productId = Number(line.get('productId')?.value || 0);
    const layerId = Number(line.get('inventoryLayerId')?.value || 0);
    const gk = String(line.get('batchGroupKey')?.value || '').trim();
    if (!productId) return undefined;
    if (gk) return this.findPickerProduct(productId, 0, gk);
    return this.findPickerProduct(productId, layerId);
  }

  private rememberProduct(product: ProductOption): void {
    this.rememberPickerOption(product);
  }

  private rememberProducts(items: ProductOption[]): void {
    for (const p of items) this.rememberProduct(p);
  }

  private setProducts(items: ProductOption[]): void {
    this.products = items;
    this.rememberProducts(items);
    this.cdr.detectChanges();
  }

  lineGross(line: { quantity?: number; unitPrice?: number }): number {
    return Math.round(Number(line.quantity || 0) * Number(line.unitPrice || 0) * 100) / 100;
  }

  /** Always Rs — converts % when shop mode is percent. */
  lineDiscountRs(line: {
    quantity?: number;
    unitPrice?: number;
    discountAmount?: number;
    discountPercent?: number;
  }): number {
    const gross = this.lineGross(line);
    if (this.isPercentLineDiscount) {
      const pct = Math.max(0, Number(line.discountPercent || 0));
      const net = Math.round(Math.max(0, gross * (1 - pct / 100)) * 100) / 100;
      return Math.round(Math.max(0, gross - net) * 100) / 100;
    }
    return Math.min(gross, Math.max(0, Number(line.discountAmount || 0)));
  }

  lineTotal(line: {
    quantity?: number;
    unitPrice?: number;
    discountAmount?: number;
    discountPercent?: number;
  }): number {
    if (this.isPercentLineDiscount) {
      const pct = Math.max(0, Number(line.discountPercent || 0));
      return Math.round(Math.max(0, this.lineGross(line) * (1 - pct / 100)) * 100) / 100;
    }
    return Math.round(Math.max(0, this.lineGross(line) - this.lineDiscountRs(line)) * 100) / 100;
  }

  onLineDiscountInput(index: number): void {
    if (this.isPercentLineDiscount) {
      this.syncLineDiscountFromPercent(index);
      return;
    }
    const line = this.lines.at(index);
    const gross = this.lineGross(line.value);
    const amt = Math.max(0, Number(line.get('discountAmount')?.value || 0));
    if (amt > gross) {
      line.get('discountAmount')?.setValue(gross, { emitEvent: false });
    }
  }

  private syncLineDiscountFromPercent(index: number): void {
    if (!this.isPercentLineDiscount) return;
    const line = this.lines.at(index);
    if (!line) return;
    const rs = this.lineDiscountRs(line.value);
    line.get('discountAmount')?.setValue(rs, { emitEvent: false });
  }

  /** Last purchase retail (per piece). Sale Price = this × Piece/Packet/Box. */
  productRetailPerPiece(productId: number | null | undefined): number {
    if (!productId) return 0;
    const p = this.productCache.get(Number(productId)) ?? this.products.find(x => x.productId === productId);
    const lastRetail = Number(p?.lastRetailPrice || 0);
    const selling = Number(p?.sellingPrice || 0);
    const raw = lastRetail > 0 ? lastRetail : selling;
    return this.asPerPiece(raw, productId);
  }

  private lineRetailPerPiece(index: number): number {
    const productId = Number(this.lines.at(index)?.get('productId')?.value || 0);
    if (!productId) return 0;
    const gk = this.lineBatchGroupKey(index);
    if (gk) {
      const opt = this.getLinePickerOption(index);
      const retail = Number(opt?.lastRetailPrice || opt?.sellingPrice || 0);
      if (retail > 0) return this.asPerPiece(retail, productId);
    }
    const lot = this.lineOpenBatch(index);
    if (lot && Number(lot.retailPrice) > 0) {
      return this.asPerPiece(Number(lot.retailPrice), productId);
    }
    return this.productRetailPerPiece(productId);
  }

  private lineOpenBatch(index: number): ProductSaleBatch | null {
    if (!this.useBatchRetail) return null;
    const line = this.lines.at(index);
    const productId = Number(line?.get('productId')?.value || 0);
    if (!productId) return null;
    const layerId = Number(line?.get('inventoryLayerId')?.value || 0);
    if (layerId > 0) {
      const opt = this.getLinePickerOption(index);
      if (opt) {
        return {
          inventoryLayerId: layerId,
          receivedDate: '',
          remainingQuantity: Number(opt.currentStock || 0),
          retailPrice: Number(opt.lastRetailPrice || opt.sellingPrice || 0),
          unitCost: Number(opt.purchaseCost || 0)
        };
      }
    }
    const gk = this.lineBatchGroupKey(index);
    if (gk) {
      const opt = this.getLinePickerOption(index);
      const matching = this.batchesAfterPriorLines(productId, index).filter(b =>
        this.batchRetailKey(Number(b.retailPrice)) ===
        this.batchRetailKey(Number(opt?.lastRetailPrice || 0))
      );
      const totalLeft = matching.reduce((s, b) => s + Number(b.leftover || 0), 0);
      if (matching.length > 0) {
        return {
          inventoryLayerId: 0,
          receivedDate: matching[0].receivedDate,
          remainingQuantity: totalLeft,
          retailPrice: Number(opt?.lastRetailPrice || matching[0].retailPrice || 0),
          unitCost: Number(opt?.purchaseCost || matching[0].unitCost || 0)
        };
      }
      if (opt) {
        return {
          inventoryLayerId: 0,
          receivedDate: '',
          remainingQuantity: Number(opt.currentStock || 0),
          retailPrice: Number(opt.lastRetailPrice || opt.sellingPrice || 0),
          unitCost: Number(opt.purchaseCost || 0)
        };
      }
    }
    return this.batchesAfterPriorLines(productId, index)[0] ?? null;
  }

  private batchesAfterPriorLines(productId: number, lineIndex: number): ProductSaleBatch[] {
    const layers = this.batchCache.get(productId) ?? [];
    const open = layers.map(l => ({ ...l, leftover: Number(l.remainingQuantity || 0) }));
    for (let i = 0; i < this.lines.length; i++) {
      if (i === lineIndex) break;
      if (this.isTrailingEmptyRow(i)) continue;
      const line = this.lines.at(i).value;
      if (Number(line.productId) !== productId) continue;
      let need = this.linePieceQty(line);
      const gk = String(line.batchGroupKey || '').trim();
      let targetRetail: number | null = null;
      if (gk) {
        const opt = this.findPickerProduct(productId, 0, gk);
        if (opt) {
          targetRetail = this.batchRetailKey(Number(opt.lastRetailPrice || 0));
        }
      }
      for (const b of open) {
        if (need <= 1e-9) break;
        if (targetRetail != null && this.batchRetailKey(Number(b.retailPrice)) !== targetRetail) {
          continue;
        }
        const take = Math.min(need, Number(b.leftover || 0));
        b.leftover = Number(b.leftover || 0) - take;
        need -= take;
      }
    }
    return open.filter(b => Number(b.leftover || 0) > 1e-9);
  }

  private findLineToIncrementByGroup(productId: number, batchGroupKey: string): number {
    const gk = batchGroupKey.trim();
    if (!gk) return -1;
    for (let i = this.lines.length - 1; i >= 0; i--) {
      if (this.isTrailingEmptyRow(i)) continue;
      const line = this.lines.at(i);
      if (Number(line.get('productId')?.value) !== productId) continue;
      if (String(line.get('batchGroupKey')?.value || '').trim() !== gk) continue;
      const factor = this.saleUnitFactor(productId, this.lineSaleUnit(i));
      const available = this.batchGroupStockAvailable(productId, gk);
      const needed = this.totalQtyForBatchGroup(productId, gk);
      if (available - needed >= factor - 1e-9) return i;
    }
    return -1;
  }

  private findLineToIncrement(productId: number, inventoryLayerId = 0): number {
    const layerId = Number(inventoryLayerId || 0);
    for (let i = this.lines.length - 1; i >= 0; i--) {
      if (this.isTrailingEmptyRow(i)) continue;
      const line = this.lines.at(i);
      if (Number(line.get('productId')?.value) !== productId) continue;
      if (layerId > 0 && Number(line.get('inventoryLayerId')?.value) !== layerId) continue;
      const factor = this.saleUnitFactor(productId, this.lineSaleUnit(i));
      if (layerId > 0) {
        const available = this.layerStockAvailable(layerId);
        const needed = this.totalQtyForLayer(layerId);
        if (available - needed >= factor - 1e-9) return i;
        continue;
      }
      const leftover = Number(this.batchesAfterPriorLines(productId, i)[0]?.leftover || 0);
      const used = this.linePieceQty(line.value);
      if (leftover - used >= factor - 1e-9) return i;
    }
    return -1;
  }

  private async ensureBatches(productId: number): Promise<void> {
    if (!this.useBatchRetail || !productId || this.batchCache.has(productId)) return;
    const locationId = Number(this.form.get('locationId')?.value || this.defaultLocationId || 0);
    if (!locationId) {
      this.batchCache.set(productId, []);
      return;
    }
    try {
      const res = await firstValueFrom(
        this.api.get<ProductSaleBatch[] | Record<string, unknown>[]>(
          `/products/${productId}/sale-batches`,
          {
            locationId,
            excludeSaleId: this.editingSaleId || undefined
          },
          { skipGlobalLoading: true }
        )
      );
      const raw = Array.isArray(res.data) ? res.data : [];
      this.batchCache.set(productId, raw.map(row => this.mapSaleBatch(row)));
    } catch {
      this.batchCache.set(productId, []);
    }
  }

  private mapSaleBatch(raw: ProductSaleBatch | Record<string, unknown>): ProductSaleBatch {
    const r = raw as Record<string, unknown>;
    return {
      inventoryLayerId: Number(r['inventoryLayerId'] ?? r['InventoryLayerId'] ?? 0),
      receivedDate: String(r['receivedDate'] ?? r['ReceivedDate'] ?? ''),
      remainingQuantity: Number(r['remainingQuantity'] ?? r['RemainingQuantity'] ?? 0),
      retailPrice: Number(r['retailPrice'] ?? r['RetailPrice'] ?? 0),
      unitCost: Number(r['unitCost'] ?? r['UnitCost'] ?? 0)
    };
  }

  private async syncBatchPricing(index: number): Promise<void> {
    if (!this.useBatchRetail) return;
    const line = this.lines.at(index);
    const productId = Number(line?.get('productId')?.value || 0);
    if (!productId) return;
    const layerId = Number(line?.get('inventoryLayerId')?.value || 0);
    if (layerId > 0) {
      this.applyRetailPriceForUnit(index);
      this.cdr.detectChanges();
      return;
    }
    await this.ensureBatches(productId);
    this.applyBatchQty(index);
    this.cdr.detectChanges();
  }

  /** Cap this line to the current lot's remaining; extra qty becomes the next lot at its own retail. */
  private applyBatchQty(index: number): void {
    if (!this.useBatchRetail || this.applyingBatchQty) return;
    const line = this.lines.at(index);
    if (!line || this.isTrailingEmptyRow(index)) return;
    const productId = Number(line.get('productId')?.value || 0);
    if (!productId) return;
    const unit = this.lineSaleUnit(index);
    const factor = this.saleUnitFactor(productId, unit);
    const wantQty = Number(line.get('quantity')?.value || 0);
    this.applyRetailPriceForUnit(index);
    if (!(wantQty > 0) || factor <= 0) return;

    const gk = this.lineBatchGroupKey(index);
    const open = this.batchesAfterPriorLines(productId, index);
    const batches = gk
      ? open.filter(b => {
          const opt = this.getLinePickerOption(index);
          return (
            this.batchRetailKey(Number(b.retailPrice)) ===
            this.batchRetailKey(Number(opt?.lastRetailPrice || 0))
          );
        })
      : open;
    const first = batches[0];
    if (!first && !gk) return;
    const wantPieces = wantQty * factor;
    const maxPieces = gk
      ? batches.reduce((s, b) => s + Number(b.leftover || 0), 0)
      : Number(first?.leftover || 0);
    if (wantPieces <= maxPieces + 1e-9) return;

    const capQty = Math.round((maxPieces / factor) * 10000) / 10000;
    if (capQty <= 0) return;
    const overflowQty = Math.round((wantQty - capQty) * 10000) / 10000;

    this.applyingBatchQty = true;
    try {
      line.patchValue({ quantity: capQty }, { emitEvent: false });
      this.writeLineFieldInput(index, 'quantity', capQty);
      this.applyRetailPriceForUnit(index);
      if (overflowQty > 1e-9) {
        const next = this.lines.at(index + 1);
        const nextSame =
          next
          && !this.isTrailingEmptyRow(index + 1)
          && Number(next.get('productId')?.value) === productId
          && this.lineSaleUnit(index + 1) === unit;
        this.applyingBatchQty = false;
        if (nextSame) {
          const merged = Math.round((Number(next.get('quantity')?.value || 0) + overflowQty) * 10000) / 10000;
          next.patchValue({ quantity: merged }, { emitEvent: false });
          this.writeLineFieldInput(index + 1, 'quantity', merged);
        } else {
          const extra = this.createLine();
          extra.patchValue({
            productId,
            quantity: overflowQty,
            unitPrice: 0,
            discountAmount: 0,
            discountPercent: 0,
            saleUnit: unit
          });
          this.lines.insert(index + 1, extra);
        }
        this.applyRetailPriceForUnit(index + 1);
        this.applyBatchQty(index + 1);
        this.ensureTrailingEmptyLine();
        this.refreshStockWarning();
        return;
      }
    } finally {
      this.applyingBatchQty = false;
    }
  }

  productCost(productId: number | null): number {
    if (!productId) return 0;
    return this.productCache.get(productId)?.purchaseCost
      ?? this.products.find(p => p.productId === productId)?.purchaseCost
      ?? 0;
  }

  private percentFromAmount(qty: number, price: number, amount: number): number {
    const gross = Number(qty || 0) * Number(price || 0);
    if (gross <= 0) return 0;
    return Math.round((Math.max(0, Number(amount || 0)) / gross) * 10000) / 100;
  }

  onLinePriceChanged(index: number): void {
    this.syncLineDiscountFromPercent(index);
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
        this.bindDefaultLocation();
        if (this.showForm) this.ensureProductsLoaded(true);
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
    this.api.get<Record<string, unknown>>(`/products/barcode/${encodeURIComponent(code)}`).subscribe({
      next: res => {
        const mapped = res.data ? this.mapProduct(res.data as Record<string, unknown>) : null;
        if (!mapped) return;
        this.addProductFromPicker(mapped);
        this.barcodeInput = '';
      },
      error: () => (this.errorMessage = `No product found for barcode: ${code}`)
    });
  }

  async exportList(): Promise<void> {
    if (this.exporting || !this.sales.length) return;
    this.exporting = true;
    this.errorMessage = '';
    try {
      const rows = await this.allSalesForExport();
      this.exportPrint.exportCsv(
        'sales.csv',
        [this.documentLabel, 'Date', 'Customer', 'Total', 'Paid', 'Due', ...(this.showProfit ? ['Profit'] : [])],
        rows.map(s => [
          s.saleNumber,
          formatAppDate(s.saleDate),
          this.customerDisplay(s.customerName),
          s.grandTotal,
          s.paidAmount,
          s.balanceAmount,
          ...(this.showProfit ? [s.totalProfitAmount] : [])
        ])
      );
    } catch {
      this.errorMessage = 'Could not export sales.';
    } finally {
      this.exporting = false;
    }
  }

  /** Every sale matching the list search, without changing the page on screen. */
  private async allSalesForExport(): Promise<SaleListItem[]> {
    const total = this.pagination.totalCount;
    if (total > 0 && this.sales.length >= total) return this.sales;
    if (total <= 0) return this.sales;

    const params: Record<string, string | number> = { pageNumber: 1, pageSize: total };
    const q = this.search.trim();
    if (q) params['search'] = q;

    const res = await firstValueFrom(this.api.get<PaginatedList<SaleListItem>>('/sales', params));
    return res.data?.items ?? [];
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
    this.billSearchLoading = true;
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
        debounceTime(200),
        switchMap(q => {
          this.billSearchLoading = true;
          return this.api
            .get<PaginatedList<SaleListItem>>('/sales', {
              search: q?.trim() || undefined,
              pageNumber: 1,
              pageSize: 25
            }, { skipGlobalLoading: true })
            .pipe(
              catchError(() => {
                this.errorMessage = 'Cannot load bills. Is the API running?';
                return of({ data: { items: [] as SaleListItem[] } });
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
        .get<PaginatedList<SaleListItem>>('/sales', { pageNumber: 1, pageSize: 50 }, { skipGlobalLoading: true })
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
    this.listReload$.next();
  }

  private bindListReload(): void {
    this.listReload$
      .pipe(
        switchMap(() => {
          this.loading = true;
          this.errorMessage = '';
          return this.api
            .get<PaginatedList<SaleListItem>>('/sales', this.pagination.queryParams({ search: this.search }))
            .pipe(finalize(() => (this.loading = false)));
        }),
        takeUntil(this.destroy$)
      )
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
    this.productSearchApplied = '';
    this.fetchPickerProducts('')
      .pipe(finalize(() => (this.productsLoading = false)))
      .subscribe({
        next: res => {
          this.setProducts(res);
          if (this.productPickerOpen) {
            this.highlightedProductIndex = this.products.length > 0 ? 0 : -1;
            this.scheduleLineProductPickerPosition();
          }
        },
        error: () => {
          this.errorMessage = 'Cannot load products. Check that the API site is running in IIS.';
        }
      });
  }

  private productPickerParams(search = ''): Record<string, string | number | boolean | undefined> {
    const q = search.trim();
    return {
      ...(q ? { search: q, searchMode: this.productSearchMode } : {}),
      pageSize: q ? ListPagination.pickerSearchPageSize : ListPagination.pickerBrowsePageSize,
      picker: true,
      ...(this.allowNegativeStock || q ? {} : { inStockOnly: true })
    };
  }

  private fetchPickerProducts(search: string) {
    if (!this.useBatchRetail) {
      return this.api
        .get<PaginatedList<Record<string, unknown>>>('/products', this.productPickerParams(search), {
          skipGlobalLoading: true
        })
        .pipe(
          map(res =>
            (res.data?.items ?? [])
              .map(item => this.mapProduct(item))
              .filter((p): p is ProductOption => p !== null)
          )
        );
    }

    const locationId = this.resolveLocationId(this.form.get('locationId')?.value);
    if (!locationId) {
      return of([] as ProductOption[]);
    }

    const q = search.trim();
    const params: Record<string, string | number | boolean | undefined> = {
      locationId,
      pageSize: q ? ListPagination.pickerSearchPageSize : ListPagination.pickerBrowsePageSize,
      pageNumber: 1,
      inStockOnly: !(this.allowNegativeStock || q),
      ...(this.editingSaleId ? { excludeSaleId: this.editingSaleId } : {}),
      ...(q ? { search: q, searchMode: this.productSearchMode } : {})
    };

    return this.api
      .get<PaginatedList<Record<string, unknown>>>('/products/sale-picker', params, {
        skipGlobalLoading: true
      })
      .pipe(
        map(res =>
          (res.data?.items ?? [])
            .map(item => this.mapSalePickerProduct(item))
            .filter((p): p is ProductOption => p !== null)
        )
      );
  }

  private mapSalePickerProduct(raw: Record<string, unknown>): ProductOption | null {
    const base = this.mapProduct(raw);
    if (!base) return null;
    const layerId = Number(raw['inventoryLayerId'] ?? raw['InventoryLayerId'] ?? 0);
    const layerStock = Number(raw['layerStockPieces'] ?? raw['LayerStockPieces'] ?? 0);
    const layerRetail = Number(raw['layerRetailPerPiece'] ?? raw['LayerRetailPerPiece'] ?? 0);
    const layerCost = Number(raw['layerUnitCost'] ?? raw['LayerUnitCost'] ?? 0);
    const layerBoxCost = Number(raw['layerBoxCost'] ?? raw['LayerBoxCost'] ?? 0);
    const layerTp = Number(raw['layerTpPercent'] ?? raw['LayerTpPercent'] ?? 0);
    const layerExtra = Number(raw['layerExtraPerBox'] ?? raw['LayerExtraPerBox'] ?? 0);
    const retailPerPiece = layerRetail > 0 ? layerRetail : base.lastRetailPrice;
    const batchGroupKey =
      layerId > 0
        ? undefined
        : this.buildBatchGroupKey(layerBoxCost, layerTp, layerExtra, Number(retailPerPiece || 0));
    if (!(layerId > 0) && !(layerStock > 0) && !batchGroupKey) return null;
    return {
      ...base,
      inventoryLayerId: layerId > 0 ? layerId : undefined,
      batchGroupKey: layerId > 0 ? undefined : batchGroupKey,
      currentStock: layerStock > 0 ? layerStock : base.currentStock,
      lastRetailPrice: layerRetail > 0 ? layerRetail : base.lastRetailPrice,
      purchaseCost: layerCost > 0 ? layerCost : base.purchaseCost,
      layerBoxCost: layerBoxCost > 0 ? layerBoxCost : undefined,
      layerTpPercent: layerTp,
      layerExtraPerBox: layerExtra
    };
  }

  private bindProductTypeahead(): void {
    this.productQuery$
      .pipe(
        debounceTime(200),
        distinctUntilChanged(),
        switchMap(q => {
          this.productsLoading = true;
          return this.fetchPickerProducts(q).pipe(
            map(res => ({ q, res })),
            finalize(() => (this.productsLoading = false))
          );
        }),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: ({ q, res }) => {
          this.productSearchApplied = (q ?? '').trim();
          this.setProducts(res);
          this.productPickerUsedKeyboard = false;
          this.highlightedProductIndex = this.pickerProducts.length === 1 ? 0 : -1;
          this.scheduleLineProductPickerPosition();
          this.refreshStockWarning();
        },
        error: () => {
          this.errorMessage = 'Cannot load products. Check that the API site is running in IIS.';
        }
      });
  }

  private bindCustomerTypeahead(): void {
    this.customerQuery$
      .pipe(
        debounceTime(200),
        distinctUntilChanged(),
        switchMap(q => this.lookupsService.searchCustomers(q)),
        takeUntil(this.destroy$)
      )
      .subscribe(items => {
        this.customers = this.lookupsService.mergeNamedOptions(
          this.customers,
          items,
          this.form.get('customerId')?.value
        );
        this.rebuildSelectOptions();
        this.cdr.detectChanges();
      });
  }

  loadLookups(): void {
    this.loadingLookups = true;
    this.customerQuery$.next('');
    this.lookupsService.getPosLookups().pipe(finalize(() => (this.loadingLookups = false))).subscribe({
      next: data => {
        this.applyPosLookups(data);
        this.cdr.detectChanges();
      },
      error: () => undefined
    });
    this.lookupsService.getLookups().subscribe({
      next: data => {
        if (!data) return;
        this.applyPosLookups(data);
        this.rebuildSelectOptions();
        this.cdr.detectChanges();
      },
      error: () => {
        this.errorMessage = this.errorMessage || 'Cannot load sale data. Check that the API site is running in IIS.';
        this.loadCustomersFallback();
      }
    });
  }

  private applyPosLookups(data: {
    locations?: Array<{ id?: number; name?: string; Id?: number; Name?: string }>;
    paymentMethods?: Array<{ id: number; name: string; isCash: boolean; isCredit: boolean }>;
  }): void {
    if (data.locations) {
      this.locations = this.normalize(data.locations);
    }
    if (data.paymentMethods) {
      this.paymentMethods = data.paymentMethods
        .filter(pm => !pm.isCredit)
        .map(pm => ({ id: pm.id, name: pm.name, isCash: pm.isCash, isCredit: pm.isCredit }));
    }
    this.bindDefaultLocation();
    this.rebuildSelectOptions();
  }

  private bindDefaultLocation(): void {
    if (!this.showForm) return;
    const current = Number(this.form.get('locationId')?.value || 0);
    if (current > 0) return;
    const defaultLoc = this.defaultLocationId ?? (this.locations.length > 0 ? this.locations[0].id : null);
    if (defaultLoc) {
      this.form.patchValue({ locationId: defaultLoc });
    }
  }

  private loadCustomersFallback(): void {
    this.lookupsService.searchCustomers().subscribe(items => {
      this.customers = this.lookupsService.mergeNamedOptions(
        this.customers,
        items,
        this.form.get('customerId')?.value
      );
      this.rebuildSelectOptions();
      this.cdr.detectChanges();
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
    const draftLines = draft ? this.normalizeHoldSaleLines(draft.formValue?.lines) : [];
    if (draft && draftLines.length > 0) {
      this.applyDraft(draft);
    } else {
      if (draft) this.txnHold.clearActiveDraft('sale');
      this.resetCreateForm();
    }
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
    this.receivedAmountTouched = false;
    this.productSearch = '';
    this.productPickerOpen = false;
    this.highlightedProductIndex = -1;
    this.productBrowseOpen = false;
    this.taxManuallyEdited = false;
    this.message = successMessage;
    this.errorMessage = '';
    this.pendingCustomerName = null;
    this.batchCache.clear();
    this.pickerOptionCache.clear();
    this.txnHold.clearActiveDraft('sale');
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
    this.focusNewBillItemSearch();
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
    this.receivedAmountTouched = Number(draftCopy.partialPayAmount) > 0.009;
    this.paymentMethodId = draftCopy.paymentMethodId || 1;
    this.taxManuallyEdited = draftCopy.taxManuallyEdited;
    this.productSearch = '';
    this.productPickerOpen = false;
    this.highlightedProductIndex = -1;
    this.productBrowseOpen = false;
    this.message = '';
    this.errorMessage = '';

    const fv = draftCopy.formValue ?? ({} as SaleHoldFormValue);
    const restorableLines = this.normalizeHoldSaleLines(fv?.lines);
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

    try {
      for (const line of restorableLines) {
        const productId = Number(line.productId);
        const existing = this.productCache.get(productId) ?? this.products.find(x => x.productId === productId);
        this.productCache.set(productId, {
          productId,
          productName: line.productName || existing?.productName || '',
          sku: line.sku || existing?.sku || '',
          sellingPrice: Number(line.unitPrice ?? existing?.sellingPrice ?? 0),
          purchaseCost: existing?.purchaseCost ?? 0,
          lastGrossCost: existing?.lastGrossCost ?? 0,
          lastTpPercent: existing?.lastTpPercent ?? 0,
          lastExtraPerUnit: existing?.lastExtraPerUnit ?? 0,
          lastRetailPrice: existing?.lastRetailPrice ?? 0,
          piecesPerBox: existing?.piecesPerBox ?? 1,
          piecesPerPack: existing?.piecesPerPack ?? 1,
          packsPerBox: existing?.packsPerBox ?? 1,
          currentStock: line.currentStock ?? existing?.currentStock ?? 0,
          shortKey: line.shortKey ?? existing?.shortKey,
          serialNo: line.serialNo ?? existing?.serialNo
        });
        const discAmt = Number(line.discountAmount ?? 0);
        const qty = Number(line.quantity);
        const price = Number(line.unitPrice ?? 0);
        const layerId = Number((line as { inventoryLayerId?: number }).inventoryLayerId || 0);
        this.lines.push(
          this.fb.group({
            productId: [productId],
            selectedName: [line.productName || existing?.productName || ''],
            inventoryLayerId: [layerId > 0 ? layerId : null],
            batchGroupKey: [null as string | null],
            quantity: [qty, [Validators.min(0.0001)]],
            unitPrice: [price, [Validators.min(0)]],
            discountAmount: [discAmt, [Validators.min(0)]],
            discountPercent: [this.percentFromAmount(qty, price, discAmt), [Validators.min(0)]],
            saleUnit: ['piece' as SaleUnit]
          })
        );
      }
    } finally {
      this.ensureTrailingEmptyLine();
    }

    this.suppressReceivedSync = false;
    this.syncPaymentsFromMode(this.receivedAmountTouched);
    if (!this.taxManuallyEdited) this.syncAutoTax();
    this.refreshStockWarning();
    this.hydrateDraftLineProducts();

    this.suppressDraftPersist = false;
    const payload = this.buildDraftPayload();
    if (payload) this.txnHold.saveActiveDraft(payload);
    this.ensurePosFormReady();
    this.cdr.detectChanges();
    setTimeout(() => {
      if (this.filledLineIndices.length > 0) {
        focusLineQuantity(this.filledLineIndices[this.filledLineIndices.length - 1]);
      } else {
        this.focusProductSearch();
      }
    }, 0);
  }

  private collectFilledSaleLines(): SaleHoldFormValue['lines'] {
    return this.lines.controls
      .map(c => c.getRawValue() as SaleHoldFormValue['lines'][number])
      .filter(l => Number(l?.productId) > 0 && Number(l?.quantity) > 0)
      .map(l => {
        const productId = Number(l.productId);
        const p = this.productCache.get(productId) ?? this.products.find(x => x.productId === productId);
        return {
          ...l,
          productId,
          quantity: Number(l.quantity),
          unitPrice: Number(l.unitPrice ?? p?.sellingPrice ?? 0),
          discountAmount: Number(l.discountAmount ?? 0),
          productName: p?.productName ?? l.productName,
          sku: p?.sku ?? l.sku,
          currentStock: p?.currentStock ?? l.currentStock,
          shortKey: p?.shortKey ?? l.shortKey,
          serialNo: p?.serialNo ?? l.serialNo
        };
      });
  }

  private normalizeHoldSaleLines(raw: unknown): SaleHoldFormValue['lines'] {
    const list = Array.isArray(raw) ? raw : [];
    const out: SaleHoldFormValue['lines'] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const productId = Number(rec['productId'] ?? rec['ProductId'] ?? 0);
      const quantity = Number(rec['quantity'] ?? rec['Quantity'] ?? 0);
      if (!(productId > 0) || !(quantity > 0)) continue;
      out.push({
        productId,
        quantity,
        unitPrice: Number(rec['unitPrice'] ?? rec['UnitPrice'] ?? rec['unitCost'] ?? rec['UnitCost'] ?? 0),
        discountAmount: Number(rec['discountAmount'] ?? rec['DiscountAmount'] ?? 0),
        productName: String(rec['productName'] ?? rec['ProductName'] ?? ''),
        sku: String(rec['sku'] ?? rec['Sku'] ?? ''),
        currentStock: Number(rec['currentStock'] ?? rec['CurrentStock'] ?? 0),
        shortKey: (rec['shortKey'] ?? rec['ShortKey'] ?? null) as string | null,
        serialNo: (rec['serialNo'] ?? rec['SerialNo'] ?? null) as string | null
      });
    }
    return out;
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
      const discountAmount = Number(l['discountAmount'] ?? l['DiscountAmount'] ?? 0);
      if (productId > 0) {
        const existing = this.productCache.get(productId) ?? this.products.find(x => x.productId === productId);
        this.productCache.set(productId, {
          productId,
          productName: productName || existing?.productName || '',
          sku: sku || existing?.sku || '',
          sellingPrice: unitPrice,
          purchaseCost: Number(l['unitCost'] ?? l['UnitCost'] ?? existing?.purchaseCost ?? 0),
          lastGrossCost: existing?.lastGrossCost ?? 0,
          lastTpPercent: existing?.lastTpPercent ?? 0,
          lastExtraPerUnit: existing?.lastExtraPerUnit ?? 0,
          lastRetailPrice: existing?.lastRetailPrice ?? 0,
          piecesPerBox: existing?.piecesPerBox ?? 1,
          piecesPerPack: existing?.piecesPerPack ?? 1,
          packsPerBox: existing?.packsPerBox ?? 1,
          currentStock: existing?.currentStock ?? 0,
          shortKey: existing?.shortKey,
          serialNo: existing?.serialNo
        });
        this.editOriginalQtyByProduct.set(
          productId,
          (this.editOriginalQtyByProduct.get(productId) ?? 0) + qty
        );
      }
      const safeQty = qty > 0 ? qty : 1;
      const safePrice = Number.isFinite(unitPrice) ? unitPrice : 0;
      const safeDisc = Number.isFinite(discountAmount) ? Math.max(0, discountAmount) : 0;
      const layerId = Number(l['inventoryLayerId'] ?? l['InventoryLayerId'] ?? 0);
      return this.fb.group({
        productId: [productId > 0 ? productId : null],
        selectedName: [productName],
        inventoryLayerId: [layerId > 0 ? layerId : null],
        batchGroupKey: [null as string | null],
        quantity: [safeQty, [Validators.min(0.0001)]],
        unitPrice: [safePrice, [Validators.min(0)]],
        discountAmount: [safeDisc, [Validators.min(0)]],
        discountPercent: [this.percentFromAmount(safeQty, safePrice, safeDisc), [Validators.min(0)]],
        saleUnit: ['piece' as SaleUnit]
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
    this.receivedAmountTouched = true;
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
    setTimeout(() => this.focusProductSearch(), 0);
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
    void this.router.navigate(['/transactions/sales'], { replaceUrl: true, queryParams: {} }).then(() => {
      this.focusNewBillItemSearch();
    });
    this.resetCreateForm(savedMessage);
    this.ensureSaleNavList(true);
  }

  /** Item search on a fresh bill — after the line grid and save dialog have finished updating. */
  private focusNewBillItemSearch(): void {
    const idx = this.trailingLineIndex;
    if (idx >= 0) this.activeLineIndex = idx;
    focusInputWhenReady('sale-line-product-search');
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
      // Open the PDF modal first so a follow-up route reset cannot swallow the first paint.
      this.openDigitalReceiptPreview(saleId);
      this.startNewFormAfterSave('');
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
    const requestId = ++this.pdfPreviewSeq;
    this.pdfPreviewCancel$.next();
    this.closePdfReceiptPreview();
    this.pdfReceiptError = '';
    this.pdfReceiptLoading = true;
    this.showPdfReceiptPreview = true;
    this.pdfDocument.prefetchPdfLibs();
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
        }),
        switchMap(({ sale, company, footer }) => {
          const lines = (sale['lines'] as Array<Record<string, unknown>> | undefined) ?? [];
          const payments = (sale['payments'] as Array<Record<string, unknown>> | undefined) ?? [];
          const saleDateRaw = String(sale['saleDate'] ?? '');
          const saleDate = saleDateRaw ? formatAppDateTime(saleDateRaw) : todayIsoDate();
          const saleNumber = String(sale['saleNumber'] ?? saleId);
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
                    saleNumber,
                    saleDate,
                    customerName: String(sale['customerName'] ?? 'Walk-in'),
                    paymentLabel: payments.length
                      ? String(payments[0]['paymentMethodName'] ?? payments[0]['PaymentMethodName'] ?? '')
                      : null,
                    subTotal: (() => {
                      const storedSub = Number(sale['subTotal'] ?? 0);
                      const lineDisc = lines.reduce(
                        (sum, l) => sum + Number(l['discountAmount'] ?? l['DiscountAmount'] ?? 0),
                        0
                      );
                      return storedSub + lineDisc;
                    })(),
                    discountAmount: (() => {
                      const invoiceDisc = Number(sale['discountAmount'] ?? 0);
                      const lineDisc = lines.reduce(
                        (sum, l) => sum + Number(l['discountAmount'] ?? l['DiscountAmount'] ?? 0),
                        0
                      );
                      return invoiceDisc + lineDisc;
                    })(),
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
                      lineTotal: Number(l['lineTotal'] ?? l['LineTotal'] ?? 0),
                      discountAmount: Number(l['discountAmount'] ?? l['DiscountAmount'] ?? 0)
                    }))
                  }
                )
              )
            ),
            map(blob => ({
              blob,
              saleNumber,
              grandTotal: Number(sale['grandTotal'] ?? 0)
            }))
          );
        }),
        takeUntil(this.pdfPreviewCancel$),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: ({ blob, saleNumber, grandTotal }) => {
          if (requestId !== this.pdfPreviewSeq) return;
          this.showPdfPreview(blob, `Receipt-${saleNumber}.pdf`, `Receipt ${saleNumber} — Total ${grandTotal.toFixed(2)}`);
        },
        error: err => {
          if (requestId !== this.pdfPreviewSeq) return;
          this.pdfReceiptLoading = false;
          this.pdfReceiptError = getApiErrorMessage(err, 'Could not prepare digital receipt.');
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

    // WebView2/Chrome often skip the first blob PDF if the iframe is created in the same paint.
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
      }, 0);
    }, 50);
  }

  closePdfReceiptPreview(): void {
    if (this.pdfReceiptObjectUrl) {
      URL.revokeObjectURL(this.pdfReceiptObjectUrl);
    }
    const returnToItemSearch = this.showPdfReceiptPreview && this.showForm && !this.viewId && !this.editingSaleId;
    this.showPdfReceiptPreview = false;
    this.pdfReceiptLoading = false;
    this.pdfReceiptError = '';
    this.pdfReceiptUrl = null;
    this.pdfReceiptObjectUrl = null;
    this.pdfReceiptBlob = null;
    this.pdfReceiptFilename = '';
    this.pdfReceiptShareText = '';
    this.pdfReceiptSharing = false;
    if (returnToItemSearch) this.focusNewBillItemSearch();
  }

  downloadPdfReceipt(): void {
    if (!this.pdfReceiptBlob) return;
    this.pdfShare.downloadPdf(this.pdfReceiptBlob, this.pdfReceiptFilename || 'Receipt.pdf');
  }

  get whatsappShareHref(): string {
    return whatsAppSendUrl(this.pdfReceiptShareText || 'Sale receipt');
  }

  onSharePdfClick(event: MouseEvent): void {
    if (!this.pdfReceiptBlob || this.pdfReceiptLoading) {
      event.preventDefault();
      return;
    }
    this.message = 'WhatsApp opened.';
  }

  private performSave(mode: TxnSaveConfirmMode = 'none'): void {
    if (this.saving) return;

    const v = this.form.getRawValue();
    const lines = (v.lines as Array<Record<string, unknown>>)
      .map(l => {
        const productId = Number(l['productId']);
        const enteredQty = Number(l['quantity']);
        const enteredPrice = Number(l['unitPrice']);
        const unit = this.showPurchasePacking ? String(l['saleUnit'] || 'piece') : 'piece';
        const factor = this.saleUnitFactor(productId, unit);
        const quantity = enteredQty * factor;
        const unitPrice = factor > 1
          ? Math.round((enteredPrice / factor) * 100) / 100
          : enteredPrice;
        const discountAmount = this.lineDiscountRs({
          quantity: enteredQty,
          unitPrice: enteredPrice,
          discountAmount: Number(l['discountAmount'] || 0),
          discountPercent: Number(l['discountPercent'] || 0)
        });
        const inventoryLayerId = Number(l['inventoryLayerId'] || 0);
        return {
          productId,
          quantity,
          unitPrice,
          discountAmount,
          taxAmount: 0,
          ...(inventoryLayerId > 0 ? { inventoryLayerId } : {})
        };
      })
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
