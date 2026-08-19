import { Component, EventEmitter, Input, Output } from '@angular/core';

export interface TxnDaySummaryStat {
  label: string;
  value: number;
  tone?: 'default' | 'danger' | 'success' | 'profit';
  masked?: boolean;
  integer?: boolean;
}

@Component({
  selector: 'app-txn-day-summary',
  templateUrl: './txn-day-summary.component.html',
  standalone: false
})
export class TxnDaySummaryComponent {
  @Input() open = false;
  @Input() title = 'Day summary';
  @Input() loading = false;
  @Input() errorMessage = '';
  @Input() stats: TxnDaySummaryStat[] = [];

  @Output() closed = new EventEmitter<void>();

  onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' || event.key === 'F9') {
      event.preventDefault();
      event.stopPropagation();
      this.closed.emit();
    }
  }
}
