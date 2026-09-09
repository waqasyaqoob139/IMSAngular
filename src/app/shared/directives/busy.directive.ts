import { booleanAttribute, Directive, HostBinding, Input } from '@angular/core';

/** Overlay spinner on a list/table without swapping it for a loading placeholder. */
@Directive({
  selector: '[appBusy]',
  standalone: true
})
export class BusyDirective {
  @Input({ alias: 'appBusy', transform: booleanAttribute }) busy = false;

  @HostBinding('class.busy-host') readonly hostClass = true;

  @HostBinding('class.busy-host--active')
  get active(): boolean {
    return this.busy;
  }

  @HostBinding('attr.aria-busy')
  get ariaBusy(): 'true' | null {
    return this.busy ? 'true' : null;
  }
}
