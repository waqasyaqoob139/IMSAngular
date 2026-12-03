import { Component, OnInit } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { FormBuilder, Validators } from '@angular/forms';
import { finalize } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { UiDialogService } from '../../../core/services/ui-dialog.service';
import { getApiErrorMessage, PaginatedList } from '../../../core/models/api.models';
import { SearchableSelectOption } from '../../../shared/components/searchable-select/searchable-select.models';
import { blockSaveIfInvalid } from '../../../core/utils/form-validation';
import { ListPagination } from '../../../core/utils/list-pagination';
import { todayIsoDate } from '../../../core/utils/date-format';

interface SalaryPaymentItem {
  salaryPaymentId: number;
  paymentNumber: string;
  paymentDate: string;
  employeeName: string;
  employeeCode: string;
  paymentKind: number;
  paymentKindName: string;
  amount: number;
  recoveredAmount: number;
  outstandingAmount: number;
  paymentMethodName: string;
  remarks?: string;
  createdByUsername?: string | null;
  canChange: boolean;
}

interface SalaryPaymentDetail {
  salaryPaymentId: number;
  paymentDate: string;
  employeeId: number;
  amount: number;
  paymentMethodId: number;
  remarks?: string;
}

interface EmployeeOption {
  employeeId: number;
  fullName: string;
  employeeCode: string;
  outstandingAdvance: number;
}

@Component({
  selector: 'app-salary-payments',
  templateUrl: './salary-payments.component.html',
  standalone: false
})
export class SalaryPaymentsComponent implements OnInit {
  items: SalaryPaymentItem[] = [];
  employees: EmployeeOption[] = [];
  loading = false;
  saving = false;
  editingId: number | null = null;
  search = '';
  private pendingEmployeeId: number | null = null;
  pagination = new ListPagination();
  message = '';
  errorMessage = '';
  form;

  readonly paymentMethodOptions: SearchableSelectOption[] = [
    { value: 1, label: 'Cash' },
    { value: 3, label: 'Bank' }
  ];

  get employeeSelectOptions(): SearchableSelectOption[] {
    return this.employees.map(e => ({ value: e.employeeId, label: e.fullName }));
  }

  constructor(
    private api: ApiService,
    private fb: FormBuilder,
    private route: ActivatedRoute,
    private dialogs: UiDialogService
  ) {
    this.form = this.fb.group({
      paymentKind: [2, Validators.required],
      employeeId: [null as number | null, Validators.required],
      paymentDate: [todayIsoDate(), Validators.required],
      amount: [0, [Validators.required, Validators.min(0.01)]],
      paymentMethodId: [1, Validators.required],
      remarks: ['']
    });
  }

  ngOnInit(): void {
    const id = Number(this.route.snapshot.queryParamMap.get('employeeId'));
    this.pendingEmployeeId = id > 0 ? id : null;
    this.loadEmployees();
    this.load();
  }

  loadEmployees(): void {
    this.api.get<PaginatedList<EmployeeOption>>('/employees', {
      activeOnly: true,
      pageSize: ListPagination.masterLookupPageSize
    }).subscribe({
      next: res => {
        this.employees = (res.data?.items ?? []).map(e => ({
          employeeId: e.employeeId,
          fullName: (e as { fullName: string }).fullName,
          employeeCode: (e as { employeeCode: string }).employeeCode,
          outstandingAdvance: Number((e as { outstandingAdvance?: number }).outstandingAdvance ?? 0)
        }));
        if (this.pendingEmployeeId) {
          const employeeId = this.pendingEmployeeId;
          this.pendingEmployeeId = null;
          this.form.patchValue({ employeeId, paymentKind: 2, paymentDate: todayIsoDate() });
        }
      }
    });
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
      .get<PaginatedList<SalaryPaymentItem>>('/salarypayments', this.pagination.queryParams({ search: this.search }))
      .pipe(finalize(() => (this.loading = false)))
      .subscribe({
        next: res => {
          this.items = res.data?.items ?? [];
          this.pagination.applyResponse(res.data);
        },
        error: () => (this.errorMessage = 'Could not load advances.')
      });
  }

  clearForm(): void {
    this.editingId = null;
    this.form.reset({
      paymentKind: 2,
      employeeId: null,
      paymentDate: todayIsoDate(),
      amount: null,
      paymentMethodId: 1,
      remarks: ''
    });
    this.errorMessage = '';
  }

  edit(item: SalaryPaymentItem): void {
    if (!item.canChange) {
      this.errorMessage = 'This advance was already cut from salary. Undo that salary payment first if you need to change it.';
      return;
    }
    this.errorMessage = '';
    this.api.get<SalaryPaymentDetail>(`/salarypayments/${item.salaryPaymentId}`).subscribe({
      next: res => {
        const detail = res.data;
        if (!detail) return;
        this.editingId = detail.salaryPaymentId;
        this.form.patchValue({
          paymentKind: 2,
          employeeId: detail.employeeId,
          paymentDate: String(detail.paymentDate).slice(0, 10),
          amount: detail.amount,
          paymentMethodId: detail.paymentMethodId,
          remarks: detail.remarks || ''
        });
      },
      error: () => (this.errorMessage = 'Could not open this advance.')
    });
  }

  async remove(item: SalaryPaymentItem): Promise<void> {
    if (!item.canChange) {
      this.errorMessage = 'This advance was already cut from salary. Undo that salary payment first if you need to delete it.';
      return;
    }
    if (!(await this.dialogs.confirm(`Delete the advance for ${item.employeeName}?`, {
      title: 'Delete advance',
      severity: 'danger',
      confirmLabel: 'Delete'
    }))) return;

    this.loading = true;
    this.api
      .delete(`/salarypayments/${item.salaryPaymentId}`)
      .pipe(finalize(() => (this.loading = false)))
      .subscribe({
        next: () => {
          if (this.editingId === item.salaryPaymentId) this.clearForm();
          this.message = 'Advance deleted.';
          this.load();
          this.loadEmployees();
        },
        error: err => (this.errorMessage = getApiErrorMessage(err, 'Could not delete this advance.'))
      });
  }

  save(): void {
    if (this.saving) return;
    const invalidMessage = blockSaveIfInvalid(this.form);
    if (invalidMessage) {
      this.errorMessage = invalidMessage;
      return;
    }

    const v = this.form.getRawValue();
    const body = {
      employeeId: Number(v.employeeId),
      paymentDate: v.paymentDate,
      amount: Number(v.amount),
      paymentMethodId: Number(v.paymentMethodId),
      paymentKind: 2,
      remarks: v.remarks || null
    };
    this.saving = true;
    this.errorMessage = '';
    const request = this.editingId
      ? this.api.put<number>(`/salarypayments/${this.editingId}`, body)
      : this.api.post<number>('/salarypayments', body);

    request.pipe(finalize(() => (this.saving = false))).subscribe({
      next: () => {
        this.message = this.editingId ? 'Advance updated.' : 'Advance saved.';
        this.clearForm();
        this.load();
        this.loadEmployees();
      },
      error: err => (this.errorMessage = getApiErrorMessage(err, 'Could not save the advance.'))
    });
  }
}
