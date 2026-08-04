import { CommonModule } from '@angular/common';
import { Component, Input, OnChanges, SimpleChanges, inject } from '@angular/core';
import { AuthService } from '../../../core/services/auth.service';
import { CompanyBrandingService } from '../../../core/services/company-branding.service';
import { ApiService } from '../../../core/services/api.service';
import { AppDatePipe } from '../../pipes/app-date.pipe';

@Component({
  selector: 'app-report-header',
  standalone: true,
  imports: [CommonModule, AppDatePipe],
  templateUrl: './report-header.component.html',
  styleUrl: './report-header.component.scss'
})
export class ReportHeaderComponent implements OnChanges {
  @Input() title = '';
  @Input() filters: string[] = [];
  @Input() totalRecords: number | null = null;
  /** Override generated-at; defaults to now when title/filters change. */
  @Input() generatedAt: Date | string | null = null;
  @Input() logoUrl: string | null = null;

  private readonly auth = inject(AuthService);
  private readonly branding = inject(CompanyBrandingService);
  private readonly api = inject(ApiService);

  private resolvedGeneratedAt = new Date();
  private resolvedLogoUrl: string | null = null;
  private logoLoaded = false;

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['generatedAt'] && this.generatedAt) {
      this.resolvedGeneratedAt = new Date(this.generatedAt);
    } else if (changes['title'] || changes['filters'] || changes['totalRecords']) {
      this.resolvedGeneratedAt = new Date();
    }
    if (!this.logoLoaded) {
      this.logoLoaded = true;
      this.branding.load();
      this.loadLogo();
    }
  }

  get companyName(): string {
    return this.branding.displayName();
  }

  get companyInitials(): string {
    return this.branding.initials();
  }

  get generatedBy(): string {
    return this.auth.currentUser()?.fullName?.trim() || '—';
  }

  get displayGeneratedAt(): Date {
    return this.generatedAt ? new Date(this.generatedAt) : this.resolvedGeneratedAt;
  }

  get displayLogoUrl(): string | null {
    return this.logoUrl || this.resolvedLogoUrl;
  }

  private loadLogo(): void {
    this.api.get<{ logoUrl?: string }>('/settings/company').subscribe({
      next: res => {
        const url = res.data?.logoUrl?.trim();
        this.resolvedLogoUrl = url || null;
      },
      error: () => {
        this.resolvedLogoUrl = null;
      }
    });
  }
}
