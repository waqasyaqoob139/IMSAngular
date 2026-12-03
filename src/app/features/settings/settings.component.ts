import { Component, OnInit } from '@angular/core';
import { SearchableSelectOption } from '../../shared/components/searchable-select/searchable-select.models';
import { FormBuilder, Validators } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { finalize } from 'rxjs';
import { ApiService } from '../../core/services/api.service';
import { CompanyBrandingService } from '../../core/services/company-branding.service';
import { ClientProfileService } from '../../core/services/client-profile.service';
import { SaleReceiptService } from '../../core/services/sale-receipt.service';
import { MidnightBackupPromptService } from '../../core/services/midnight-backup-prompt.service';
import { getApiErrorMessage } from '../../core/models/api.models';
import { PageFormKeyboardService } from '../../core/services/page-form-keyboard.service';

interface CompanyProfile {
  companyId: number;
  companyName: string;
  tradeName?: string;
  address?: string;
  city?: string;
  phone?: string;
  email?: string;
  logoUrl?: string;
  currencyCode: string;
  defaultCostingMethodId: number;
  defaultTaxRate: number;
  isCostingMethodLocked?: boolean;
}

interface UpdateCompanyBody {
  companyName: string;
  tradeName: string | null;
  address: string | null;
  city: string | null;
  phone: string | null;
  email: string | null;
  defaultTaxRate: number;
  defaultCostingMethodId?: number;
}

interface AppSetting {
  settingId: number;
  settingKey: string;
  settingValue: string;
  category?: string;
  description?: string;
}

@Component({
  selector: 'app-settings',
  templateUrl: './settings.component.html',
  styleUrl: './settings.component.scss',
  standalone: false
})
export class SettingsComponent implements OnInit {
  loading = true;
  saving = false;
  message = '';
  errorMessage = '';
  appSettings: AppSetting[] = [];
  installedPrinters: string[] = [];
  loadingPrinters = false;
  workstationPrinterName = '';
  myPrinterName = '';
  backingUpDatabase = false;
  companyProfile: CompanyProfile | null = null;

  companyForm;
  passwordForm;
  changingPassword = false;
  costingMethods: Array<{ id: number; name: string }> = [];
  costingMethodLocked = false;
  uploadingLogo = false;
  activeTab: 'company' | 'sale' | 'purchase' | 'receipt' | 'preferences' | 'backup' | 'password' = 'company';

  get logoPreviewUrl(): string | null {
    return this.branding.logoDataUrl();
  }

  setTab(tab: typeof this.activeTab): void {
    this.activeTab = tab;
    this.message = '';
    this.errorMessage = '';
    this.pageKeyboard.focusCurrentPage();
  }

  readonly yesNoOptions: SearchableSelectOption[] = [
    { value: 'true', label: 'Yes' },
    { value: 'false', label: 'No' }
  ];

  get productSearchModeOptions(): SearchableSelectOption[] {
    const serialWord = this.productSerialLabelValue === 'ShortName' ? 'short name' : 'serial number';
    const bothWord = this.productSerialLabelValue === 'ShortName' ? 'short name' : 'serial';
    return [
      { value: 'Name', label: 'Search by product name' },
      { value: 'Serial', label: `Search by ${serialWord}` },
      { value: 'Both', label: `Search by name or ${bothWord}` }
    ];
  }

  readonly productSerialLabelOptions: SearchableSelectOption[] = [
    { value: 'Serial', label: 'Serial #' },
    { value: 'ShortName', label: 'Short name' }
  ];

  get productSerialLabelValue(): string {
    return this.appSettings.find(s => s.settingKey === 'ProductSerialLabel')?.settingValue === 'ShortName'
      ? 'ShortName'
      : 'Serial';
  }

  get costingMethodOptions(): SearchableSelectOption[] {
    return this.costingMethods.map(m => ({ value: m.id, label: m.name }));
  }

