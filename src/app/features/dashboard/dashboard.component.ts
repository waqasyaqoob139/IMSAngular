import { Component, OnInit } from '@angular/core';
import {
  businessTodayIsoDate,
  formatAppDate,
  formatAppDateLong,
  parseApiDateTime,
  toIsoDateForInput
} from '../../core/utils/date-format';
import { finalize } from 'rxjs';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ClientProfileService } from '../../core/services/client-profile.service';
import { getApiErrorMessage } from '../../core/models/api.models';

interface RecentActivityStep {
  type: string;
  id: number;
  documentNumber: string;
  activityDate: string;
  amount: number;
}

interface RecentActivityGroup {
  category: string;
  parentId: number;
  parentDocumentNumber: string;
  partyName: string;
  latestActivityDate: string;
  netAmount: number;
  steps: RecentActivityStep[];
}

interface DashboardData {
  todaySales: number;
  todayPurchase: number;
  todayProfit: number;
  monthProfit: number;
  cashInHand: number;
  bankBalance: number;
  customerOutstanding: number;
  supplierOutstanding: number;
  lowStockCount: number;
  outOfStockCount: number;
  topCustomersToCollect: Array<{ partyId: number; partyName: string; balance: number }>;
  topSuppliersToPay: Array<{ partyId: number; partyName: string; balance: number }>;
  recentActivityGroups: RecentActivityGroup[];
  lowStockAlertEnabled?: boolean;
}

interface MetricTile {
  label: string;
  value: number;
  tone: string;
  icon: string;
  isCount?: boolean;
  route: string;
  actionLabel?: string;
}

type ActivityFilter = 'all' | 'sales' | 'purchases';

interface QuickAction {
  label: string;
  route: string;
  tone: string;
  icon: string;
  primary?: boolean;
}

interface DashboardInsight {
  title: string;
  detail: string;
  route: string;
  queryParams?: Record<string, string | number | boolean>;
  tone: 'danger' | 'warning' | 'collect' | 'pay';
  icon: string;
}

@Component({
  selector: 'app-dashboard',
  templateUrl: './dashboard.component.html',
  styleUrl: './dashboard.component.scss',
  standalone: false
})
export class DashboardComponent implements OnInit {
  private static readonly FIGURES_VISIBLE_KEY = 'ims.dashboard.figuresVisible';
  private static readonly ACTIVITY_PREVIEW_LIMIT = 5;

  data: DashboardData | null = null;
  loading = true;
  errorMessage = '';
  lowStockAlertEnabled = true;
  activityFilter: 'all' | 'sales' | 'purchases' = 'all';
  activityShowAll = false;
  glanceStats: MetricTile[] = [];
  figuresVisible = false;
  selectedDate = businessTodayIsoDate();
  dashboardLoading = false;

  /** Open business day (frozen after midnight when KeepBusinessDateUntilRestart is on). */
  get businessToday(): string {
    return businessTodayIsoDate();
  }

  readonly quickActions: QuickAction[] = [
    { label: 'New Sale', route: '/transactions/sales', tone: 'indigo', icon: '+', primary: true },
    { label: 'Purchase', route: '/transactions/purchases', tone: 'teal', icon: '↓' },
    { label: 'Collect Payment', route: '/transactions/customer-payments', tone: 'amber', icon: '₨' },
    { label: 'Pay Supplier', route: '/transactions/supplier-payments', tone: 'rose', icon: '←' },
    { label: 'Reports', route: '/reports', tone: 'slate', icon: '▤' }
  ];

  constructor(
    private api: ApiService,
    private auth: AuthService,
    private clientProfile: ClientProfileService
  ) {}

  ngOnInit(): void {
    this.figuresVisible = localStorage.getItem(DashboardComponent.FIGURES_VISIBLE_KEY) !== 'false';
    this.loadDashboard();
  }

  get isSimpleLayout(): boolean {
    return this.clientProfile.isSimpleDashboard();
  }

  get isActionsLayout(): boolean {
    return this.clientProfile.isActionsDashboard();
  }

  /** Easy home or shop home — same summary dashboard, shop home adds top action buttons. */
  get isEasyLayout(): boolean {
    return this.isSimpleLayout || this.isActionsLayout;
  }

