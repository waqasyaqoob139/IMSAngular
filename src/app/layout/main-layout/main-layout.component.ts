import { ChangeDetectorRef, Component, HostListener, OnDestroy, OnInit } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { filter, Subscription } from 'rxjs';
import { AuthService } from '../../core/services/auth.service';
import { CompanyBrandingService } from '../../core/services/company-branding.service';
import { ClientProfileService } from '../../core/services/client-profile.service';
import { TxnHoldService } from '../../core/services/txn-hold.service';
import { PdfDocumentService } from '../../core/services/pdf-document.service';
import { MidnightBackupPromptService } from '../../core/services/midnight-backup-prompt.service';
import { shouldBlockPageShortcut } from '../../core/utils/txn-keyboard';
import { todayIsoDate } from '../../core/utils/date-format';
import { PERMISSIONS } from '../../core/models/permissions';

@Component({
  selector: 'app-main-layout',
  templateUrl: './main-layout.component.html',
  styleUrl: './main-layout.component.scss',
  standalone: false
})
export class MainLayoutComponent implements OnInit, OnDestroy {
  /** After clicking a menu link, keep hover menus closed until the pointer leaves the nav. */
  navMenusLocked = false;
  mobileMenuOpen = false;
  mobileOpenSection: string | null = null;
  clockDate = '';
  clockTime = '';
  clockIso = '';
  private draftsSub?: Subscription;
  private routerSub?: Subscription;
  private clockTimer?: ReturnType<typeof setInterval>;

  constructor(
    private auth: AuthService,
    private router: Router,
    private txnHold: TxnHoldService,
    private pdfDocument: PdfDocumentService,
    private cdr: ChangeDetectorRef,
    readonly branding: CompanyBrandingService,
    private clientProfile: ClientProfileService,
    private midnightBackup: MidnightBackupPromptService
  ) {}

  ngOnInit(): void {
    this.tickClock();
    this.clockTimer = setInterval(() => this.tickClock(), 1000);
    this.branding.load();
    this.clientProfile.load();
    this.midnightBackup.start();
    setTimeout(() => this.pdfDocument.prefetchPdfLibs(), 8000);
    this.draftsSub = this.txnHold.draftsChanged$.subscribe(() => this.cdr.markForCheck());
    this.routerSub = this.router.events
      .pipe(filter(event => event instanceof NavigationEnd))
      .subscribe(() => this.closeMobileMenu());
  }

  ngOnDestroy(): void {
    if (this.clockTimer) clearInterval(this.clockTimer);
    this.midnightBackup.stop();
    this.draftsSub?.unsubscribe();
    this.routerSub?.unsubscribe();
    document.body.classList.remove('ims-mobile-menu-open');
  }

  onNavMenuClick(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    if (!target?.closest('a.dropdown-item, a.nav-link')) return;
    this.closeMobileMenu();
    this.navMenusLocked = true;
    // Also close any Bootstrap "show" state from click-toggles.
    document.querySelectorAll('.app-nav-menu .dropdown-menu.show').forEach(el => {
      el.classList.remove('show');
    });
    document.querySelectorAll('.app-nav-menu .dropdown-toggle.show').forEach(el => {
      el.classList.remove('show');
      el.setAttribute('aria-expanded', 'false');
    });
  }

  toggleMobileMenu(event?: Event): void {
    event?.preventDefault();
    event?.stopPropagation();
    this.mobileMenuOpen = !this.mobileMenuOpen;
    if (!this.mobileMenuOpen) this.mobileOpenSection = null;
    document.body.classList.toggle('ims-mobile-menu-open', this.mobileMenuOpen);
  }

  closeMobileMenu(): void {
    this.mobileMenuOpen = false;
    this.mobileOpenSection = null;
    document.body.classList.remove('ims-mobile-menu-open');
  }

  toggleMobileSection(section: string, event: Event): void {
    if (window.innerWidth >= 992) return;
    event.preventDefault();
    event.stopPropagation();
    this.mobileOpenSection = this.mobileOpenSection === section ? null : section;
  }

  @HostListener('window:resize')
  onWindowResize(): void {
    if (window.innerWidth >= 992 && this.mobileMenuOpen) {
      this.closeMobileMenu();
    }
  }

  get user() {
    return this.auth.currentUser;
  }

  can(code: string): boolean {
    return this.auth.hasPermission(code);
  }

  hasSetupMenu(): boolean {
    return this.auth.hasSetupMenuAccess();
  }

  canSetupPage(code: string): boolean {
    return this.auth.canSetupPage(code);
  }

  hasInventoryMenu(): boolean {
    return this.auth.hasInventoryMenuAccess();
  }

  canInventoryPage(code: string): boolean {
    return this.auth.canInventoryPage(code);
  }

  hasReportsMenu(): boolean {
    return this.auth.hasReportsMenuAccess();
  }

  hasHrMenu(): boolean {
    return this.auth.hasHrMenuAccess();
  }

  canHrPage(code: string): boolean {
    return this.auth.canHrPage(code);
  }

  canReportsPage(code: string): boolean {
    return this.auth.canReportsPage(code);
  }

  readonly p = PERMISSIONS;

  get brandInitials(): string {
    return this.branding.initials();
  }

  private tickClock(): void {
    const now = new Date();
    const open = todayIsoDate();
    const parts = open.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const openDate = parts
      ? new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]), now.getHours(), now.getMinutes(), now.getSeconds())
      : now;
    this.clockIso = openDate.toISOString();
    this.clockDate = new Intl.DateTimeFormat('en-GB', {
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    }).format(openDate);
    this.clockTime = new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true
    }).format(now);
  }

  get txnPauseHint(): string | null {
    return this.txnHold.getGlobalPauseHint();
  }

  @HostListener('document:keydown', ['$event'])
  onGlobalTxnShortcut(event: KeyboardEvent): void {
    if (event.key === 'Escape' && this.mobileMenuOpen) {
      event.preventDefault();
      this.closeMobileMenu();
      return;
    }
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key.toLowerCase() !== 'p') return;
    if (shouldBlockPageShortcut()) return;

    const path = this.router.url.split('?')[0];
    if (path.startsWith('/transactions/sales') || path.startsWith('/transactions/purchases')) {
      return;
    }

    const recent = this.txnHold.getRecentPausedDraft();
    if (!recent) return;

    const route =
      recent.kind === 'sale'
        ? this.can(this.p.sales)
          ? '/transactions/sales'
          : null
        : this.can(this.p.purchases)
          ? '/transactions/purchases'
          : null;

    if (!route) return;

    event.preventDefault();
    event.stopPropagation();
    this.router.navigate([route]);
  }

  logout(): void {
    this.auth.logout();
  }
}