  constructor(
    private api: ApiService,
    private fb: FormBuilder,
    private branding: CompanyBrandingService,
    private clientProfile: ClientProfileService,
    private saleReceipt: SaleReceiptService,
    private backupReminder: MidnightBackupPromptService,
    private route: ActivatedRoute,
    private pageKeyboard: PageFormKeyboardService
  ) {
    this.companyForm = this.fb.group({
      companyName: ['', Validators.required],
      tradeName: [''],
      address: [''],
      city: [''],
      phone: [''],
      email: [''],
      defaultTaxRate: [0, [Validators.min(0)]],
      defaultCostingMethodId: [null as number | null]
    });

    this.passwordForm = this.fb.group({
      currentPassword: ['', Validators.required],
      newPassword: ['', [Validators.required, Validators.minLength(6)]],
      confirmPassword: ['', Validators.required]
    });
  }

  ngOnInit(): void {
    const tab = this.route.snapshot.queryParamMap.get('tab');
    if (
      tab === 'backup'
      || tab === 'sale'
      || tab === 'purchase'
      || tab === 'receipt'
      || tab === 'preferences'
      || tab === 'password'
      || tab === 'company'
    ) {
      this.activeTab = tab;
    }
    this.workstationPrinterName = this.saleReceipt.getWorkstationPrinterName();
    this.load();
    this.loadPrinters();
    this.loadMyPrinter();
    this.branding.load();
    this.api.get<Array<{ costingMethodId: number; methodName: string }>>('/settings/costing-methods').subscribe({
      next: res => {
        this.costingMethods = (res.data ?? []).map(m => ({
          id: m.costingMethodId,
          name: m.methodName
        }));
      }
    });
  }

  loadPrinters(): void {
    this.loadingPrinters = true;
    this.saleReceipt
      .listPrinters()
      .pipe(finalize(() => (this.loadingPrinters = false)))
      .subscribe({
        next: printers => (this.installedPrinters = printers),
        error: () => (this.installedPrinters = [])
      });
  }

  loadMyPrinter(): void {
    this.saleReceipt.loadSettings().subscribe({
      next: s => {
        this.myPrinterName = (s.myPrinterName || '').trim();
      },
      error: () => {
        this.myPrinterName = '';
      }
    });
  }

  get printSettings(): AppSetting[] {
    return this.appSettings.filter(s => s.category === 'Print');
  }

  get shopDefaultPrinterSetting(): AppSetting | undefined {
    return this.appSettings.find(s => s.settingKey === 'ThermalPrinterName');
  }

  get otherPrintSettings(): AppSetting[] {
    return this.printSettings.filter(s => s.settingKey !== 'ThermalPrinterName');
  }

  get saleSettings(): AppSetting[] {
    return this.appSettings.filter(s =>
      s.settingKey === 'SaleDocumentLabel'
      || s.settingKey === 'SaleShowProfit'
      || s.settingKey === 'SaleShowCustomerBalance'
      || s.settingKey === 'SaleShowBottomButtons'
      || s.settingKey === 'SaleShowSaveConfirm'
      || s.settingKey === 'SaleShowDiscountTax'
      || s.settingKey === 'SaleShowLineDiscount'
      || s.settingKey === 'SaleLineDiscountMode'
      || s.settingKey === 'SaleShowLineCost'
    );
  }

  saleSetting(key: string): AppSetting | undefined {
    return this.appSettings.find(s => s.settingKey === key);
  }

  get purchaseSettings(): AppSetting[] {
    return this.appSettings.filter(s => s.settingKey === 'PurchaseShowTpExtraDiscount');
  }

  purchaseSetting(key: string): AppSetting | undefined {
    return this.appSettings.find(s => s.settingKey === key);
  }

  get lineDiscountEnabled(): boolean {
    return (this.saleSetting('SaleShowLineDiscount')?.settingValue || '').toLowerCase() === 'true';
  }

  get selectedLineDiscountMode(): 'amount' | 'percent' {
    return this.saleSetting('SaleLineDiscountMode')?.settingValue === 'percent' ? 'percent' : 'amount';
  }

  selectLineDiscountMode(value: 'amount' | 'percent'): void {
    const s = this.saleSetting('SaleLineDiscountMode');
    if (!s) return;
    s.settingValue = value;
  }

  get receiptLayoutSetting(): AppSetting | undefined {
    return this.appSettings.find(s => s.settingKey === 'ReceiptLayout');
  }

