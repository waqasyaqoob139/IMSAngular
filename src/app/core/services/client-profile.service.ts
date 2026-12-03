import { Injectable, computed, signal } from '@angular/core';
import { ApiService } from './api.service';
import { setKeepBusinessDateUntilRestart } from '../utils/date-format';

export type DashboardLayout = 'simple' | 'full' | 'actions';
export type UiDensity = 'compact' | 'comfortable';
export type PricingMode = 'product' | 'purchaseBatch';
export type SaleLineDiscountMode = 'amount' | 'percent';
export type ProductSerialLabelMode = 'Serial' | 'ShortName';

export interface ClientProfile {
  clientCode: string;
  receiptLayout: string;
  saleDocumentLabel: string;
  saleShowProfit: boolean;
  saleShowCustomerBalance: boolean;
  saleShowBottomButtons: boolean;
  saleShowSaveConfirm: boolean;
  saleShowDiscountTax: boolean;
  saleShowLineDiscount: boolean;
  saleLineDiscountMode: SaleLineDiscountMode;
  saleShowLineCost: boolean;
  purchaseShowTpExtraDiscount: boolean;
  enabledReports: string[];
  dashboardLayout: DashboardLayout;
  uiDensity: UiDensity;
  /** purchaseBatch = sell at retail stored on each purchase lot (packet price). */
  pricingMode: PricingMode;
  /** Same Products.SerialNo field — Serial # vs Short name on screen. */
  productSerialLabel: ProductSerialLabelMode;
  /** Keep the date from when this window was opened until it is closed. */
  keepBusinessDateUntilRestart: boolean;
}

const DEFAULT_PROFILE: ClientProfile = {
  clientCode: 'default',
  receiptLayout: 'Classic',
  saleDocumentLabel: 'Invoice',
  saleShowProfit: true,
  saleShowCustomerBalance: false,
  saleShowBottomButtons: false,
  saleShowSaveConfirm: true,
  saleShowDiscountTax: false,
  saleShowLineDiscount: false,
  saleLineDiscountMode: 'amount',
  saleShowLineCost: false,
  purchaseShowTpExtraDiscount: false,
  enabledReports: ['sales', 'purchases', 'stock', 'profit', 'expenses', 'ledgers', 'cash-bank'],
  dashboardLayout: 'simple',
  uiDensity: 'compact',
  pricingMode: 'product',
  productSerialLabel: 'Serial',
  keepBusinessDateUntilRestart: true
};

function pick(data: Record<string, unknown>, camel: string, pascal: string): unknown {
  if (Object.prototype.hasOwnProperty.call(data, camel)) return data[camel];
  if (Object.prototype.hasOwnProperty.call(data, pascal)) return data[pascal];
  return undefined;
}

function asBool(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const s = String(value).trim().toLowerCase();
  if (s === 'true' || s === '1' || s === 'yes') return true;
  if (s === 'false' || s === '0' || s === 'no') return false;
  return fallback;
}

function asText(value: unknown, fallback: string): string {
  const s = String(value ?? '').trim();
  return s || fallback;
}

function asProductSerialLabel(value: unknown): ProductSerialLabelMode {
  const s = String(value ?? '').trim().toLowerCase().replace(/\s+/g, '');
  if (s === 'shortname' || s === 'short') return 'ShortName';
  return 'Serial';
}

function applyUiDensity(density: UiDensity): void {
  document.body.classList.toggle('ims-ui-comfortable', density === 'comfortable');
}

@Injectable({ providedIn: 'root' })
export class ClientProfileService {
  private loadStarted = false;

  readonly profile = signal<ClientProfile>(DEFAULT_PROFILE);
  readonly documentLabel = computed(() => this.profile().saleDocumentLabel?.trim() || 'Invoice');
  readonly showProfit = computed(() => this.profile().saleShowProfit !== false);
  readonly showCustomerBalance = computed(() => !!this.profile().saleShowCustomerBalance);
  readonly showBottomButtons = computed(() => !!this.profile().saleShowBottomButtons);
  readonly showSaveConfirm = computed(() => this.profile().saleShowSaveConfirm !== false);
  readonly showDiscountTax = computed(() => !!this.profile().saleShowDiscountTax);
  readonly showLineDiscount = computed(() => !!this.profile().saleShowLineDiscount);
  readonly lineDiscountMode = computed(() => this.profile().saleLineDiscountMode);
  readonly isPercentLineDiscount = computed(() => this.profile().saleLineDiscountMode === 'percent');
  readonly showLineCost = computed(() => !!this.profile().saleShowLineCost);
  readonly showPurchaseTpExtraDiscount = computed(() => !!this.profile().purchaseShowTpExtraDiscount);
  readonly isSimpleDashboard = computed(() => this.profile().dashboardLayout === 'simple');
  readonly isActionsDashboard = computed(() => this.profile().dashboardLayout === 'actions');
  readonly isComfortableUi = computed(() => this.profile().uiDensity === 'comfortable');
  readonly isPurchaseBatchPricing = computed(() => this.profile().pricingMode === 'purchaseBatch');
  readonly isDistributorBill = computed(
    () => this.profile().receiptLayout === 'DistributorBill'
  );
  readonly usesShortNameForSerial = computed(() => this.profile().productSerialLabel === 'ShortName');
  /** Form label: Serial # or Short name */
  readonly productSerialLabel = computed(() =>
    this.usesShortNameForSerial() ? 'Short name' : 'Serial #'
  );
  /** Table column: Serial or Short name */
  readonly productSerialColumnLabel = computed(() =>
    this.usesShortNameForSerial() ? 'Short name' : 'Serial'
  );
  /** Filter placeholder: Serial number or Short name */
  readonly productSerialFilterLabel = computed(() =>
    this.usesShortNameForSerial() ? 'Short name' : 'Serial number'
  );
  /** Lowercase phrase for search hints: serial # or short name */
  readonly productSerialSearchWord = computed(() =>
    this.usesShortNameForSerial() ? 'short name' : 'serial #'
  );

