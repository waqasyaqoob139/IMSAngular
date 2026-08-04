import { Pipe, PipeTransform } from '@angular/core';

/** Renders empty/null/undefined/blank as an em dash for report tables. */
@Pipe({ name: 'displayEmpty', standalone: true })
export class DisplayEmptyPipe implements PipeTransform {
  transform(value: unknown, placeholder = '—'): string {
    if (value === null || value === undefined) return placeholder;
    if (typeof value === 'string' && value.trim() === '') return placeholder;
    return String(value);
  }
}