  get selectedReceiptLayout(): string {
    return this.receiptLayoutSetting?.settingValue || 'Classic';
  }

  selectReceiptLayout(value: string): void {
    if (!this.receiptLayoutSetting) return;
    this.receiptLayoutSetting.settingValue = value;
  }

  get receiptPreviewShop(): string {
    const v = this.companyForm.getRawValue();
    return (v.tradeName || v.companyName || this.companyProfile?.tradeName || this.companyProfile?.companyName || 'Shop Name').trim();
  }

  get receiptPreviewPhone(): string {
    return (this.companyForm.getRawValue().phone || this.companyProfile?.phone || '').trim();
  }

  get receiptPreviewFooter(): string {
    return this.printSetting('InvoiceFooter')?.settingValue?.trim() || 'Thank you for your business!';
  }

  readonly receiptLayoutOptions: SearchableSelectOption[] = [
    { value: 'Classic', label: 'Sales receipt' },
    { value: 'DistributorBill', label: 'Sale bill (qty, rate, amount)' }
  ];

  readonly saleDocumentLabelOptions: SearchableSelectOption[] = [
    { value: 'Invoice', label: 'Invoice' },
    { value: 'Bill', label: 'Bill' }
  ];

  get otherSettings(): AppSetting[] {
    const removedKeys = new Set([
      'FeatureBatchExpiryEnabled',
      'FeatureHrEnabled',
      'FieldCustomerNic',
      'FieldSaleVehicleNo'
    ]);
    return this.appSettings.filter(
      s => s.category !== 'Print'
        && s.category !== 'Client'
        && s.settingKey !== 'CostingMethodLocked'
        && s.settingKey !== 'DatabaseBackupPath'
        && s.settingKey !== 'DatabaseBackupAutoEnabled'
        && s.settingKey !== 'DatabaseBackupAutoTime'
        && s.settingKey !== 'DatabaseBackupLastAutoRun'
        && s.settingKey !== 'DatabaseBackupIntervalHours'
        && s.settingKey !== 'GoogleDriveBackupFolder'
        && s.settingKey !== 'DatabaseBackupLastIntervalRun'
        && s.settingKey !== 'GoogleDriveRefreshToken'
        && s.settingKey !== 'GoogleDriveConnectedEmail'
        && !removedKeys.has(s.settingKey)
    );
  }

  get backupPathSetting(): AppSetting | undefined {
    return this.appSettings.find(s => s.settingKey === 'DatabaseBackupPath');
  }

  get backupReminderTimeSetting(): AppSetting | undefined {
    return this.appSettings.find(s => s.settingKey === 'DatabaseBackupAutoTime');
  }

  get backupReminderEnabledSetting(): AppSetting | undefined {
    return this.appSettings.find(s => s.settingKey === 'DatabaseBackupAutoEnabled');
  }

  get backupReminderEnabled(): boolean {
    return (this.backupReminderEnabledSetting?.settingValue || '').toLowerCase() === 'true';
  }

  set backupReminderEnabled(value: boolean) {
    if (this.backupReminderEnabledSetting) {
      this.backupReminderEnabledSetting.settingValue = value ? 'true' : 'false';
    }
  }

  printSetting(key: string): AppSetting | undefined {
    return this.appSettings.find(s => s.settingKey === key);
  }

  paperWidthOptions(): Array<{ value: string; label: string }> {
    return [
      { value: '58', label: '58 mm (narrow)' },
      { value: '80', label: '80 mm (standard)' }
    ];
  }

