import {
  AfterViewInit,
  Component,
  ElementRef,
  HostBinding,
  HostListener,
  Input,
  OnChanges,
  OnDestroy,
  SimpleChanges,
  ViewChild,
  forwardRef
} from '@angular/core';
import { focusNextAfterElement } from '../../../core/utils/page-form-keyboard';
import { ControlValueAccessor, FormsModule, NG_VALUE_ACCESSOR } from '@angular/forms';
import flatpickr from 'flatpickr';
import type { Instance as FlatpickrInstance } from 'flatpickr/dist/types/instance';

@Component({
  selector: 'app-date-picker',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './date-picker.component.html',
  styleUrl: './date-picker.component.scss',
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => DatePickerComponent),
      multi: true
    }
  ]
})
export class DatePickerComponent implements ControlValueAccessor, AfterViewInit, OnChanges, OnDestroy {
  @Input() placeholder = 'DD-MM-YYYY';
  @Input() ariaLabel = 'Date';
  @Input() small = true;
  @Input() minDate?: string | null;
  @Input() maxDate?: string | null;

  @ViewChild('inputRef', { static: true }) inputRef!: ElementRef<HTMLInputElement>;

  constructor(private readonly hostRef: ElementRef<HTMLElement>) {}

  @HostBinding('attr.tabindex') hostTabIndex = '-1';
  disabled = false;
  private value: string | null = null;
  private picker?: FlatpickrInstance;
  private onChange: (value: string | null) => void = () => {};
  private onTouched: () => void = () => {};

  ngAfterViewInit(): void {
    this.initPicker();
  }

  ngOnDestroy(): void {
    this.picker?.destroy();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (!this.picker) return;
    if (changes['minDate']) this.picker.set('minDate', this.minDate || undefined);
    if (changes['maxDate']) this.picker.set('maxDate', this.maxDate || undefined);
  }

  writeValue(value: string | null): void {
    this.value = value || null;
    if (this.picker) {
      if (this.value) {
        this.picker.setDate(this.value, false, 'Y-m-d');
      } else {
        this.picker.clear(false);
      }
    }
  }

  registerOnChange(fn: (value: string | null) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.disabled = isDisabled;
    if (this.picker) {
      this.picker.input.disabled = isDisabled;
      if (this.picker.altInput) this.picker.altInput.disabled = isDisabled;
    }
  }

  openPicker(event: MouseEvent): void {
    event.preventDefault();
    if (this.disabled) return;
    if (!this.picker) {
      this.initPicker();
    }
    this.picker?.open();
  }

  handleBlur(): void {
    this.onTouched();
  }

  @HostListener('focus')
  handleHostFocus(): void {
    const input = this.picker?.altInput ?? this.inputRef.nativeElement;
    input.focus({ preventScroll: true });
  }

  private initPicker(): void {
    this.picker = flatpickr(this.inputRef.nativeElement, {
      dateFormat: 'Y-m-d',
      altInput: true,
      altInputClass: this.small ? 'form-control form-control-sm' : 'form-control',
      altFormat: 'd-m-Y',
      allowInput: false,
      clickOpens: false,
      disableMobile: true,
      appendTo: document.body,
      static: false,
      monthSelectorType: 'dropdown',
      nextArrow: '<span aria-hidden="true">&rsaquo;</span>',
      prevArrow: '<span aria-hidden="true">&lsaquo;</span>',
      minDate: this.minDate || undefined,
      maxDate: this.maxDate || undefined,
      onChange: selectedDates => {
        const next = selectedDates.length ? this.toIso(selectedDates[0]) : null;
        this.value = next;
        this.onChange(next);
      },
      onClose: () => this.onTouched(),
      onReady: (_dates, _str, instance) => {
        const input = instance.altInput ?? instance.input;
        input.addEventListener('keydown', (event: KeyboardEvent) => {
          if (this.disabled) return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            instance.open();
            return;
          }
          if (event.key === 'Enter') {
            if (instance.isOpen) return;
            event.preventDefault();
            event.stopPropagation();
            const host = this.hostRef.nativeElement;
            const root =
              (host.closest('.page-shell') as HTMLElement | null) ??
              (host.closest('main.page-content') as HTMLElement | null);
            if (root) focusNextAfterElement(root, host);
          }
        });
      }
    });

    if (this.value) {
      this.picker.setDate(this.value, false, 'Y-m-d');
    }
    this.setDisabledState(this.disabled);
  }

  private toIso(d: Date): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
}

