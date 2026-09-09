import { Component, OnInit } from '@angular/core';
import { SearchableSelectOption } from '../../shared/components/searchable-select/searchable-select.models';
import { FormBuilder, Validators } from '@angular/forms';
import { finalize } from 'rxjs';
import { ApiService } from '../../core/services/api.service';
import { CompanyBrandingService } from '../../core/services/company-branding.service';
import { ClientProfileService } from '../../core/services/client-profile.service';
import { SaleReceiptService } from '../../core/services/sale-receipt.service';
import { getApiErrorMessage } from '../../core/models/api.models';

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
  backingUpDatabase = false;
  companyProfile: CompanyProfile | null = null;

  companyForm;
  passwordForm;
  changingPassword = false;
  costingMethods: Array<{ id: number; name: string }> = [];
  costingMethodLocked = false;
  activeTab: 'company' | 'sale' | 'receipt' | 'preferences' | 'backup' | 'password' = 'company';

  setTab(tab: typeof this.activeTab): void {
    this.activeTab = tab;
    this.message = '';
    this.errorMessage = '';
  }

  readonly yesNoOptions: SearchableSelectOption[] = [
    { value: 'true', label: 'Yes' },
    { value: 'false', label: 'No' }
  ];

  readonly productSearchModeOptions: SearchableSelectOption[] = [
    { value: 'Name', label: 'Search by product name' },
    { value: 'Serial', label: 'Search by serial number' },
    { value: 'Both', label: 'Search by name or serial' }
  ];

  get costingMethodOptions(): SearchableSelectOption[] {
    return this.costingMethods.map(m => ({ value: m.id, label: m.name }));
  }

  constructor(
    private api: ApiService,
    private fb: FormBuilder,
    private branding: CompanyBrandingService,
    private clientProfile: ClientProfileService,
    private saleReceipt: SaleReceiptService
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
    this.load();
    this.loadPrinters();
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

  get printSettings(): AppSetting[] {
    return this.appSettings.filter(s => s.category === 'Print');
  }

  get saleSettings(): AppSetting[] {
    return this.appSettings.filter(s =>
      s.settingKey === 'SaleDocumentLabel'
      || s.settingKey === 'SaleShowProfit'
      || s.settingKey === 'SaleShowCustomerBalance'
      || s.settingKey === 'SaleShowBottomButtons'
      || s.settingKey === 'SaleShowSaveConfirm'
      || s.settingKey === 'SaleShowDiscountTax'
    );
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
    return this.appSettings.filter(
      s => s.category !== 'Print'
        && s.category !== 'Client'
        && s.settingKey !== 'CostingMethodLocked'
        && s.settingKey !== 'DatabaseBackupPath'
        && s.settingKey !== 'DatabaseBackupAutoEnabled'
        && s.settingKey !== 'DatabaseBackupAutoTime'
        && s.settingKey !== 'DatabaseBackupLastAutoRun'
    );
  }

  get backupPathSetting(): AppSetting | undefined {
    return this.appSettings.find(s => s.settingKey === 'DatabaseBackupPath');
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
      .pipe(finalize(() => (this.loading = false)))
      .subscribe({
        next: res => {
          this.appSettings = res.data ?? [];
          this.ensureBackupPathSetting();
          this.ensureDashboardLayoutSetting();
          this.ensureSaleClientSettings();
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
        description: 'Home dashboard: simple (easy) or full (detailed)'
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
    return this.dashboardLayoutSetting?.settingValue === 'full' ? 'full' : 'simple';
  }

  selectDashboardLayout(value: 'simple' | 'full'): void {
    if (!this.dashboardLayoutSetting) return;
    this.dashboardLayoutSetting.settingValue = value;
  }

  private ensureBackupPathSetting(): void {
    const existing = this.appSettings.find(s => s.settingKey === 'DatabaseBackupPath');
    if (existing) {
      existing.settingValue = (existing.settingValue || 'D:\\InvDB.sql').replace(/\.bak$/i, '.sql');
    } else {
      this.appSettings = [
        ...this.appSettings,
        {
          settingId: 0,
          settingKey: 'DatabaseBackupPath',
          settingValue: 'D:\\InvDB.sql',
          category: 'System',
          description: 'Portable database SQL backup path'
        }
      ];
    }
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
    const body = {
      settings: this.appSettings.map(s => ({ settingKey: s.settingKey, settingValue: s.settingValue }))
    };
    this.api
      .put('/settings/app-settings', body)
      .pipe(finalize(() => (this.saving = false)))
      .subscribe({
        next: () => {
          this.message = 'App settings saved.';
          this.clientProfile.load(true);
        },
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Save failed.'))
      });
  }

  settingLabel(key: string): string {
    const map: Record<string, string> = {
      InvoiceFooter: 'Receipt footer text',
      ThermalPrinterName: 'Thermal printer name',
      ThermalPaperWidthMm: 'Paper width (mm)',
      AutoPrintSaleReceipt: 'Also used on Receipt tab — when save popup is off, receipt prints on save',
      LowStockAlert: 'Low stock alerts on dashboard',
      DefaultLocationId: 'Default store location ID',
      AllowNegativeStock: 'Allow selling without stock',
      EnableProductShortKeys: 'Product short keys on sale/purchase',
      ProductSearchMode: 'Sale/purchase product search',
      EnableProductBulkUpload: 'Product sheet uploader on Products page',
      CostingMethodLocked: 'Inventory costing locked',
      DatabaseBackupPath: 'Portable SQL backup file path',
      ClientCode: 'Client code',
      ReceiptLayout: 'Receipt format',
      SaleDocumentLabel: 'Sale number label',
      SaleShowProfit: 'Show profit',
      SaleShowCustomerBalance: 'Show customer previous balance',
      SaleShowBottomButtons: 'Sale book layout (Amount due / Received / Change — hides Cash, Credit, Partial)',
      SaleShowSaveConfirm: 'Show save popup (Sale / Sale & Print / Sale & Digital)',
      SaleShowDiscountTax: 'Show discount & tax section',
      EnabledReports: 'Extra reports',
      DashboardLayout: 'Home dashboard'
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
      || key === 'SaleShowDiscountTax';
  }

  isProductSearchModeSetting(key: string): boolean {
    return key === 'ProductSearchMode';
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
      this.errorMessage = 'Enter a SQL backup path (for example D:\\InvDB.sql).';
      return;
    }
    if (!/\.sql$/i.test(path)) {
      this.errorMessage = 'Backup path must end with .sql';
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
