import { Directive, HostListener } from '@angular/core';

/** Stop ArrowUp/ArrowDown from changing value on number inputs (POS-style entry). */
@Directive({
  selector: 'input[type=number]',
  standalone: true
})
export class PlainNumberInputDirective {
  @HostListener('keydown', ['$event'])
  onKeydown(event: KeyboardEvent): void {
    const input = event.target as HTMLInputElement | null;
    if (input?.type !== 'number') return;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
    }
  }
}
