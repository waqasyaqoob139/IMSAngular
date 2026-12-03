import { focusTxnElement } from './txn-keyboard';

/** POS / txn screens use their own Enter flow (see txn-form-keyboard + sale handlers). */
export const TXN_FORM_SELECTOR =
  '.sale-form, .purchase-form, .purchase-return-form, .sale-return-form, [appTxnFormKeyboard]';

const CUSTOM_ENTER_FORM_SELECTOR = TXN_FORM_SELECTOR;

export function isInsideTxnForm(el: HTMLElement): boolean {
  return !!el.closest(TXN_FORM_SELECTOR);
}

export function isGlobalEnterNavBlocked(): boolean {
  return !!document.querySelector(
    '.searchable-select--open, .product-browse, .txn-save-confirm, .modal.show, body.ui-dialog-open'
  );
}

function isVisible(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  if (el.closest('[hidden], .d-none, [aria-hidden="true"]')) return false;
  const style = window.getComputedStyle(el);
  return style.display !== 'none' && style.visibility !== 'hidden';
}

function usesCustomEnterNav(el: HTMLElement): boolean {
  return !!el.closest(CUSTOM_ENTER_FORM_SELECTOR);
}

function compareDocumentOrder(a: HTMLElement, b: HTMLElement): number {
  const pos = a.compareDocumentPosition(b);
  if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
  if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
  return 0;
}

/** Tab order within a page region (forms, filters, dialogs inside host). */
export function getPageFocusables(root: HTMLElement): HTMLElement[] {
  const items: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();

  root.querySelectorAll('app-searchable-select').forEach(node => {
    const host = node as HTMLElement;
    if (!isVisible(host) || host.closest('[data-skip-enter-nav]')) return;
    seen.add(host);
    items.push(host);
  });

  root.querySelectorAll('app-date-picker').forEach(node => {
    const host = node as HTMLElement;
    if (!isVisible(host) || host.closest('[data-skip-enter-nav]')) return;
    seen.add(host);
    items.push(host);
  });

  const fields = root.querySelectorAll<HTMLElement>(
    'input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled])'
  );
  for (const el of fields) {
    if (!isVisible(el)) continue;
    if (el.closest('[data-skip-enter-nav], app-searchable-select, app-date-picker, .searchable-select__panel')) {
      continue;
    }
    const type = (el as HTMLInputElement).type?.toLowerCase();
    if (type === 'file' || type === 'button' || type === 'submit') continue;
    items.push(el);
  }

  items.sort(compareDocumentOrder);

  const deduped: HTMLElement[] = [];
  for (const el of items) {
    if (seen.has(el)) {
      deduped.push(el);
      continue;
    }
    if (deduped.includes(el)) continue;
    deduped.push(el);
  }
  return deduped;
}

function normalizeFocusedElement(root: HTMLElement, active: HTMLElement | null): HTMLElement | null {
  if (!active || !root.contains(active)) return null;
  if (active.closest('.searchable-select__panel')) return null;
  const selectHost = active.closest('app-searchable-select');
  if (selectHost && root.contains(selectHost)) return selectHost as HTMLElement;
  const dateHost = active.closest('app-date-picker');
  if (dateHost && root.contains(dateHost)) return dateHost as HTMLElement;
  return active;
}

export function focusFirstFieldIn(root: HTMLElement): void {
  if (root.closest('[data-skip-page-autofocus]') || root.hasAttribute('data-skip-page-autofocus')) {
    return;
  }
  const first = getPageFocusables(root)[0];
  if (first) focusTxnElement(first);
}

export function focusNextAfterElement(root: HTMLElement, current: HTMLElement): void {
  const normalized =
    (current.closest('app-searchable-select') as HTMLElement | null) ??
    (current.closest('app-date-picker') as HTMLElement | null) ??
    current;
  const focusables = getPageFocusables(root);
  const idx = focusables.indexOf(normalized);
  if (idx >= 0 && idx < focusables.length - 1) {
    focusTxnElement(focusables[idx + 1]);
  }
}

/** Sale/purchase POS: after payment-method (etc.) select, land on Save — not the next input. */
export function advanceTxnFocusFromSelect(host: HTMLElement): void {
  const form = host.closest(CUSTOM_ENTER_FORM_SELECTOR) as HTMLElement | null;
  if (form) {
    const saveBtn = form.querySelector<HTMLElement>('[data-txn-focus="save"]');
    if (saveBtn) {
      focusTxnElement(saveBtn);
      return;
    }
  }
  const root =
    (host.closest('.page-shell') as HTMLElement | null) ??
    (host.closest('main.page-content') as HTMLElement | null);
  if (root) focusNextAfterElement(root, host);
}

