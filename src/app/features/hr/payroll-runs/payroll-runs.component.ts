import { Component, OnInit } from '@angular/core';
import { FormBuilder, Validators } from '@angular/forms';
import { finalize } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { UiDialogService } from '../../../core/services/ui-dialog.service';
import { getApiErrorMessage, PaginatedList } from '../../../core/models/api.models';
import { blockSaveIfInvalid } from '../../../core/utils/form-validation';
import { ListPagination } from '../../../core/utils/list-pagination';
import { todayIsoDate } from '../../../core/utils/date-format';
import { flexibleTextContains } from '../../../core/utils/search-text';

interface PayrollRunListItem {
  payrollRunId: number;
  runNumber: string;
  periodStart: string;
  periodEnd: string;
  runDate: string;
  status: number;
  statusName: string;
  totalNet: number;
  employeeCount: number;
  paidCount: number;
  createdByUsername?: string | null;
}

interface PayrollLine {
  payrollRunLineId: number;
  employeeId: number;
  employeeCode: string;
  fullName: string;
  salaryTypeId: number;
  salaryTypeName: string;
  monthlySalary: number;
  dailyRate: number;
  daysWorked: number;
  grossAmount: number;
  deductionAmount: number;
  advanceRecovery: number;
  advanceOutstanding: number;
  netAmount: number;
  isPaid: boolean;
  remarks?: string;
}

interface PayrollDetail {
  payrollRunId: number;
  runNumber: string;
  periodStart: string;
  periodEnd: string;
  runDate: string;
  status: number;
  statusName: string;
  totalGross: number;
  totalDeductions: number;
  totalNet: number;
  remarks?: string;
  lines: PayrollLine[];
}

@Component({
  selector: 'app-payroll-runs',
  templateUrl: './payroll-runs.component.html',
  styleUrls: ['./payroll-runs.component.scss'],
  standalone: false
})
export class PayrollRunsComponent implements OnInit {
  runs: PayrollRunListItem[] = [];
  detail: PayrollDetail | null = null;
  loading = false;
  saving = false;
  payingLineId: number | null = null;
  payingAll = false;
  search = '';
  pagination = new ListPagination();
  lineSearch = '';
  paymentMethodId = 1;
  selectedIds = new Set<number>();
  message = '';
  errorMessage = '';
  showCreate = false;
  partialMonth = false;
  viewId: number | null = null;
  headerForm;

  constructor(
    private api: ApiService,
    private fb: FormBuilder,
    private dialogs: UiDialogService
  ) {
    const month = this.currentMonth();
    this.headerForm = this.fb.group({
      month: [month, Validators.required],
      payThrough: [this.defaultPayThrough(month), Validators.required],
      remarks: ['']
    });
  }

  ngOnInit(): void {
    this.load();
  }

  get isDraft(): boolean {
    return this.detail?.status === 1;
  }

  canEditLine(line: PayrollLine): boolean {
    return !line.isPaid;
  }

  get hasEditableLines(): boolean {
    return (this.detail?.lines.some(l => !l.isPaid) ?? false);
  }

  get unpaidCount(): number {
    return this.detail?.lines.filter(l => !l.isPaid && (l.netAmount > 0 || l.advanceRecovery > 0)).length ?? 0;
  }

  get paidLinesCount(): number {
    return this.detail?.lines.filter(l => l.isPaid).length ?? 0;
  }

  get totalAdvance(): number {
    return this.detail?.lines.reduce((s, l) => s + Number(l.advanceRecovery || 0), 0) ?? 0;
  }

  get periodDayCount(): number {
    if (!this.detail) return 0;
    return this.inclusiveDays(this.detail.periodStart, this.detail.periodEnd);
  }

  get filteredLines(): PayrollLine[] {
    if (!this.detail) return [];
    const q = this.lineSearch.trim().toLowerCase();
    if (!q) return this.detail.lines;
    return this.detail.lines.filter(
      l => flexibleTextContains(l.fullName, q) || flexibleTextContains(l.employeeCode, q)
    );
  }

  get unpaidTotal(): number {
    return this.detail?.lines.filter(l => !l.isPaid && l.netAmount > 0).reduce((s, l) => s + l.netAmount, 0) ?? 0;
  }