  /** Shop home quick actions (Client B). Demand → low-stock report. */
  readonly shopActions: Array<{
    label: string;
    icon: string;
    route: string;
    queryParams?: Record<string, string | boolean>;
    tone: string;
  }> = [
    { label: 'Product', icon: '▣', route: '/masters/products', tone: 'violet' },
    { label: 'Customer', icon: '◉', route: '/masters/customers', tone: 'emerald' },
    { label: 'Supplier', icon: '◇', route: '/masters/suppliers', tone: 'coral' },
    { label: 'Purchase', icon: '↓', route: '/transactions/purchases', tone: 'teal' },
    { label: 'Sale', icon: '₨', route: '/transactions/sales', tone: 'indigo' },
    { label: 'Demand', icon: '!', route: '/reports/stock', queryParams: { belowMinimum: true }, tone: 'amber' },
    { label: 'Backup', icon: '☁', route: '/settings', queryParams: { tab: 'backup' }, tone: 'slate' },
    { label: 'Advance', icon: '◎', route: '/hr/salary-payments', tone: 'rose' }
  ];

  get greetingName(): string {
    const full = this.auth.currentUser()?.fullName?.trim() || this.auth.currentUser()?.username || '';
    const first = full.split(/\s+/)[0];
    return first || 'there';
  }

  get greeting(): string {
    const hour = new Date().getHours();
    const hello = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
    return `${hello}, ${this.greetingName}`;
  }

  get showEasyProfit(): boolean {
    return this.clientProfile.showProfit();
  }

  get easyLowStockCount(): number {
    if (!this.lowStockAlertEnabled) return 0;
    return this.data?.lowStockCount ?? 0;
  }

  get cashSharePercent(): number {
    const total = this.availableFunds;
    if (!this.data || total <= 0) return 0;
    return Math.min(100, Math.max(0, Math.round((this.data.cashInHand / total) * 100)));
  }

  get bankSharePercent(): number {
    if (this.availableFunds <= 0) return 0;
    return 100 - this.cashSharePercent;
  }

  get donutStyle(): string {
    if (this.availableFunds <= 0) {
      return 'conic-gradient(#d4e2ed 0deg 360deg)';
    }
    const cashDeg = this.cashSharePercent * 3.6;
    return `conic-gradient(#4682b4 0deg ${cashDeg}deg, #7c9eb8 ${cashDeg}deg 360deg)`;
  }

  get mixMax(): number {
    if (!this.data) return 1;
    const values = [this.data.todaySales, this.data.todayPurchase];
    if (this.showEasyProfit) values.push(Math.max(this.data.todayProfit, 0));
    return Math.max(...values, 1);
  }

  mixBarHeight(value: number): number {
    return Math.max(6, Math.round((Math.max(value, 0) / this.mixMax) * 100));
  }

  get outstandingMax(): number {
    if (!this.data) return 1;
    return Math.max(this.data.customerOutstanding, this.data.supplierOutstanding, 1);
  }

  outstandingBarWidth(value: number): number {
    return Math.round((Math.max(value, 0) / this.outstandingMax) * 100);
  }

  get isViewingToday(): boolean {
    return this.selectedDate === this.businessToday;
  }

  get headerDateLabel(): string {
    const d = this.parseSelectedDate();
    return d ? formatAppDateLong(d) : formatAppDate(this.selectedDate);
  }

  get salesHighlightLabel(): string {
    return this.isViewingToday ? "Today's sales" : `Sales on ${formatAppDate(this.selectedDate)}`;
  }

  get monthProfitLabel(): string {
    if (this.isViewingToday) return 'Month profit';
    const d = this.parseSelectedDate();
    if (!d) return 'Month profit';
    return `Profit through ${d.toLocaleDateString('en-PK', { day: 'numeric', month: 'short' })}`;
  }

  get duesSidebarMeta(): string {
    return 'Outstanding balances';
  }

  get recentActivityHint(): string {
    if (this.isViewingToday) return 'Latest sales and purchases — tap a row to open';
    return `Sales and purchases on ${formatAppDate(this.selectedDate)} — tap a row to open`;
  }

