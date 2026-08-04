import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';

@Component({
  selector: 'app-report-filters',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './report-filters.component.html',
  styleUrl: './report-filters.component.scss'
})
export class ReportFiltersComponent {
  @Input() title = 'Filters';
}