  get paidProgress(): number {
    if (!this.detail || this.detail.lines.length === 0) return 0;
    return Math.round((this.detail.lines.filter(l => l.isPaid).length / this.detail.lines.length) * 100);
  }

  get createPeriodPreview(): string {
    const month = this.headerForm.get('month')?.value ?? this.currentMonth();
    const [year, monthNumber] = month.split('-').map(Number);
    const title = new Date(year, monthNumber - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    if (!this.partialMonth) return title;
    const end = this.headerForm.get('payThrough')?.value ?? this.defaultPayThrough(month);
    return `${title}, up to ${this.periodLabel(`${month}-01`, end)}`;
  }

  get payableLines(): PayrollLine[] {
    return this.detail?.lines.filter(l => !l.isPaid && (l.netAmount > 0 || l.advanceRecovery > 0)) ?? [];
  }

  get selectedPayable(): PayrollLine[] {
    return this.payableLines.filter(l => this.selectedIds.has(l.payrollRunLineId));
  }

  get selectedTotal(): number {
    return this.selectedPayable.reduce((s, l) => s + Number(l.netAmount || 0), 0);
  }

  get visiblePayable(): PayrollLine[] {
    return this.filteredLines.filter(l => !l.isPaid && (l.netAmount > 0 || l.advanceRecovery > 0));
  }

  get allPayableSelected(): boolean {
    return this.visiblePayable.length > 0 && this.visiblePayable.every(l => this.selectedIds.has(l.payrollRunLineId));
  }

  isChecked(line: PayrollLine): boolean {
    return this.selectedIds.has(line.payrollRunLineId);
  }

  toggleLine(line: PayrollLine, checked: boolean): void {
    if (line.isPaid) return;
    if (checked) this.selectedIds.add(line.payrollRunLineId);
    else this.selectedIds.delete(line.payrollRunLineId);
  }

  toggleAllPayable(checked: boolean): void {
    for (const line of this.visiblePayable) {
      if (checked) this.selectedIds.add(line.payrollRunLineId);
      else this.selectedIds.delete(line.payrollRunLineId);
    }
  }

  get hasDailyStaff(): boolean {
    return this.detail?.lines.some(l => l.salaryTypeId === 2) ?? false;
  }

  displayDays(line: PayrollLine): number {
    const stored = Number(line.daysWorked || 0);
    if (stored > 0) return stored;
    return this.periodDayCount;
  }

  get monthRun(): PayrollRunListItem | undefined {
    const month = this.headerForm.get('month')?.value ?? this.currentMonth();
    return this.runs.find(run => String(run.periodStart).startsWith(month));
  }

  monthName(start: string, end: string): string {
    const s = new Date(start);
    const e = new Date(end);
    const title = s.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    const lastDay = new Date(s.getFullYear(), s.getMonth() + 1, 0).getDate();
    if (s.getDate() === 1 && e.getDate() === lastDay && s.getMonth() === e.getMonth() && s.getFullYear() === e.getFullYear()) {
      return title;
    }
    return this.periodLabel(start, end);
  }

  createOrOpen(): void {
    const existing = this.monthRun;
    if (existing && !this.partialMonth) {
      this.openDetail(existing.payrollRunId);
      return;
    }
    this.createRun();
  }

  friendlyStatus(status: number): string {
    if (status === 1) return 'Check amounts';
    if (status === 3) return 'Paid';
    return 'Ready to pay';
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
      .get<PaginatedList<PayrollRunListItem>>('/payrollruns', this.pagination.queryParams({ search: this.search }))
      .pipe(finalize(() => (this.loading = false)))
      .subscribe({
        next: res => {
          this.runs = res.data?.items ?? [];
          this.pagination.applyResponse(res.data);
        },
        error: () => (this.errorMessage = 'Cannot load payroll runs.')
      });
  }

  openCreate(): void {
    this.showCreate = true;
    this.viewId = null;
    this.detail = null;
    this.message = '';
    const month = this.currentMonth();
    this.headerForm.reset({
      month,
      payThrough: this.defaultPayThrough(month),
      remarks: ''
    });
  }

  onCreateMonthChange(): void {
    const month = this.headerForm.get('month')?.value ?? this.currentMonth();
    this.headerForm.patchValue({ payThrough: this.defaultPayThrough(month) });
  }

  cancelCreate(): void {
    this.showCreate = false;
  }

  createRun(): void {
    if (this.saving) return;
    const invalidMessage = blockSaveIfInvalid(this.headerForm);
    if (invalidMessage) {
      this.errorMessage = invalidMessage;
      return;
    }

    const v = this.headerForm.getRawValue();
    const month = v.month ?? this.currentMonth();
    const periodStart = `${month}-01`;
    const periodEnd = this.partialMonth
      ? (v.payThrough ?? this.defaultPayThrough(month))
      : this.defaultPayThrough(month);

    if (periodEnd < periodStart) {
      this.errorMessage = 'Pick a date inside that month.';
      return;
    }

    this.saving = true;
    this.errorMessage = '';
    this.api
      .post<number>('/payrollruns', {
        periodStart,
        periodEnd,
        runDate: todayIsoDate(),
        remarks: v.remarks || null
      })
      .pipe(finalize(() => (this.saving = false)))
      .subscribe({
        next: res => {
          this.showCreate = false;
          this.message = 'Salary list is ready.';
          this.openDetail(Number(res.data));
          this.load();
        },
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Could not create payroll run.'))
      });
  }

  openDetail(id: number): void {
    this.viewId = id;
    this.showCreate = false;
    this.lineSearch = '';
    this.selectedIds = new Set<number>();
    this.loading = true;
    this.errorMessage = '';
    this.api
      .get<PayrollDetail>(`/payrollruns/${id}`)
      .pipe(finalize(() => (this.loading = false)))
      .subscribe({
        next: res => {
          this.detail = res.data ?? null;
          this.fillMissingDays();
        },
        error: () => (this.errorMessage = 'Failed to load payroll run.')
      });
  }

  private fillMissingDays(): void {
    if (!this.detail) return;
    const days = this.periodDayCount;
    for (const line of this.detail.lines) {
      if (!line.isPaid && Number(line.daysWorked || 0) <= 0) {
        line.daysWorked = days;
        if (line.salaryTypeId === 2) {
          line.grossAmount = Math.round(line.dailyRate * days * 100) / 100;
          this.recalcLine(line);
        }
      }
    }
  }

  closeDetail(): void {
    this.viewId = null;
    this.detail = null;
    this.load();
  }

  onDaysChange(line: PayrollLine): void {
    if (!this.canEditLine(line) || line.salaryTypeId !== 2 || !this.detail) return;
    line.grossAmount = Math.round(line.dailyRate * Number(line.daysWorked || 0) * 100) / 100;
    this.recalcLine(line);
  }

  onDeductionChange(line: PayrollLine): void {
    if (!this.canEditLine(line)) return;
    this.recalcLine(line);
  }

  onAdvanceChange(line: PayrollLine): void {
    if (!this.canEditLine(line)) return;
    this.recalcLine(line);
  }

  private recalculateAllLines(): void {
    if (!this.detail) return;

    const daysInPeriod = this.inclusiveDays(this.detail.periodStart, this.detail.periodEnd);
    const daysInMonth = this.daysInMonth(this.detail.periodStart);

    for (const line of this.detail.lines) {
      if (line.salaryTypeId === 2) {
        line.daysWorked = daysInPeriod;
        line.grossAmount = Math.round(line.dailyRate * daysInPeriod * 100) / 100;
      } else {
        line.grossAmount = Math.round((line.monthlySalary * daysInPeriod * 100) / daysInMonth) / 100;
      }
      this.recalcLine(line);
    }
  }

  private recalcLine(line: PayrollLine): void {
    const gross = Number(line.grossAmount || 0);
    const deduction = Math.min(Math.max(0, Number(line.deductionAmount || 0)), gross);
    const room = Math.max(0, gross - deduction);
    const advanceCap = Math.min(room, Math.max(0, Number(line.advanceOutstanding || 0)));
    line.deductionAmount = deduction;
    line.advanceRecovery = Math.min(Math.max(0, Number(line.advanceRecovery || 0)), advanceCap);
    line.netAmount = Math.round((gross - line.deductionAmount - line.advanceRecovery) * 100) / 100;

    if (this.detail) {
      this.detail.totalGross = this.detail.lines.reduce((s, l) => s + l.grossAmount, 0);
      this.detail.totalDeductions = this.detail.lines.reduce((s, l) => s + l.deductionAmount, 0);
      this.detail.totalNet = this.detail.lines.reduce((s, l) => s + l.netAmount, 0);
    }
  }

  private buildLinePayload() {
    return (this.detail?.lines ?? []).map(l => ({
      employeeId: l.employeeId,
      daysWorked: Number(l.daysWorked || 0),
      deductionAmount: Number(l.deductionAmount || 0),
      advanceRecovery: Number(l.advanceRecovery || 0),
      remarks: l.remarks || null
    }));
  }

  private savePayload() {
    return {
      periodStart: this.detail!.periodStart,
      periodEnd: this.detail!.periodEnd,
      runDate: this.detail!.runDate,
      remarks: this.detail!.remarks || null,
      lines: this.buildLinePayload()
    };
  }

  async paySelected(): Promise<void> {
    if (!this.detail || this.payingAll || this.saving || this.selectedPayable.length === 0) return;
    const from = this.paymentMethodId === 1 ? 'cash' : 'bank';
    if (!(await this.dialogs.confirm(
      `Pay ${this.selectedPayable.length} selected employee(s) from ${from}? Total cash/bank: ${this.selectedTotal.toLocaleString()}.`,
      { title: 'Pay selected', severity: 'warning', confirmLabel: 'Pay' }
    ))) return;

    const lineIds = this.selectedPayable.map(l => l.payrollRunLineId);
    const wasDraft = this.isDraft;
    this.payingAll = true;
    this.errorMessage = '';

    const disburse = () => {
      this.api
        .post<{ paidCount: number; totalAmount: number }>(`/payrollruns/${this.detail!.payrollRunId}/disburse-selected`, {
          lineIds,
          paymentDate: todayIsoDate(),
          paymentMethodId: this.paymentMethodId,
          remarks: `Salary ${this.detail!.runNumber}`
        })
        .pipe(finalize(() => (this.payingAll = false)))
        .subscribe({
          next: () => {
            this.message = 'Selected salaries paid.';
            this.openDetail(this.detail!.payrollRunId);
            this.load();
          },
          error: err => (this.errorMessage = getApiErrorMessage(err, 'Could not pay the selected salaries.'))
        });
    };

    this.api.put<number>(`/payrollruns/${this.detail.payrollRunId}`, this.savePayload()).subscribe({
      next: () => {
        if (!wasDraft) {
          disburse();
          return;
        }
        this.api
          .post<number>(`/payrollruns/${this.detail!.payrollRunId}/finalize`, {
            periodEnd: this.detail!.periodEnd,
            lines: this.buildLinePayload()
          })
          .subscribe({
            next: () => disburse(),
            error: err => {
              this.payingAll = false;
              this.errorMessage = getApiErrorMessage(err, 'Could not prepare salaries for payment.');
            }
          });
      },
      error: err => {
        this.payingAll = false;
        this.errorMessage = getApiErrorMessage(err, 'Could not save the salaries.');
      }
    });
  }

  async undoPayment(line: PayrollLine): Promise<void> {
    if (!this.detail || !line.isPaid || this.payingAll) return;
    if (!(await this.dialogs.confirm(
      `Undo payment for ${line.fullName}? Money goes back, and you can change the amounts then pay again.`,
      { title: 'Undo payment', severity: 'danger', confirmLabel: 'Undo' }
    ))) return;

    this.payingAll = true;
    this.errorMessage = '';
    this.api
      .post<unknown>(`/payrollruns/lines/${line.payrollRunLineId}/rollback`, {})
      .pipe(finalize(() => (this.payingAll = false)))
      .subscribe({
        next: () => {
          this.message = `Undone for ${line.fullName}. Change the amounts if needed, then pay again.`;
          this.openDetail(this.detail!.payrollRunId);
          this.load();
        },
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Could not undo this payment.'))
      });
  }

  async undoAllPayments(): Promise<void> {
    if (!this.detail || this.payingAll || this.paidLinesCount === 0) return;
    if (!(await this.dialogs.confirm(
      `Undo all ${this.paidLinesCount} paid salary(ies) for this month? Money goes back for everyone, and you can pay again.`,
      { title: 'Undo all payments', severity: 'danger', confirmLabel: 'Undo all' }
    ))) return;

    this.payingAll = true;
    this.errorMessage = '';
    this.api
      .post<{ count?: number }>(`/payrollruns/${this.detail.payrollRunId}/rollback-all`, {})
      .pipe(finalize(() => (this.payingAll = false)))
      .subscribe({
        next: () => {
          this.message = 'All salary payments for this month were undone. You can change amounts and pay again.';
          this.openDetail(this.detail!.payrollRunId);
          this.load();
        },
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Could not undo the payroll.'))
      });
  }

  async payEveryone(): Promise<void> {
    if (!this.detail || this.payingAll || this.saving || this.unpaidCount === 0) return;
    const cashLabel = this.paymentMethodId === 1 ? 'cash' : 'bank';
    if (!(await this.dialogs.confirm(
      `Pay ${this.unpaidCount} people from ${cashLabel}? Advance already given is cut off. Hand over ${this.unpaidTotal.toLocaleString()}.`,
      { title: 'Pay salaries', severity: 'warning', confirmLabel: 'Pay everyone' }
    ))) return;

    this.payingAll = true;
    this.errorMessage = '';
    const finish = () => {
      this.api
        .post<{ paidCount: number; totalAmount: number }>(`/payrollruns/${this.detail!.payrollRunId}/disburse-all`, {
          paymentDate: todayIsoDate(),
          paymentMethodId: this.paymentMethodId,
          remarks: `Salary ${this.detail!.runNumber}`
        })
        .pipe(finalize(() => (this.payingAll = false)))
        .subscribe({
          next: () => {
            this.message = 'Salaries paid.';
            this.openDetail(this.detail!.payrollRunId);
            this.load();
          },
          error: err => (this.errorMessage = getApiErrorMessage(err, 'Could not pay salaries.'))
        });
    };

    if (!this.isDraft) {
      finish();
      return;
    }

    this.api
      .put<number>(`/payrollruns/${this.detail.payrollRunId}`, {
        periodStart: this.detail.periodStart,
        periodEnd: this.detail.periodEnd,
        runDate: this.detail.runDate,
        remarks: this.detail.remarks || null,
        lines: this.buildLinePayload()
      })
      .subscribe({
        next: () => {
          this.api
            .post<number>(`/payrollruns/${this.detail!.payrollRunId}/finalize`, {
              periodEnd: this.detail!.periodEnd,
              lines: this.buildLinePayload()
            })
            .subscribe({
              next: () => finish(),
              error: err => {
                this.payingAll = false;
                this.errorMessage = getApiErrorMessage(err, 'Could not lock the salaries.');
              }
            });
        },
        error: err => {
          this.payingAll = false;
          this.errorMessage = getApiErrorMessage(err, 'Could not save the salaries.');
        }
      });
  }

  async finalizeRun(): Promise<void> {
    if (!this.detail || this.saving) return;
    if (!(await this.dialogs.confirm('Finalize this payroll? Deductions and amounts will be locked.', {
      title: 'Finalize Payroll',
      severity: 'warning',
      confirmLabel: 'Finalize'
    }))) return;

    this.saving = true;
    this.errorMessage = '';
    this.api
      .post<number>(`/payrollruns/${this.detail.payrollRunId}/finalize`, {
        periodEnd: this.detail.periodEnd,
        lines: this.buildLinePayload()
      })
      .pipe(finalize(() => (this.saving = false)))
      .subscribe({
        next: () => {
          this.message = 'Payroll finalized.';
          this.openDetail(this.detail!.payrollRunId);
          this.load();
        },
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Finalize failed.'))
      });
  }

  payLine(line: PayrollLine): void {
    if (!this.detail || line.isPaid || this.payingLineId) return;

    const send = () => {
      this.payingLineId = line.payrollRunLineId;
      this.errorMessage = '';
      this.api
        .post<number>(`/payrollruns/lines/${line.payrollRunLineId}/disburse`, {
          paymentDate: todayIsoDate(),
          paymentMethodId: this.paymentMethodId,
          remarks: `Salary ${this.detail!.runNumber}`
        })
        .pipe(finalize(() => (this.payingLineId = null)))
        .subscribe({
          next: () => {
            this.message = `Paid ${line.fullName}.`;
            this.openDetail(this.detail!.payrollRunId);
            this.load();
          },
          error: err => (this.errorMessage = getApiErrorMessage(err, 'Could not pay this person.'))
        });
    };

    if (!this.isDraft) {
      send();
      return;
    }

    this.api
      .put<number>(`/payrollruns/${this.detail.payrollRunId}`, {
        periodStart: this.detail.periodStart,
        periodEnd: this.detail.periodEnd,
        runDate: this.detail.runDate,
        remarks: this.detail.remarks || null,
        lines: this.buildLinePayload()
      })
      .subscribe({
        next: () => {
          this.api
            .post<number>(`/payrollruns/${this.detail!.payrollRunId}/finalize`, {
              periodEnd: this.detail!.periodEnd,
              lines: this.buildLinePayload()
            })
            .subscribe({
              next: () => send(),
              error: err => (this.errorMessage = getApiErrorMessage(err, 'Could not lock the salaries.'))
            });
        },
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Could not save the salaries.'))
      });
  }

  async payAll(): Promise<void> {
    if (!this.detail || this.payingAll || this.unpaidCount === 0) return;
    if (!(await this.dialogs.confirm(`Pay all ${this.unpaidCount} unpaid employee(s)?`, {
      title: 'Pay All',
      severity: 'warning',
      confirmLabel: 'Pay All'
    }))) return;

    this.payingAll = true;
    this.errorMessage = '';
    this.api
      .post<{ paidCount: number; totalAmount: number }>(`/payrollruns/${this.detail.payrollRunId}/disburse-all`, {
        paymentDate: todayIsoDate(),
        paymentMethodId: this.paymentMethodId,
        remarks: `Payroll ${this.detail.runNumber}`
      })
      .pipe(finalize(() => (this.payingAll = false)))
      .subscribe({
        next: res => {
          this.message = `Paid ${res.data?.paidCount ?? this.unpaidCount} employee(s).`;
          this.openDetail(this.detail!.payrollRunId);
          this.load();
        },
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Pay all failed.'))
      });
  }

  async removeRun(item: PayrollRunListItem): Promise<void> {
    if (!(await this.dialogs.confirm(`Delete payroll ${item.runNumber}?`, {
      title: 'Delete Payroll',
      severity: 'danger',
      confirmLabel: 'Delete'
    }))) return;
    this.loading = true;
    this.api
      .delete(`/payrollruns/${item.payrollRunId}`)
      .pipe(finalize(() => (this.loading = false)))
      .subscribe({
        next: () => {
          this.message = 'Payroll deleted.';
          this.load();
        },
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Delete failed.'))
      });
  }

  periodLabel(start: string, end: string): string {
    const s = new Date(start);
    const e = new Date(end);
    const opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' };
    const year = e.getFullYear();
    return `${s.toLocaleDateString(undefined, opts)} – ${e.toLocaleDateString(undefined, opts)} ${year}`;
  }

  statusClass(status: number): string {
    if (status === 1) return 'hr-status--draft';
    if (status === 3) return 'hr-status--paid';
    return 'hr-status--finalized';
  }

  private currentMonth(): string {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }

  private defaultPayThrough(monthValue: string): string {
    const [year, month] = monthValue.split('-').map(Number);
    const lastDay = new Date(year, month, 0).getDate();
    return `${monthValue}-${String(lastDay).padStart(2, '0')}`;
  }

  private inclusiveDays(start: string, end: string): number {
    const s = new Date(start);
    const e = new Date(end);
    return Math.max(1, Math.floor((e.getTime() - s.getTime()) / 86400000) + 1);
  }

  private daysInMonth(periodStart: string): number {
    const d = new Date(periodStart);
    return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  }
}