  load(): void {
    this.loading = true;
    this.errorMessage = '';
    this.api.get<CompanyProfile>('/settings/company').subscribe({
      next: res => {
        const c = res.data;
        if (c) {
          this.companyProfile = c;
          this.costingMethodLocked = !!c.isCostingMethodLocked;
          this.companyForm.patchValue({
            companyName: c.companyName,
            tradeName: c.tradeName,
            address: c.address,
            city: c.city,
            phone: c.phone,
            email: c.email,
            defaultTaxRate: c.defaultTaxRate,
            defaultCostingMethodId: this.costingMethodLocked ? c.defaultCostingMethodId : null
          });
          if (this.costingMethodLocked) {
            this.companyForm.get('defaultCostingMethodId')?.disable({ emitEvent: false });
          } else {
            this.companyForm.get('defaultCostingMethodId')?.enable({ emitEvent: false });
          }
        }
      },
      error: () => (this.errorMessage = 'Cannot load company profile.')
    });

    this.api
      .get<AppSetting[]>('/settings/app-settings')
      .pipe(
        finalize(() => {
          this.loading = false;
          this.pageKeyboard.focusCurrentPage();
        })
      )
      .subscribe({
        next: res => {
          this.appSettings = res.data ?? [];
          this.ensureBackupPathSetting();
          this.ensureBackupReminderEnabledSetting();
          this.ensureBackupReminderTimeSetting();
          this.ensureDashboardLayoutSetting();
          this.ensureUiDensitySetting();
          this.ensureSaleClientSettings();
          this.ensurePurchaseClientSettings();
          this.ensureProductSerialLabelSetting();
        },
        error: () => (this.errorMessage = 'Cannot load app settings.')
      });
  }

  private ensureDashboardLayoutSetting(): void {
    if (this.appSettings.some(s => s.settingKey === 'DashboardLayout')) return;
    this.appSettings = [
      ...this.appSettings,
      {
        settingId: 0,
        settingKey: 'DashboardLayout',
        settingValue: 'simple',
        category: 'Client',
        description: 'Home dashboard: simple, full, or actions'
      }
    ];
  }

  private ensureProductSerialLabelSetting(): void {
    if (this.appSettings.some(s => s.settingKey === 'ProductSerialLabel')) return;
    this.appSettings = [
      ...this.appSettings,
      {
        settingId: 0,
        settingKey: 'ProductSerialLabel',
        settingValue: 'Serial',
        category: 'Inventory',
        description: 'Product code word on Products page: Serial or ShortName'
      }
    ];
  }

  private ensureUiDensitySetting(): void {
    if (this.appSettings.some(s => s.settingKey === 'UiDensity')) return;
    this.appSettings = [
      ...this.appSettings,
      {
        settingId: 0,
        settingKey: 'UiDensity',
        settingValue: 'compact',
        category: 'Client',
        description: 'Form control size: compact or comfortable'
      }
    ];
  }

  /** Ensure purchase-page toggles exist even on older databases. */
  private ensurePurchaseClientSettings(): void {
    if (this.appSettings.some(s => s.settingKey === 'PurchaseShowTpExtraDiscount')) return;
    this.appSettings = [
      ...this.appSettings,
      {
        settingId: 0,
        settingKey: 'PurchaseShowTpExtraDiscount',
        settingValue: 'false',
        category: 'Client',
        description: 'Purchase TP + Extra + Retail/piece; sale Pc/Pack/Box from product pack levels'
      }
    ];
  }

  /** Ensure sale-page toggles exist even on older databases. */
  private ensureSaleClientSettings(): void {
    const defaults: Array<{ settingKey: string; settingValue: string; description: string }> = [
      {
        settingKey: 'SaleShowSaveConfirm',
        settingValue: 'true',
        description: 'Show save popup (Sale / Sale & Print / Sale & Digital). Off = save and print with no popup'
      },
      {
        settingKey: 'SaleShowDiscountTax',
        settingValue: 'false',
        description: 'Show discount & tax section on the sale page'
      },
      {
        settingKey: 'SaleShowLineDiscount',
        settingValue: 'false',
        description: 'Show Disc column on each sale line'
      },
      {
        settingKey: 'SaleLineDiscountMode',
        settingValue: 'amount',
        description: 'Line Disc column input: amount (Rs) or percent (%)'
      },
      {
        settingKey: 'SaleShowLineCost',
        settingValue: 'false',
        description: 'Show purchase/cost on each sale line (staff screen only)'
      },
      {
        settingKey: 'SaleShowBottomButtons',
        settingValue: 'false',
        description: 'Bottom toolbar on sale page (Search, Previous, Next, Print, Clear, Save, Delete)'
      },
      {
        settingKey: 'SaleShowCustomerBalance',
        settingValue: 'false',
        description: 'Show customer previous balance on sale page'
      },
      {
        settingKey: 'SaleShowProfit',
        settingValue: 'true',
        description: 'Show profit on sale list and reports'
      }
    ];

    for (const d of defaults) {
      if (this.appSettings.some(s => s.settingKey === d.settingKey)) continue;
      this.appSettings = [
        ...this.appSettings,
        {
          settingId: 0,
          settingKey: d.settingKey,
          settingValue: d.settingValue,
          category: 'Client',
          description: d.description
        }
      ];
    }
  }

