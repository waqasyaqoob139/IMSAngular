import { Component, OnInit, inject } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { AuthService } from '../../../core/services/auth.service';
import { ClientProfileService } from '../../../core/services/client-profile.service';
import { PERMISSIONS } from '../../../core/models/permissions';

type SummaryRoute = 'sales' | 'purchases' | 'stock' | 'profit' | 'expenses';

@Component({
  selector: 'app-reports-catalog',
  templateUrl: './reports-catalog.component.html',
  styleUrl: './reports-catalog.component.scss',
  standalone: false
})
export class ReportsCatalogComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);
  private readonly clientProfile = inject(ClientProfileService);
  readonly p = PERMISSIONS;

  ngOnInit(): void {
    this.resolveLegacyTabParams();
  }

  private resolveLegacyTabParams(): void {
    const tab = this.route.snapshot.queryParams['tab'];
    if (!tab || typeof tab !== 'string') return;

    const allowed: SummaryRoute[] = ['sales', 'purchases', 'stock', 'profit', 'expenses'];
    if (!allowed.includes(tab as SummaryRoute)) return;

    // Legacy /reports?tab=... -> /reports/<tab>
    const { tab: _tab, ...rest } = this.route.snapshot.queryParams;
    void this.router.navigate([`/reports/${tab}`], { queryParams: rest });
  }

  get canSummary(): boolean {
    return this.auth.canReportsPage(this.p.reportsSummary);
  }

  get canLedgers(): boolean {
    return this.auth.canReportsPage(this.p.reportsLedgers);
  }

  get canCashBank(): boolean {
    return this.auth.canReportsPage(this.p.reportsCashBank);
  }

  isEnabled(reportId: string): boolean {
    return this.clientProfile.isReportEnabled(reportId);
  }
}

