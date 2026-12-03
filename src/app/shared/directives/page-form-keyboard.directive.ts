import {
  AfterViewInit,
  booleanAttribute,
  Directive,
  ElementRef,
  HostListener,
  Input,
  OnDestroy,
  Optional
} from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { filter, Subscription } from 'rxjs';
import { focusFirstFieldIn, handleEnterToNextField } from '../../core/utils/page-form-keyboard';

/**
 * POS-style keyboard for standard pages: Enter moves to the next field; route load focuses the first field.
 * Sale/Purchase screens keep their own Enter flow (see page-form-keyboard.ts).
 */
@Directive({
  selector: '[appPageFormKeyboard]',
  standalone: true
})
export class PageFormKeyboardDirective implements AfterViewInit, OnDestroy {
  @Input({ transform: booleanAttribute }) appPageFormKeyboard = true;

  private routerSub?: Subscription;

  constructor(
    private readonly host: ElementRef<HTMLElement>,
    @Optional() private readonly router?: Router
  ) {}

  ngAfterViewInit(): void {
    this.scheduleAutofocus();
    if (this.router) {
      this.routerSub = this.router.events
        .pipe(filter(event => event instanceof NavigationEnd))
        .subscribe(() => this.scheduleAutofocus());
    }
  }

  ngOnDestroy(): void {
    this.routerSub?.unsubscribe();
  }

  @HostListener('keydown', ['$event'])
  onKeydown(event: KeyboardEvent): void {
    if (!this.appPageFormKeyboard) return;
    handleEnterToNextField(event, this.host.nativeElement);
  }

  private scheduleAutofocus(): void {
    setTimeout(() => {
      if (!this.appPageFormKeyboard) return;
      focusFirstFieldIn(this.host.nativeElement);
    }, 150);
  }
}