  get dashboardLayoutSetting(): AppSetting | undefined {
    return this.appSettings.find(s => s.settingKey === 'DashboardLayout');
  }

  get selectedDashboardLayout(): string {
    const v = (this.dashboardLayoutSetting?.settingValue || 'simple').toLowerCase();
    if (v === 'full') return 'full';
    if (v === 'actions') return 'actions';
    return 'simple';
  }

  selectDashboardLayout(value: 'simple' | 'full' | 'actions'): void {
    if (!this.dashboardLayoutSetting) return;
    this.dashboardLayoutSetting.settingValue = value;
  }

  get uiDensitySetting(): AppSetting | undefined {
    return this.appSettings.find(s => s.settingKey === 'UiDensity');
  }

  get selectedUiDensity(): string {
    return this.uiDensitySetting?.settingValue === 'comfortable' ? 'comfortable' : 'compact';
  }

  selectUiDensity(value: 'compact' | 'comfortable'): void {
    if (!this.uiDensitySetting) return;
    this.uiDensitySetting.settingValue = value;
  }

  private ensureBackupPathSetting(): void {
    const existing = this.appSettings.find(s => s.settingKey === 'DatabaseBackupPath');
    if (existing) {
      existing.settingValue = (existing.settingValue || 'F:\\InvDB.bak').replace(/\.sql$/i, '.bak');
    } else {
      this.appSettings = [
        ...this.appSettings,
        {
          settingId: 0,
          settingKey: 'DatabaseBackupPath',
          settingValue: 'F:\\InvDB.bak',
          category: 'System',
          description: 'Native SQL Server .bak backup file path'
        }
      ];
    }
  }

  private ensureBackupReminderEnabledSetting(): void {
    if (this.appSettings.some(s => s.settingKey === 'DatabaseBackupAutoEnabled')) return;
    this.appSettings = [
      ...this.appSettings,
      {
        settingId: 0,
        settingKey: 'DatabaseBackupAutoEnabled',
        settingValue: 'false',
        category: 'System',
        description: 'When true, show daily backup reminder popup at the configured time'
      }
    ];
  }

  private ensureBackupReminderTimeSetting(): void {
    const existing = this.appSettings.find(s => s.settingKey === 'DatabaseBackupAutoTime');
    if (existing) {
      const m = (existing.settingValue || '').trim().match(/^(\d{1,2}):(\d{2})$/);
      existing.settingValue = m
        ? `${m[1].padStart(2, '0')}:${m[2]}`
        : '00:00';
      return;
    }
    this.appSettings = [
      ...this.appSettings,
      {
        settingId: 0,
        settingKey: 'DatabaseBackupAutoTime',
        settingValue: '00:00',
        category: 'System',
        description: 'Daily backup reminder popup time (HH:mm, local PC time)'
      }
    ];
  }

  onLogoSelected(event: Event, input: HTMLInputElement): void {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;

    if (!/\.(jpe?g|png)$/i.test(file.name)) {
      this.errorMessage = 'Logo must be a JPG or PNG image.';
      input.value = '';
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      this.errorMessage = 'Logo must be 2 MB or smaller.';
      input.value = '';
      return;
    }

    this.uploadingLogo = true;
    this.message = '';
    this.errorMessage = '';
    const body = new FormData();
    body.append('file', file, file.name);
    this.api
      .postForm('/settings/company/logo', body)
      .pipe(finalize(() => {
        this.uploadingLogo = false;
        input.value = '';
      }))
      .subscribe({
        next: () => {
          this.message = 'Company logo saved. It will appear on digital invoices.';
          void this.branding.refreshLogo();
        },
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Could not upload logo.'))
      });
  }

