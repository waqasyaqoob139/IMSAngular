import { Injectable, OnDestroy } from '@angular/core';
import { shouldTitleCaseTextField, toWordTitleCase } from '../utils/title-case-text';

/** Live title-case for name-style text fields (Product Name → "Pepsi Cola"). */
@Injectable({ providedIn: 'root' })
export class TitleCaseInputService implements OnDestroy {
  private applying = false;
  private readonly onInput = (event: Event) => this.handleInput(event);

  constructor() {
    document.addEventListener('input', this.onInput, true);
  }

  ngOnDestroy(): void {
    document.removeEventListener('input', this.onInput, true);
  }

  private handleInput(event: Event): void {
    if (this.applying) return;
    if ((event as InputEvent).isComposing) return;
    const el = event.target;
    if (!(el instanceof HTMLInputElement) && !(el instanceof HTMLTextAreaElement)) return;
    if (!shouldTitleCaseTextField(el)) return;

    const next = toWordTitleCase(el.value);
    if (next === el.value) return;

    const start = el.selectionStart;
    const end = el.selectionEnd;
    this.applying = true;
    try {
      el.value = next;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      if (start != null && end != null) {
        el.setSelectionRange(start, end);
      }
    } finally {
      this.applying = false;
    }
  }
}
