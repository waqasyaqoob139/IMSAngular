import { Directive, ElementRef, forwardRef, HostListener, OnDestroy, OnInit } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { formatMoneyInput, formatMoneyLive, moneyCaret, parseMoneyInput, significantCount } from '../utils/money-format';

/**
 * Money boxes keep what was typed: 3000 stays 3000, and 2.4 or 6.32 keep their decimals.
 * .00 is not added. The form still stores a plain number.
 * Quantity and percent fields are not included.
 */
@Directive({
  selector: `
    input[appMoney],
    input[formControlName=amount],
    input[formControlName=discountAmount],
    input[formControlName=taxAmount],
    input[formControlName=additionalCharges],
    input[formControlName=unitCost],
    input[formControlName=unitRetail],
    input[formControlName=unitPrice],
    input[formControlName=purchaseCost],
    input[formControlName=sellingPrice],
    input[formControlName=wholesalePrice],
    input[formControlName=retailPrice],
    input[formControlName=lineTotalAmount],
    input[formControlName=openingBalance],
    input[formControlName=monthlySalary],
    input[formControlName=dailyRate]
  `,
  standalone: true,
  providers: [{
    provide: NG_VALUE_ACCESSOR,
    useExisting: forwardRef(() => MoneyInputDirective),
    multi: true
  }]
})
export class MoneyInputDirective implements ControlValueAccessor, OnInit, OnDestroy {
  private onChange: (value: number | null) => void = () => {};
  private onTouched: () => void = () => {};

  constructor(private host: ElementRef<HTMLInputElement>) {}

  ngOnInit(): void {
    const el = this.host.nativeElement;
    el.type = 'text';
    el.inputMode = 'decimal';
    el.autocomplete = 'off';
    el.addEventListener('input', this.onInput, true);
  }

  ngOnDestroy(): void {
    this.host.nativeElement.removeEventListener('input', this.onInput, true);
  }

  writeValue(value: number | null): void {
    const el = this.host.nativeElement;
    const next = parseMoneyInput(value);
    // Same amount while the user is still typing — leave "2000." or "2000.0" alone.
    if (document.activeElement === el && sameMoney(parseMoneyInput(el.value), next)) return;
    el.value = formatMoneyInput(next);
  }

  registerOnChange(fn: (value: number | null) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.host.nativeElement.disabled = isDisabled;
  }

  @HostListener('blur')
  onBlur(): void {
    const el = this.host.nativeElement;
    const parsed = parseMoneyInput(el.value);
    el.value = formatMoneyInput(parsed);
    this.onTouched();
  }

  private readonly onInput = (): void => {
    const el = this.host.nativeElement;
    const caret = el.selectionStart ?? el.value.length;
    const before = significantCount(el.value.slice(0, caret));
    const live = formatMoneyLive(el.value);
    this.onChange(parseMoneyInput(live));
    if (el.value !== live) {
      el.value = live;
      const next = moneyCaret(live, before);
      el.setSelectionRange(next, next);
    }
  };
}

function sameMoney(a: number | null, b: number | null): boolean {
  if (a == null || b == null) return a == null && b == null;
  return Math.round(a * 100) === Math.round(b * 100);
}