  removeLogo(input: HTMLInputElement): void {
    this.uploadingLogo = true;
    this.message = '';
    this.errorMessage = '';
    this.api
      .delete('/settings/company/logo')
      .pipe(finalize(() => {
        this.uploadingLogo = false;
        input.value = '';
      }))
      .subscribe({
        next: () => {
          this.message = 'Company logo removed.';
          void this.branding.refreshLogo();
        },
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Could not remove logo.'))
      });
  }

  saveCompany(): void {
    if (this.saving || this.companyForm.get('companyName')?.invalid) {
      this.companyForm.markAllAsTouched();
      return;
    }
    this.saving = true;
    this.message = '';
    this.errorMessage = '';
    const v = this.companyForm.getRawValue();
    const costingSelected =
      !this.costingMethodLocked &&
      v.defaultCostingMethodId != null &&
      Number(v.defaultCostingMethodId) > 0;

    const body: UpdateCompanyBody = {
      companyName: v.companyName?.trim() ?? '',
      tradeName: v.tradeName?.trim() || null,
      address: v.address?.trim() || null,
      city: v.city?.trim() || null,
      phone: v.phone?.trim() || null,
      email: v.email?.trim() || null,
      defaultTaxRate: Number(v.defaultTaxRate) || 0
    };

    if (costingSelected) {
      body.defaultCostingMethodId = Number(v.defaultCostingMethodId);
    }

    this.api
      .put('/settings/company', body)
      .pipe(finalize(() => (this.saving = false)))
      .subscribe({
        next: () => {
          if (costingSelected) {
            this.costingMethodLocked = true;
            this.companyForm.get('defaultCostingMethodId')?.disable({ emitEvent: false });
            this.message = 'Company profile saved. Inventory costing is now locked.';
          } else {
            this.message = this.costingMethodLocked
              ? 'Company profile saved.'
              : 'Company profile saved. You can set inventory costing later.';
          }
          this.branding.load();
          if (this.companyProfile) {
            this.companyProfile = {
              ...this.companyProfile,
              companyName: body.companyName,
              tradeName: body.tradeName ?? undefined,
              address: body.address ?? undefined,
              city: body.city ?? undefined,
              phone: body.phone ?? undefined,
              email: body.email ?? undefined,
              defaultTaxRate: body.defaultTaxRate,
              defaultCostingMethodId: costingSelected
                ? Number(body.defaultCostingMethodId)
                : this.companyProfile.defaultCostingMethodId,
              isCostingMethodLocked: this.costingMethodLocked
            };
          }
        },
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Save failed.'))
      });
  }

  changePassword(): void {
    if (this.changingPassword || this.passwordForm.invalid) {
      this.passwordForm.markAllAsTouched();
      return;
    }

    const v = this.passwordForm.getRawValue();
    if (v.newPassword !== v.confirmPassword) {
      this.errorMessage = 'New password and confirmation do not match.';
      return;
    }

    this.changingPassword = true;
    this.message = '';
    this.errorMessage = '';
    this.api
      .post('/auth/change-password', {
        currentPassword: v.currentPassword,
        newPassword: v.newPassword
      })
      .pipe(finalize(() => (this.changingPassword = false)))
      .subscribe({
        next: () => {
          this.message = 'Password changed successfully.';
          this.passwordForm.reset();
        },
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Password change failed.'))
      });
  }

  saveAppSettings(): void {
    this.saving = true;
    this.message = '';
    this.errorMessage = '';
    this.saleReceipt.setWorkstationPrinterName(this.workstationPrinterName);
    const body = {
      settings: this.appSettings.map(s => ({ settingKey: s.settingKey, settingValue: s.settingValue }))
    };
    this.api
      .put('/settings/app-settings', body)
      .subscribe({
        next: () => {
          this.saleReceipt.saveMyPrinter(this.myPrinterName).pipe(finalize(() => (this.saving = false))).subscribe({
            next: () => {
              this.message =
                this.activeTab === 'purchase'
                  ? 'Purchase settings saved.'
                  : this.activeTab === 'sale'
                    ? 'Sale settings saved.'
                    : 'Settings saved.';
              this.clientProfile.load(true);
            },
            error: err => (this.errorMessage = getApiErrorMessage(err, 'Could not save your printer.'))
          });
        },
        error: err => {
          this.saving = false;
          this.errorMessage = getApiErrorMessage(err, 'Save failed.');
        }
      });
  }

