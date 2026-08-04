import { Component, OnDestroy, OnInit } from '@angular/core';
import { Subject, debounceTime, distinctUntilChanged, finalize, switchMap, takeUntil } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { ExportPrintService } from '../../../core/services/export-print.service';
import { LookupsService } from '../../../core/services/lookups.service';
import { PaginatedList } from '../../../core/models/api.models';
import { ListPagination, QueryParams } from '../../../core/utils/list-pagination';
import { mapNamedOptions, SearchableSelectOption } from '../../../shared/components/searchable-select/searchable-select.models';
import { formatAppDate, formatAppDateTime } from '../../../core/utils/date-format';

interface LedgerRow {
  inventoryMovementId: number;
  movementDate: string;
  productName: string;
  sku: string;
  locationName: string;
  movementType: string;
  referenceType: string;
  referenceId: number;
  quantityIn: number;
  quantityOut: number;
  balanceQuantity: number;
  unitCost: number;
  totalCost: number;
  createdByUsername?: string | null;
}

interface NamedOption {
  id: number;
  name: string;
}

@Component({
  selector: 'app-stock-ledger',
  templateUrl: './stock-ledger.component.html',
  standalone: false
})
export class StockLedgerComponent implements OnInit, OnDestroy {
  rows: LedgerRow[] = [];
  pagination = new ListPagination();
  products: NamedOption[] = [];
  locations: NamedOption[] = [];
  loading = false;
  productId: number | null = null;
  locationId: number | null = null;
  fromDate = '';
  toDate = '';
  exportMessage = '';
  exporting = false;

  private readonly destroy$ = new Subject<void>();
  private readonly productSearch$ = new Subject<string>();

  get productSelectOptions(): SearchableSelectOption[] {
    return mapNamedOptions(this.products);
  }

  get locationSelectOptions(): SearchableSelectOption[] {
    return mapNamedOptions(this.locations);
  }

  get filterChips(): string[] {
    const chips: string[] = [];
    if (this.productId) {
      const name = this.products.find(p => p.id === this.productId)?.name;
      chips.push(name ? `Product: ${name}` : 'Product filter');
    } else {
      chips.push('All products');
    }
    if (this.locationId) {
      const name = this.locations.find(l => l.id === this.locationId)?.name;
      chips.push(name ? `Location: ${name}` : 'Location filter');
    } else {
      chips.push('All locations');
    }
    if (this.fromDate || this.toDate) {
      chips.push(`Period: ${formatAppDate(this.fromDate) || '…'} – ${formatAppDate(this.toDate) || '…'}`);
    }
    return chips;
  }

  constructor(
    private api: ApiService,
    private lookupsService: LookupsService,
    private exportPrint: ExportPrintService
  ) {}