  onSelectedDateChange(value: string): void {
    const iso = toIsoDateForInput(value);
    if (iso === this.selectedDate) return;
    this.selectedDate = iso;
    this.activityShowAll = false;
    this.loadDashboard();
  }

  goToToday(): void {
    if (this.isViewingToday) return;
    this.selectedDate = this.businessToday;
    this.activityShowAll = false;
    this.loadDashboard();
  }

  private loadDashboard(): void {
    this.dashboardLoading = true;
    this.errorMessage = '';

    // Always send the selected day. When KeepBusinessDateUntilRestart is on, "today"
    // is the open business day (may be yesterday after midnight); omitting date would
    // make the API fall back to calendar today and hide those sales.
    const params: Record<string, string> = {
      date: this.selectedDate
    };

    this.api
      .get<DashboardData>('/dashboard', params)
      .pipe(finalize(() => {
        this.loading = false;
        this.dashboardLoading = false;
      }))
      .subscribe({
        next: res => {
          const raw = res.data as DashboardData & Record<string, unknown>;
          if (!raw) {
            this.data = null;
            return;
          }
          this.data = {
            ...raw,
            topCustomersToCollect: this.mapPartyBalances(
              raw.topCustomersToCollect ?? raw['TopCustomersToCollect']
            ),
            topSuppliersToPay: this.mapPartyBalances(raw.topSuppliersToPay ?? raw['TopSuppliersToPay'])
          };
          if (typeof raw.lowStockAlertEnabled === 'boolean') {
            this.lowStockAlertEnabled = raw.lowStockAlertEnabled;
          }
          this.buildMetricZones();
        },
        error: err =>
          (this.errorMessage = getApiErrorMessage(err, 'Cannot load dashboard. Restart the API if needed.'))
      });
  }

  private parseSelectedDate(): Date | null {
    const match = this.selectedDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return null;
    const d = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return Number.isNaN(d.getTime()) ? null : d;
  }

  dayMetricLabel(prefix: string): string {
    return this.isViewingToday ? `${prefix} today` : `${prefix} on ${formatAppDate(this.selectedDate)}`;
  }

  get showLowStockAlert(): boolean {
    return this.lowStockAlertEnabled && !!this.data && this.data.lowStockCount > 0;
  }

  get showOutOfStockAlert(): boolean {
    return !!this.data && this.data.outOfStockCount > 0;
  }

  get availableFunds(): number {
    if (!this.data) return 0;
    return this.data.cashInHand + this.data.bankBalance;
  }

  get hasTodayMovement(): boolean {
    if (!this.data) return false;
    return this.data.todaySales > 0 || this.data.todayPurchase > 0 || (this.showEasyProfit && this.data.todayProfit !== 0);
  }

  get todayMixHint(): string {
    if (!this.data || !this.hasTodayMovement) {
      return this.isViewingToday ? 'No sales or purchases yet today' : 'No sales or purchases on this date';
    }
    if (this.data.todaySales > this.data.todayPurchase) return 'Sales are ahead of purchases';
    if (this.data.todayPurchase > this.data.todaySales) return 'Purchases are higher than sales';
    return 'Sales and purchases are even';
  }

  get netPosition(): number {
    if (!this.data) return 0;
    return this.data.customerOutstanding - this.data.supplierOutstanding;
  }

  get netPositionLabel(): string {
    const net = this.netPosition;
    if (Math.abs(net) < 0.01) return 'Customer dues and supplier dues are even';
    if (net > 0) return `After supplier dues, you are still owed ${this.displayMoneyLabel(net)}`;
    return `Supplier dues are ${this.displayMoneyLabel(Math.abs(net))} more than customer dues`;
  }

  get stockHealthy(): boolean {
    return !this.showOutOfStockAlert && !this.showLowStockAlert;
  }

  get stockStatusLabel(): string {
    const out = this.data?.outOfStockCount ?? 0;
    const low = this.easyLowStockCount;
    if (out === 0 && low === 0) return 'All products are in stock';
    if (out > 0 && low > 0) return `${out} finished · ${low} running low`;
    if (out > 0) return `${out} product${out === 1 ? '' : 's'} finished`;
    return `${low} product${low === 1 ? '' : 's'} running low`;
  }