  settingLabel(key: string): string {
    const map: Record<string, string> = {
      InvoiceFooter: 'Receipt footer text',
      ThermalPrinterName: 'Shop default printer',
      ThermalPaperWidthMm: 'Paper width (mm)',
      AutoPrintSaleReceipt: 'Also used on Receipt tab — when save popup is off, receipt prints on save',
      LowStockAlert: 'Low stock alerts on dashboard',
      DefaultLocationId: 'Default store location ID',
      AllowNegativeStock: 'Allow selling without stock',
      EnableProductShortKeys: 'Product short keys on sale/purchase',
      ProductSearchMode: 'Sale/purchase product search',
      ProductSerialLabel: 'Product code label (Serial # or Short name)',
      EnableProductBulkUpload: 'Product sheet uploader on Products page',
      CostingMethodLocked: 'Inventory costing locked',
      DatabaseBackupPath: 'SQL Server .bak backup file path',
      ClientCode: 'Client code',
      ReceiptLayout: 'Receipt format',
      SaleDocumentLabel: 'Sale number label',
      SaleShowProfit: 'Show profit',
      SaleShowCustomerBalance: 'Show customer previous balance',
      SaleShowBottomButtons: 'Sale book layout (Amount due / Received / Change — hides Cash, Credit, Partial)',
      SaleShowSaveConfirm: 'Show save popup (Sale / Sale & Print / Sale & Digital)',
      SaleShowDiscountTax: 'Show discount & tax section',
      SaleShowLineDiscount: 'Show line item discount (Disc column)',
      SaleLineDiscountMode: 'Line discount mode',
      SaleShowLineCost: 'Show purchase / cost on line',
      PurchaseShowTpExtraDiscount: 'Purchase TP, Extra & Retail (packing)',
      EnabledReports: 'Extra reports',
      DashboardLayout: 'Home dashboard',
      UiDensity: 'Form control size',
      KeepBusinessDateUntilRestart: 'Keep the open day after midnight',
    };
    return map[key] ?? key;
  }

  isBooleanSetting(key: string): boolean {
    return key === 'LowStockAlert'
      || key === 'AllowNegativeStock'
      || key === 'EnableProductShortKeys'
      || key === 'EnableProductBulkUpload'
      || key === 'AutoPrintSaleReceipt'
      || key === 'SaleShowProfit'
      || key === 'SaleShowCustomerBalance'
      || key === 'SaleShowBottomButtons'
      || key === 'SaleShowSaveConfirm'
      || key === 'SaleShowDiscountTax'
      || key === 'SaleShowLineDiscount'
      || key === 'SaleShowLineCost'
      || key === 'PurchaseShowTpExtraDiscount'
      || key === 'KeepBusinessDateUntilRestart';
  }

  isProductSearchModeSetting(key: string): boolean {
    return key === 'ProductSearchMode';
  }

  isProductSerialLabelSetting(key: string): boolean {
    return key === 'ProductSerialLabel';
  }

  isReceiptLayoutSetting(key: string): boolean {
    return key === 'ReceiptLayout';
  }

  isSaleDocumentLabelSetting(key: string): boolean {
    return key === 'SaleDocumentLabel';
  }

  isClientCodeSetting(key: string): boolean {
    return key === 'ClientCode';
  }

  isEnabledReportsSetting(key: string): boolean {
    return key === 'EnabledReports';
  }

  extraReportEnabled(id: string): boolean {
    const setting = this.appSettings.find(s => s.settingKey === 'EnabledReports');
    const list = (setting?.settingValue || '').split(',').map(x => x.trim().toLowerCase());
    return list.includes(id.toLowerCase());
  }

