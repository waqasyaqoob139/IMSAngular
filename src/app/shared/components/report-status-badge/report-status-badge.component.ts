import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';

export type ReportStatusTone =
  | 'neutral'
  | 'success'
  | 'warning'
  | 'danger'
  | 'info'
  | 'muted';

@Component({
  selector: 'app-report-status-badge',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './report-status-badge.component.html',
  styleUrl: './report-status-badge.component.scss'
})
export class ReportStatusBadgeComponent {
  @Input() label = '';
  @Input() tone: ReportStatusTone | null = null;
  @Input() status: string | null = null;

  get displayLabel(): string {
    const fromLabel = this.label?.trim();
    if (fromLabel) return fromLabel;
    return this.resolveFromStatus().label;
  }

  get resolvedTone(): ReportStatusTone {
    if (this.tone) return this.tone;
    return this.resolveFromStatus().tone;
  }

  get visible(): boolean {
    return !!this.displayLabel;
  }

  private resolveFromStatus(): { label: string; tone: ReportStatusTone } {
    const raw = (this.status || '').trim();
    if (!raw) return { label: '', tone: 'neutral' };
    const key = raw.toLowerCase().replace(/[_-]+/g, ' ');

    if (key === 'paid' || key === 'completed' || key === 'active') {
      return { label: this.pretty(raw), tone: 'success' };
    }
    if (key === 'pending' || key === 'unpaid' || key === 'due') {
      return { label: this.pretty(raw), tone: 'warning' };
    }
    if (key === 'cancelled' || key === 'canceled' || key === 'void' || key === 'failed') {
      return { label: this.pretty(raw), tone: 'danger' };
    }
    if (key === 'refunded' || key === 'fully returned' || key === 'full') {
      return { label: key === 'full' ? 'Fully returned' : this.pretty(raw), tone: 'danger' };
    }
    if (key === 'partial' || key === 'partial return' || key === 'partially returned') {
      return { label: 'Partial return', tone: 'warning' };
    }
    if (key === 'out of stock' || key === 'out-of-stock') {
      return { label: 'Out of stock', tone: 'danger' };
    }
    if (key === 'low stock' || key === 'low') {
      return { label: 'Low stock', tone: 'warning' };
    }
    if (key === 'none' || key === 'ok' || key === 'in stock') {
      return { label: key === 'none' ? '' : this.pretty(raw), tone: 'success' };
    }
    return { label: this.pretty(raw), tone: 'info' };
  }

  private pretty(value: string): string {
    return value
      .replace(/[_-]+/g, ' ')
      .replace(/\b\w/g, c => c.toUpperCase());
  }
}