  ngOnInit(): void {
    this.lookupsService.getLookups().subscribe({
      next: data => {
        this.locations = (data.locations ?? []).map(l => ({
          id: Number((l as { id?: number }).id),
          name: String((l as { name?: string }).name)
        }));
      }
    });

    this.loadProducts();
    this.bindProductSearch();
    this.load();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  onProductSearch(query: string): void {
    this.productSearch$.next(query.trim());
  }

  onSearch(): void {
    this.pagination.reset();
    this.load();
  }

  onPageChange(page: number): void {
    this.pagination.pageNumber = page;
    this.load();
  }

  onPageSizeChange(size: number): void {
    this.pagination.pageSize = size;
    this.pagination.reset();
    this.load();
  }

  load(): void {
    this.loading = true;
    const filters: QueryParams = {};
    if (this.productId) filters['productId'] = this.productId;
    if (this.locationId) filters['locationId'] = this.locationId;
    if (this.fromDate) filters['fromDate'] = this.fromDate;
    if (this.toDate) filters['toDate'] = this.toDate;

    this.api
      .get<PaginatedList<LedgerRow>>('/inventory/ledger', this.pagination.queryParams(filters))
      .pipe(finalize(() => (this.loading = false)))
      .subscribe({
        next: res => {
          this.rows = res.data?.items ?? [];
          this.pagination.applyResponse(res.data);
        }
      });
  }

  private exportColumns() {
    return [
      { header: 'Date', align: 'center' as const },
      { header: 'Product' },
      { header: 'Location' },
      { header: 'Type' },
      { header: 'Ref' },
      { header: 'In', align: 'right' as const },
      { header: 'Out', align: 'right' as const },
      { header: 'Balance', align: 'right' as const },
      { header: 'Cost', align: 'right' as const },
      { header: 'Created By' }
    ];
  }

  private buildExportRows(): Array<Array<string | number>> {
    return this.rows.map(r => [
      formatAppDateTime(r.movementDate),
      r.productName || '—',
      r.locationName || '—',
      r.movementType || '—',
      `${r.referenceType}-${r.referenceId}`,
      Number(r.quantityIn || 0).toFixed(2),
      Number(r.quantityOut || 0).toFixed(2),
      Number(r.balanceQuantity || 0).toFixed(2),
      Number(r.totalCost || 0).toFixed(2),
      r.createdByUsername || '—'
    ]);
  }

  exportExcel(): void {
    if (!this.rows.length) {
      this.exportMessage = 'No rows to export.';
      return;
    }
    this.exportPrint.exportReportExcel({
      title: 'Stock Ledger',
      filename: 'Stock-Ledger.xlsx',
      columns: this.exportColumns().map(c => c.header),
      rows: this.buildExportRows(),
      filters: this.filterChips
    });
    this.exportMessage = 'Excel downloaded.';
  }

  printReport(): void {
    if (!this.rows.length) {
      this.exportMessage = 'No rows to print.';
      return;
    }
    this.exportPrint.printReport({
      title: 'Stock Ledger',
      columns: this.exportColumns(),
      rows: this.buildExportRows(),
      filters: this.filterChips
    });
  }

  async exportPdf(share = false): Promise<void> {
    if (this.exporting || !this.rows.length) {
      this.exportMessage = this.rows.length ? '' : 'No rows to export.';
      return;
    }
    this.exporting = true;
    this.exportMessage = '';
    try {
      const result = await this.exportPrint.exportReportPdf({
        title: 'Stock Ledger',
        subtitle: this.filterChips.join(' · '),
        filename: 'Stock-Ledger.pdf',
        share,
        filters: this.filterChips,
        totalRecords: this.rows.length,
        columns: this.exportColumns(),
        rows: this.buildExportRows()
      });
      this.exportMessage =
        result === 'shared'
          ? 'PDF shared.'
          : result === 'downloaded'
            ? share
              ? 'PDF downloaded — open WhatsApp to send it.'
              : 'PDF downloaded.'
            : result === 'cancelled'
              ? 'Share cancelled.'
              : 'Could not export.';
    } finally {
      this.exporting = false;
    }
  }

  private loadProducts(search = ''): void {
    const params: QueryParams = {
      pageSize: search ? ListPagination.pickerSearchPageSize : ListPagination.pickerBrowsePageSize
    };
    if (search) params['search'] = search;

    this.api
      .get<PaginatedList<{ productId: number; productName: string; sku?: string }>>('/products', params)
      .subscribe({
        next: res => {
          this.products = (res.data?.items ?? []).map(p => ({
            id: p.productId,
            name: p.sku ? `${p.productName} (${p.sku})` : p.productName
          }));
        }
      });
  }

  private bindProductSearch(): void {
    this.productSearch$
      .pipe(
        debounceTime(250),
        distinctUntilChanged(),
        switchMap(q => {
          const params: QueryParams = {
            pageSize: q ? ListPagination.pickerSearchPageSize : ListPagination.pickerBrowsePageSize
          };
          if (q) params['search'] = q;
          return this.api.get<PaginatedList<{ productId: number; productName: string; sku?: string }>>(
            '/products',
            params
          );
        }),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: res => {
          this.products = (res.data?.items ?? []).map(p => ({
            id: p.productId,
            name: p.sku ? `${p.productName} (${p.sku})` : p.productName
          }));
        }
      });
  }
}