  get profitNegative(): boolean {
    return (this.data?.todayProfit ?? 0) < 0;
  }

  get activityCountLabel(): string {
    const n = this.filteredActivityGroups.length;
    if (!n) return this.isViewingToday ? 'No bills yet today' : 'No bills on this date';
    return n === 1 ? '1 bill' : `${n} bills`;
  }

  get smartInsights(): DashboardInsight[] {
    if (!this.data) return [];
    const insights: DashboardInsight[] = [];

    if (this.data.outOfStockCount > 0) {
      insights.push({
        title: `${this.data.outOfStockCount} product${this.data.outOfStockCount === 1 ? '' : 's'} out of stock`,
        detail: 'Restock these products to avoid missed sales.',
        route: '/reports/stock',
        queryParams: { maxStock: 0 },
        tone: 'danger',
        icon: '!'
      });
    }

    if (this.lowStockAlertEnabled && this.data.lowStockCount > 0) {
      insights.push({
        title: `${this.data.lowStockCount} product${this.data.lowStockCount === 1 ? '' : 's'} running low`,
        detail: 'Review stock levels before they run out.',
        route: '/reports/stock',
        queryParams: { belowMinimum: true },
        tone: 'warning',
        icon: '↓'
      });
    }

    return insights;
  }

  formatMoney(value: number, isCount = false): string {
    if (isCount) return new Intl.NumberFormat('en-PK').format(value);
    return new Intl.NumberFormat('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
  }

  toggleFiguresVisibility(): void {
    this.figuresVisible = !this.figuresVisible;
    localStorage.setItem(DashboardComponent.FIGURES_VISIBLE_KEY, String(this.figuresVisible));
  }

  displayMoney(value: number): string {
    if (!this.figuresVisible) return '***';
    return this.formatMoney(value);
  }

  displayMoneyLabel(value: number): string {
    if (!this.figuresVisible) return 'Rs ***';
    return `Rs ${this.formatMoney(value)}`;
  }

  displaySignedMoney(value: number, negative = false): string {
    if (!this.figuresVisible) return 'Rs ***';
    return `${negative ? '−' : ''}Rs ${this.formatMoney(value)}`;
  }

  partyBalanceBarWidth(balance: number, list: Array<{ balance: number }>): number {
    if (!list.length) return 0;
    const max = Math.max(...list.map(p => Number(p.balance) || 0), 1);
    return Math.round((Math.max(balance, 0) / max) * 100);
  }

  activityTypeLabel(group: RecentActivityGroup): string {
    return group.category === 'purchase' ? 'Purchase' : 'Sale';
  }

  activityPartyLabel(group: RecentActivityGroup): string {
    const name = group.partyName?.trim();
    if (!name) return group.category === 'purchase' ? 'Supplier' : 'Customer';
    return name;
  }

  groupPrimaryAmount(group: RecentActivityGroup): number {
    const primary = group.steps.find(s => s.type === 'sale' || s.type === 'purchase');
    return primary?.amount ?? group.netAmount;
  }

  groupReturnTotal(group: RecentActivityGroup): number {
    return group.steps
      .filter(s => this.isReturnActivity(s.type))
      .reduce((sum, s) => sum + s.amount, 0);
  }

  hasReturnActivity(group: RecentActivityGroup): boolean {
    return group.steps.some(s => this.isReturnActivity(s.type));
  }

  activityNote(group: RecentActivityGroup): string {
    if (!this.hasReturnActivity(group)) return '';
    if (this.isFullyReturned(group)) return 'Fully returned';
    if (!this.figuresVisible) return 'Partial return';
    return `Returned ${this.formatMoney(this.groupReturnTotal(group))}`;
  }

  activityAmountLabel(group: RecentActivityGroup): string {
    if (this.hasReturnActivity(group) && !this.isFullyReturned(group)) {
      return this.displayMoneyLabel(group.netAmount);
    }
    return this.displayMoneyLabel(this.groupPrimaryAmount(group));
  }

  activityAmountCaption(group: RecentActivityGroup): string {
    if (!this.hasReturnActivity(group) || this.isFullyReturned(group)) return '';
    return `Was ${this.displayMoneyLabel(this.groupPrimaryAmount(group))}`;
  }

  isFullyReturned(group: RecentActivityGroup): boolean {
    if (!this.hasReturnActivity(group)) return false;
    return Math.abs(group.netAmount) < 0.01;
  }

  activityWhen(iso: string): string {
    // Same UTC→local parse path as sale/purchase detail (`appDate` / formatAppDateTime).
    const d = parseApiDateTime(String(iso ?? '').trim());
    if (Number.isNaN(d.getTime())) return iso;

    const now = new Date();
    const open = businessTodayIsoDate();
    const openParts = open.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const startOfToday = openParts
      ? new Date(Number(openParts[1]), Number(openParts[2]) - 1, Number(openParts[3]))
      : new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfThat = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const dayDiff = Math.round((startOfToday.getTime() - startOfThat.getTime()) / 86_400_000);

    const hours = d.getHours();
    const mins = String(d.getMinutes()).padStart(2, '0');
    const ampm = hours >= 12 ? 'PM' : 'AM';
    const h12 = String(hours % 12 || 12).padStart(2, '0');
    const time = `${h12}:${mins} ${ampm}`;

    if (dayDiff === 0) return `Today, ${time}`;
    if (dayDiff === 1) return `Yesterday, ${time}`;
    if (dayDiff < 7) return `${dayDiff}d ago`;
    return d.toLocaleDateString('en-PK', { day: 'numeric', month: 'short' });
  }

  groupRoute(group: RecentActivityGroup): string[] {
    return group.category === 'purchase' ? ['/transactions/purchases'] : ['/transactions/sales'];
  }

  groupQueryParams(group: RecentActivityGroup): Record<string, string | number> {
    return { id: group.parentId };
  }

  isReturnActivity(type: string): boolean {
    return type === 'sale_return' || type === 'purchase_return';
  }

  setActivityFilter(filter: ActivityFilter): void {
    this.activityFilter = filter;
    this.activityShowAll = false;
  }

  showAllActivity(): void {
    this.activityShowAll = true;
  }

  get filteredActivityGroups(): RecentActivityGroup[] {
    if (!this.data?.recentActivityGroups.length) return [];
    const items = this.data.recentActivityGroups;
    if (this.activityFilter === 'sales') {
      return items.filter(g => g.category === 'sale');
    }
    if (this.activityFilter === 'purchases') {
      return items.filter(g => g.category === 'purchase');
    }
    return items;
  }

  get visibleActivityGroups(): RecentActivityGroup[] {
    const items = this.filteredActivityGroups;
    if (this.activityShowAll) return items;
    return items.slice(0, DashboardComponent.ACTIVITY_PREVIEW_LIMIT);
  }

  get hiddenActivityCount(): number {
    return Math.max(0, this.filteredActivityGroups.length - this.visibleActivityGroups.length);
  }

  private mapPartyBalances(
    rows: unknown
  ): Array<{ partyId: number; partyName: string; balance: number }> {
    if (!Array.isArray(rows)) return [];
    return rows
      .map(row => {
        const r = row as Record<string, unknown>;
        return {
          partyId: Number(r['partyId'] ?? r['PartyId'] ?? 0),
          partyName: String(r['partyName'] ?? r['PartyName'] ?? '').trim(),
          balance: Number(r['balance'] ?? r['Balance'] ?? 0)
        };
      })
      .filter(r => r.partyId > 0 && r.partyName);
  }

  private buildMetricZones(): void {
    if (!this.data) return;

    const d = this.data;

    this.glanceStats = [
      { label: this.dayMetricLabel('Purchases'), value: d.todayPurchase, tone: 'teal', icon: '↓', route: '/transactions/purchases' },
      ...(this.showEasyProfit
        ? [{ label: this.dayMetricLabel('Profit'), value: d.todayProfit, tone: 'emerald', icon: '↗', route: '/reports/profit' }]
        : []),
      { label: 'To collect', value: d.customerOutstanding, tone: 'amber', icon: '↙', route: '/transactions/customer-payments' },
      { label: 'To pay', value: d.supplierOutstanding, tone: 'rose', icon: '↗', route: '/transactions/supplier-payments' }
    ];
  }
}