  constructor(private api: ApiService) {}

  /** Load once per session unless settings were just saved (`force`). */
  load(force = false): void {
    if (!force && this.loadStarted) return;
    this.loadStarted = true;
    this.api.get<Record<string, unknown>>('/settings/client-profile').subscribe({
      next: res => {
        const data = (res.data ?? {}) as Record<string, unknown>;
        if (!res.data) return;
        const reports = pick(data, 'enabledReports', 'EnabledReports');
        const layoutRaw = asText(pick(data, 'dashboardLayout', 'DashboardLayout'), DEFAULT_PROFILE.dashboardLayout).toLowerCase();
        const dashboardLayout: DashboardLayout =
          layoutRaw === 'actions' ? 'actions' : layoutRaw === 'full' ? 'full' : 'simple';
        const densityRaw = asText(pick(data, 'uiDensity', 'UiDensity'), DEFAULT_PROFILE.uiDensity).toLowerCase();
        const uiDensity: UiDensity = densityRaw === 'comfortable' ? 'comfortable' : 'compact';
        const pricingRaw = asText(pick(data, 'pricingMode', 'PricingMode'), DEFAULT_PROFILE.pricingMode).toLowerCase();
        const pricingMode: PricingMode = pricingRaw === 'purchasebatch' ? 'purchaseBatch' : 'product';
        const productSerialLabel = asProductSerialLabel(
          pick(data, 'productSerialLabel', 'ProductSerialLabel')
        );
        const discModeRaw = asText(
          pick(data, 'saleLineDiscountMode', 'SaleLineDiscountMode'),
          DEFAULT_PROFILE.saleLineDiscountMode
        ).toLowerCase();
        const saleLineDiscountMode: SaleLineDiscountMode =
          discModeRaw === 'percent' ? 'percent' : 'amount';

        this.profile.set({
          clientCode: asText(pick(data, 'clientCode', 'ClientCode'), DEFAULT_PROFILE.clientCode),
          receiptLayout: asText(pick(data, 'receiptLayout', 'ReceiptLayout'), DEFAULT_PROFILE.receiptLayout),
          saleDocumentLabel: asText(pick(data, 'saleDocumentLabel', 'SaleDocumentLabel'), DEFAULT_PROFILE.saleDocumentLabel),
          saleShowProfit: asBool(pick(data, 'saleShowProfit', 'SaleShowProfit'), true),
          saleShowCustomerBalance: asBool(pick(data, 'saleShowCustomerBalance', 'SaleShowCustomerBalance'), false),
          saleShowBottomButtons: asBool(pick(data, 'saleShowBottomButtons', 'SaleShowBottomButtons'), false),
          saleShowSaveConfirm: asBool(pick(data, 'saleShowSaveConfirm', 'SaleShowSaveConfirm'), true),
          saleShowDiscountTax: asBool(pick(data, 'saleShowDiscountTax', 'SaleShowDiscountTax'), false),
          saleShowLineDiscount: asBool(pick(data, 'saleShowLineDiscount', 'SaleShowLineDiscount'), false),
          saleLineDiscountMode,
          saleShowLineCost: asBool(pick(data, 'saleShowLineCost', 'SaleShowLineCost'), false),
          purchaseShowTpExtraDiscount: asBool(
            pick(data, 'purchaseShowTpExtraDiscount', 'PurchaseShowTpExtraDiscount'),
            false
          ),
          enabledReports: Array.isArray(reports) && reports.length
            ? reports.map(r => String(r))
            : DEFAULT_PROFILE.enabledReports,
          dashboardLayout,
          uiDensity,
          pricingMode,
          productSerialLabel,
          keepBusinessDateUntilRestart: asBool(
            pick(data, 'keepBusinessDateUntilRestart', 'KeepBusinessDateUntilRestart'),
            true
          )
        });
        applyUiDensity(uiDensity);
        setKeepBusinessDateUntilRestart(
          asBool(pick(data, 'keepBusinessDateUntilRestart', 'KeepBusinessDateUntilRestart'), true)
        );
      },
      error: () => {
        this.loadStarted = false;
      }
    });
  }

  isReportEnabled(id: string): boolean {
    return this.profile().enabledReports.some(r => r.toLowerCase() === id.toLowerCase());
  }
}
