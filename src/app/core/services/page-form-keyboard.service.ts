import { Injectable, OnDestroy } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { filter, Subscription } from 'rxjs';
import {
  focusFirstFieldIn,
  getPageFocusables,
  handleEnterToNextField
} from '../utils/page-form-keyboard';

/** App-wide Enter → next field and first-field focus on navigation (see page-form-keyboard.ts). */
@Injectable({ providedIn: 'root' })
export class PageFormKeyboardService implements OnDestroy {
  private routerSub?: Subscription;
  private readonly onDocumentKeydown = (event: KeyboardEvent) => this.handleDocumentKeydown(event);

  constructor(private readonly router: Router) {
    document.addEventListener('keydown', this.onDocumentKeydown, false);
    this.routerSub = this.router.events
      .pipe(filter(event => event instanceof NavigationEnd))
      .subscribe(() => this.focusCurrentPage());
    setTimeout(() => {
      if (this.shouldAutoFocusRoute(this.router.url)) this.focusCurrentPage();
    }, 300);
  }

  ngOnDestroy(): void {
    document.removeEventListener('keydown', this.onDocumentKeydown, false);
    this.routerSub?.unsubscribe();
  }

  /** Call when a page opens an inline form (e.g. + Add) without changing the route. */
  focusCurrentPage(): void {
    if (!this.shouldAutoFocusRoute(this.router.url)) return;
    const tryFocus = (attempt: number) => {
      const root = this.activePageRoot();
      if (!root) {
        if (attempt < 12) setTimeout(() => tryFocus(attempt + 1), 80);
        return;
      }
      if (getPageFocusables(root).length === 0 && attempt < 12) {
        setTimeout(() => tryFocus(attempt + 1), 80);
        return;
      }
      focusFirstFieldIn(root);
    };
    setTimeout(() => tryFocus(0), 50);
  }

  /** Autofocus only on setup / masters / settings / inventory forms — not dashboard or txn lists. */
  private shouldAutoFocusRoute(url: string): boolean {
    const path = (url.split('?')[0] || '/').replace(/\/$/, '') || '/';
    if (path === '/' || path === '/dashboard') return false;
    if (path.startsWith('/transactions/')) return false;
    if (path.startsWith('/reports')) return false;
    return (
      path.startsWith('/setup') ||
      path === '/login' ||
      path.startsWith('/inventory/') ||
      path.startsWith('/masters/') ||
      path.startsWith('/settings')
    );
  }

  private activePageRoot(): HTMLElement | null {
    const main = document.querySelector('main.page-content');
    if (main) return main as HTMLElement;
    const login = document.querySelector('.login-page');
    if (login) return login as HTMLElement;
    return document.querySelector('.page-shell') as HTMLElement | null;
  }

  private handleDocumentKeydown(event: KeyboardEvent): void {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const root =
      (target.closest('.page-shell') as HTMLElement | null) ??
      (target.closest('main.page-content') as HTMLElement | null) ??
      (target.closest('.login-page') as HTMLElement | null);
    if (!root) return;
    handleEnterToNextField(event, root);
  }
}
