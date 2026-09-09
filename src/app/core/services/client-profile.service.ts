import { Injectable, computed, signal } from '@angular/core';
import { ApiService } from './api.service';

export interface ClientProfile {
  clientCode: string;
  receiptLayout: string;
  saleDocumentLabel: string;
  saleShowProfit: boolean;
  saleShowCustomerBalance: boolean;
  saleShowBottomButtons: boolean;
  saleShowSaveConfirm: boolean;
  saleShowDiscountTax: boolean;
  enabledReports: string[];
  dashboardLayout: 'simple' | 'full';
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
  enabledReports: ['sales', 'purchases', 'stock', 'profit', 'expenses', 'ledgers', 'cash-bank'],
  dashboardLayout: 'simple'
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
  readonly isSimpleDashboard = computed(() => this.profile().dashboardLayout !== 'full');
  readonly isDistributorBill = computed(
    () => this.profile().receiptLayout === 'DistributorBill'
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
        this.profile.set({
          clientCode: asText(pick(data, 'clientCode', 'ClientCode'), DEFAULT_PROFILE.clientCode),
          receiptLayout: asText(pick(data, 'receiptLayout', 'ReceiptLayout'), DEFAULT_PROFILE.receiptLayout),
          saleDocumentLabel: asText(pick(data, 'saleDocumentLabel', 'SaleDocumentLabel'), DEFAULT_PROFILE.saleDocumentLabel),
          saleShowProfit: asBool(pick(data, 'saleShowProfit', 'SaleShowProfit'), true),
          saleShowCustomerBalance: asBool(pick(data, 'saleShowCustomerBalance', 'SaleShowCustomerBalance'), false),
          saleShowBottomButtons: asBool(pick(data, 'saleShowBottomButtons', 'SaleShowBottomButtons'), false),
          saleShowSaveConfirm: asBool(pick(data, 'saleShowSaveConfirm', 'SaleShowSaveConfirm'), true),
          saleShowDiscountTax: asBool(pick(data, 'saleShowDiscountTax', 'SaleShowDiscountTax'), false),
          enabledReports: Array.isArray(reports) && reports.length
            ? reports.map(r => String(r))
            : DEFAULT_PROFILE.enabledReports,
          dashboardLayout: asText(pick(data, 'dashboardLayout', 'DashboardLayout'), DEFAULT_PROFILE.dashboardLayout) === 'full'
            ? 'full'
            : 'simple'
        });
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
