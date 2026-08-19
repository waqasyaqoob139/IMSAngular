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
  enabledReports: ['sales', 'purchases', 'stock', 'profit', 'expenses', 'ledgers', 'cash-bank'],
  dashboardLayout: 'simple'
};

@Injectable({ providedIn: 'root' })
export class ClientProfileService {
  readonly profile = signal<ClientProfile>(DEFAULT_PROFILE);
  readonly documentLabel = computed(() => this.profile().saleDocumentLabel?.trim() || 'Invoice');
  readonly showProfit = computed(() => this.profile().saleShowProfit !== false);
  readonly showCustomerBalance = computed(() => !!this.profile().saleShowCustomerBalance);
  readonly showBottomButtons = computed(() => !!this.profile().saleShowBottomButtons);
  readonly showSaveConfirm = computed(() => this.profile().saleShowSaveConfirm !== false);
  readonly isSimpleDashboard = computed(() => this.profile().dashboardLayout !== 'full');
  readonly isDistributorBill = computed(
    () => this.profile().receiptLayout === 'DistributorBill'
  );

  constructor(private api: ApiService) {}

  load(): void {
    this.api.get<ClientProfile>('/settings/client-profile').subscribe({
      next: res => {
        if (!res.data) return;
        this.profile.set({
          clientCode: res.data.clientCode || DEFAULT_PROFILE.clientCode,
          receiptLayout: res.data.receiptLayout || DEFAULT_PROFILE.receiptLayout,
          saleDocumentLabel: res.data.saleDocumentLabel || DEFAULT_PROFILE.saleDocumentLabel,
          saleShowProfit: res.data.saleShowProfit !== false,
          saleShowCustomerBalance: !!res.data.saleShowCustomerBalance,
          saleShowBottomButtons: !!res.data.saleShowBottomButtons,
          saleShowSaveConfirm: res.data.saleShowSaveConfirm !== false,
          enabledReports: res.data.enabledReports?.length
            ? res.data.enabledReports
            : DEFAULT_PROFILE.enabledReports,
          dashboardLayout: res.data.dashboardLayout === 'full' ? 'full' : 'simple'
        });
      }
    });
  }

  isReportEnabled(id: string): boolean {
    return this.profile().enabledReports.some(r => r.toLowerCase() === id.toLowerCase());
  }
}