  toggleExtraReport(id: string, enabled: boolean): void {
    const setting = this.appSettings.find(s => s.settingKey === 'EnabledReports');
    if (!setting) return;
    const core = ['sales', 'purchases', 'stock', 'profit', 'expenses', 'ledgers', 'cash-bank'];
    const current = (setting.settingValue || '')
      .split(',')
      .map(x => x.trim())
      .filter(Boolean);
    const base = current.length ? current.filter(x => x.toLowerCase() !== id.toLowerCase()) : [...core];
    setting.settingValue = enabled ? [...base, id].join(',') : base.join(',');
  }

  isPaperWidthSetting(key: string): boolean {
    return key === 'ThermalPaperWidthMm';
  }

  isPrinterNameSetting(key: string): boolean {
    return key === 'ThermalPrinterName';
  }

  isPrinterInstalled(name: string | null | undefined): boolean {
    const n = (name ?? '').trim();
    if (!n) return false;
    return this.installedPrinters.some(p => p.localeCompare(n, undefined, { sensitivity: 'accent' }) === 0);
  }

  saveBackupPath(): void {
    const setting = this.backupPathSetting;
    if (!setting) return;

    const path = setting.settingValue?.trim();
    if (!path) {
      this.errorMessage = 'Enter a backup path (for example F:\\InvDB.bak).';
      return;
    }
    if (!/\.bak$/i.test(path)) {
      this.errorMessage = 'Backup path must end with .bak';
      return;
    }

    this.saving = true;
    this.message = '';
    this.errorMessage = '';
    this.api
      .put('/settings/app-settings', {
        settings: [{ settingKey: 'DatabaseBackupPath', settingValue: path }]
      })
      .pipe(finalize(() => (this.saving = false)))
      .subscribe({
        next: () => (this.message = 'Backup path saved.'),
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Save failed.'))
      });
  }

  saveBackupReminderSettings(): void {
    const enabledSetting = this.backupReminderEnabledSetting;
    const timeSetting = this.backupReminderTimeSetting;
    if (!enabledSetting || !timeSetting) return;

    const enabled = this.backupReminderEnabled;
    const raw = (timeSetting.settingValue || '').trim();
    const m = raw.match(/^(\d{1,2}):(\d{2})$/);
    if (!m) {
      this.errorMessage = 'Enter reminder time as HH:mm (for example 23:00).';
      return;
    }
    const hours = Number(m[1]);
    const minutes = Number(m[2]);
    if (hours > 23 || minutes > 59) {
      this.errorMessage = 'Reminder time must be a valid time between 00:00 and 23:59.';
      return;
    }
    const normalized = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
    timeSetting.settingValue = normalized;
    enabledSetting.settingValue = enabled ? 'true' : 'false';

    this.saving = true;
    this.message = '';
    this.errorMessage = '';
    this.api
      .put('/settings/app-settings', {
        settings: [
          { settingKey: 'DatabaseBackupAutoEnabled', settingValue: enabledSetting.settingValue },
          { settingKey: 'DatabaseBackupAutoTime', settingValue: normalized }
        ]
      })
      .pipe(finalize(() => (this.saving = false)))
      .subscribe({
        next: () => {
          this.backupReminder.invalidateScheduleCache();
          this.message = enabled
            ? `Daily backup reminder enabled at ${normalized}. Keep the app open at that time.`
            : 'Daily backup reminder disabled.';
        },
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Save failed.'))
      });
  }

  createDatabaseBackup(): void {
    if (this.backingUpDatabase) return;

    const path = this.backupPathSetting?.settingValue?.trim();
    if (!path) {
      this.errorMessage = 'Set and save the backup file path first.';
      return;
    }

    this.message = '';
    this.errorMessage = '';
    this.backingUpDatabase = true;

    this.api
      .post<{ filePath: string; fileName: string }>('/settings/database-backup', {})
      .pipe(finalize(() => (this.backingUpDatabase = false)))
      .subscribe({
        next: res => {
          const savedPath = res.data?.filePath || path;
          this.message = res.message || `Database backup saved to ${savedPath}.`;
        },
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Database backup failed.'))
      });
  }
}
