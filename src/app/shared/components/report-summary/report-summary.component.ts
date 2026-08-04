import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';

export type ReportSummaryTone = 'default' | 'primary' | 'success' | 'danger' | 'muted' | 'warning';

export interface ReportSummaryCard {
  label: string;
  value: string | number;
  tone?: ReportSummaryTone;
  hint?: string;
  emphasize?: boolean;
}

@Component({
  selector: 'app-report-summary',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './report-summary.component.html',
  styleUrl: './report-summary.component.scss'
})
export class ReportSummaryComponent {
  @Input() cards: ReportSummaryCard[] = [];
  @Input() title = 'Summary';
}