function isSearchableSelectOpen(host: HTMLElement): boolean {
  return !!host.querySelector('.searchable-select--open');
}

const ENTER_SEARCH_BAR_SELECTOR =
  '[data-enter-search], .product-filters, .report-workspace__toolbar-filters, .toolbar';

function buttonLabel(btn: HTMLElement): string {
  return (btn.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function isSearchSubmitButton(btn: HTMLButtonElement): boolean {
  if (btn.disabled) return false;
  if (btn.hasAttribute('data-enter-search-button')) return true;
  const label = buttonLabel(btn);
  return /^(search|apply|filter|refresh)$/i.test(label);
}

function findEnterSearchBar(el: HTMLElement): HTMLElement | null {
  return el.closest(ENTER_SEARCH_BAR_SELECTOR) as HTMLElement | null;
}

function findSearchSubmitButton(bar: HTMLElement): HTMLButtonElement | null {
  const marked = bar.querySelector<HTMLButtonElement>('button[data-enter-search-button]');
  if (marked && !marked.disabled) return marked;

  const buttons = Array.from(bar.querySelectorAll<HTMLButtonElement>('button'));
  return buttons.find(btn => isSearchSubmitButton(btn)) ?? null;
}

function isPlainSearchInput(target: HTMLElement): boolean {
  return (
    target instanceof HTMLInputElement &&
    !target.closest('app-searchable-select') &&
    !target.closest('app-date-picker')
  );
}

/**
 * List/filter screens: Enter should search, not jump to the next field.
 * Text boxes keep their own (keyup.enter) search. Closed dropdowns/dates click Search/Apply.
 */
function submitEnterSearch(event: KeyboardEvent, target: HTMLElement): boolean {
  if (target instanceof HTMLInputElement) {
    const type = target.type?.toLowerCase();
    if (type === 'checkbox' || type === 'radio' || type === 'file' || type === 'submit') return false;
  }

  const bar = findEnterSearchBar(target);
  if (!bar) return false;
  const btn = findSearchSubmitButton(bar);
  if (!btn) return false;
  event.preventDefault();
  if (!isPlainSearchInput(target)) btn.click();
  return true;
}

export function handleEnterToNextField(event: KeyboardEvent, root: HTMLElement): void {
  if (event.key !== 'Enter') return;
  if (event.defaultPrevented) return;
  if (event.isComposing) return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (isGlobalEnterNavBlocked()) return;

  const target = event.target as HTMLElement | null;
  if (!target || !root.contains(target)) return;
  if (usesCustomEnterNav(target)) return;
  if (target.closest('[data-skip-enter-nav]')) return;
  if (target.closest('.searchable-select__panel')) return;

  if (submitEnterSearch(event, target)) return;

  const selectHost = target.closest('app-searchable-select') as HTMLElement | null;
  if (selectHost && !isSearchableSelectOpen(selectHost)) {
    const current = selectHost;
    const focusables = getPageFocusables(root);
    const idx = focusables.indexOf(current);
    if (idx >= 0 && idx < focusables.length - 1) {
      event.preventDefault();
      focusTxnElement(focusables[idx + 1]);
    }
    return;
  }

  const dateHost = target.closest('app-date-picker') as HTMLElement | null;
  if (dateHost && root.contains(dateHost)) {
    const focusables = getPageFocusables(root);
    const idx = focusables.indexOf(dateHost);
    if (idx >= 0 && idx < focusables.length - 1) {
      event.preventDefault();
      focusTxnElement(focusables[idx + 1]);
    }
    return;
  }

  if (target.tagName === 'TEXTAREA') return;
  if (target.tagName === 'BUTTON' || target.tagName === 'A') {
    if (!target.classList.contains('searchable-select__trigger')) return;
  }
  if (target instanceof HTMLInputElement) {
    const type = target.type?.toLowerCase();
    if (type === 'checkbox' || type === 'radio' || type === 'file' || type === 'submit') return;
  }

  const current = normalizeFocusedElement(root, document.activeElement as HTMLElement | null);
  if (!current) return;

  const focusables = getPageFocusables(root);
  const idx = focusables.indexOf(current);
  if (idx < 0 || idx >= focusables.length - 1) return;

  event.preventDefault();
  focusTxnElement(focusables[idx + 1]);
}
