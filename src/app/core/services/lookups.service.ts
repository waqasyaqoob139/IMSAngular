import { Injectable } from '@angular/core';
import { Observable, of, tap, shareReplay, finalize, map, catchError } from 'rxjs';
import { ApiService } from './api.service';
import { LookupItem, LookupsDto, PaginatedList, PosLookupsDto } from '../models/api.models';
import { ListPagination } from '../utils/list-pagination';

/**
 * Shared cache for GET /lookups so sale/purchase/inventory pages
 * do not re-download master dropdowns on every navigation.
 * Customers and suppliers are searched in pages — never the full table.
 */
@Injectable({ providedIn: 'root' })
export class LookupsService {
  private cache$: Observable<LookupsDto> | null = null;
  private posCache$: Observable<PosLookupsDto> | null = null;
  private inFlight = false;

  constructor(private api: ApiService) {}

  /** Locations + payment methods only — sale screen must not wait on all customers. */
  getPosLookups(forceRefresh = false): Observable<PosLookupsDto> {
    if (forceRefresh) {
      this.posCache$ = null;
    }

    if (!this.posCache$) {
      this.posCache$ = this.api.get<PosLookupsDto>('/lookups/pos', undefined, { skipGlobalLoading: true }).pipe(
        map(res => {
          const data = res.data;
          if (!data) {
            throw new Error('POS lookups response was empty.');
          }
          return data;
        }),
        tap({
          error: () => {
            this.posCache$ = null;
          }
        }),
        shareReplay({ bufferSize: 1, refCount: false })
      );
    }

    return this.posCache$;
  }

  /** Returns cached master lookups (no customers/suppliers). */
  getLookups(forceRefresh = false): Observable<LookupsDto> {
    if (forceRefresh) {
      this.invalidate();
    }

    if (!this.cache$) {
      this.inFlight = true;
      this.cache$ = this.api.get<LookupsDto>('/lookups', undefined, { skipGlobalLoading: true }).pipe(
        map(res => {
          const data = res.data;
          if (!data) {
            throw new Error('Lookups response was empty.');
          }
          return data;
        }),
        tap({
          error: () => this.invalidate()
        }),
        finalize(() => (this.inFlight = false)),
        shareReplay({ bufferSize: 1, refCount: false })
      );
    }

    return this.cache$;
  }

  searchCustomers(search = ''): Observable<LookupItem[]> {
    return this.api
      .get<PaginatedList<{ customerId: number; customerName: string }>>(
        '/customers',
        {
          search: search.trim() || undefined,
          pageSize: ListPagination.pickerSearchPageSize
        },
        { skipGlobalLoading: true }
      )
      .pipe(
        map(res =>
          (res.data?.items ?? []).map(c => ({ id: c.customerId, name: c.customerName }))
        ),
        catchError(() => of([]))
      );
  }

  searchSuppliers(search = ''): Observable<LookupItem[]> {
    return this.api
      .get<PaginatedList<{ supplierId: number; supplierName: string }>>(
        '/suppliers',
        {
          search: search.trim() || undefined,
          pageSize: ListPagination.pickerSearchPageSize
        },
        { skipGlobalLoading: true }
      )
      .pipe(
        map(res =>
          (res.data?.items ?? []).map(s => ({ id: s.supplierId, name: s.supplierName }))
        ),
        catchError(() => of([]))
      );
  }

  /** Keep the currently selected party visible while the typeahead list swaps. */
  mergeNamedOptions(
    current: Array<{ id: number; name: string }>,
    incoming: Array<{ id: number; name: string }>,
    selectedId?: number | null
  ): Array<{ id: number; name: string }> {
    const map = new Map<number, { id: number; name: string }>();
    for (const item of incoming) {
      if (item.id > 0 && item.name) map.set(item.id, item);
    }
    const keepId = Number(selectedId || 0);
    if (keepId > 0 && !map.has(keepId)) {
      const kept = current.find(i => i.id === keepId);
      if (kept) map.set(kept.id, kept);
    }
    return [...map.values()];
  }

  /** Drop cache (call after creating customers/suppliers/locations, or on logout). */
  invalidate(): void {
    this.cache$ = null;
    this.posCache$ = null;
  }

  /** Warm the tiny POS payload after login — never the full customer list. */
  prefetch(): void {
    if (this.posCache$ || this.inFlight) return;
    this.getPosLookups().subscribe({ error: () => undefined });
  }
}
