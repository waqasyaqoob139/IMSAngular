import { Injectable } from '@angular/core';
import { Observable, of } from 'rxjs';
import { catchError, map, tap } from 'rxjs/operators';
import { getApiErrorMessage } from '../models/api.models';
import { ApiService } from './api.service';

const WORKSTATION_PRINTER_KEY = 'ims.workstationPrinterName';

export interface ReceiptPrintSettings {
  thermalPrinterName?: string | null;
  shopDefaultPrinterName?: string | null;
  myPrinterName?: string | null;
  thermalPaperWidthMm: number;
  autoPrintSaleReceipt: boolean;
  invoiceFooter?: string | null;
}

export interface PrintSaleReceiptResult {
  printed: boolean;
  message: string;
  receiptHtml: string;
}

export interface SaleReceiptPrintOutcome {
  printed: boolean;
  message: string;
}

@Injectable({ providedIn: 'root' })
export class SaleReceiptService {
  private cachedSettings: ReceiptPrintSettings | null = null;

  constructor(private api: ApiService) {}

  /** Printer chosen for this browser/PC (highest priority when printing). */
  getWorkstationPrinterName(): string {
    try {
      return (localStorage.getItem(WORKSTATION_PRINTER_KEY) || '').trim();
    } catch {
      return '';
    }
  }

  setWorkstationPrinterName(name: string | null | undefined): void {
    const value = (name || '').trim();
    try {
      if (value) localStorage.setItem(WORKSTATION_PRINTER_KEY, value);
      else localStorage.removeItem(WORKSTATION_PRINTER_KEY);
    } catch {
      /* ignore quota / private mode */
    }
  }

  loadSettings(): Observable<ReceiptPrintSettings> {
    return this.api.get<ReceiptPrintSettings>('/print/receipt-settings').pipe(
      map(res => {
        const s = res.data ?? {
          thermalPaperWidthMm: 80,
          autoPrintSaleReceipt: true
        };
        this.cachedSettings = s;
        return s;
      })
    );
  }

  getSettings(): ReceiptPrintSettings | null {
    return this.cachedSettings;
  }

  listPrinters(): Observable<string[]> {
    return this.api.get<string[]>('/print/printers').pipe(map(res => res.data ?? []));
  }

  saveMyPrinter(printerName: string | null | undefined): Observable<void> {
    const name = (printerName || '').trim();
    return this.api.put<unknown>('/print/my-printer', { printerName: name || null }).pipe(
      tap(() => {
        if (this.cachedSettings) {
          this.cachedSettings = {
            ...this.cachedSettings,
            myPrinterName: name || null,
            thermalPrinterName: name || this.cachedSettings.shopDefaultPrinterName || null
          };
        }
      }),
      map(() => undefined)
    );
  }

  /** Sends receipt directly to the configured Windows thermal printer (no browser dialog). */
  printSaleReceipt(saleId: number): Observable<SaleReceiptPrintOutcome> {
    const printerName = this.getWorkstationPrinterName() || undefined;
    return this.api.post<PrintSaleReceiptResult>(`/print/sales/${saleId}`, { printerName: printerName || null }).pipe(
      map(res => this.toPrintOutcome(res.data)),
      catchError(err =>
        of({
          printed: false,
          message: getApiErrorMessage(err, 'Could not print receipt.')
        })
      )
    );
  }

  /** Loads receipt HTML for on-screen preview (sale list view). */
  fetchReceiptHtml(saleId: number): Observable<string> {
    return this.api.get<{ receiptHtml: string }>(`/print/sales/${saleId}/receipt`).pipe(
      map(res => this.extractReceiptHtml(res.data)),
      catchError(err => {
        throw err;
      })
    );
  }

  private extractReceiptHtml(raw: unknown): string {
    if (!raw || typeof raw !== 'object') return '';
    const record = raw as { receiptHtml?: string; ReceiptHtml?: string };
    return String(record.receiptHtml ?? record.ReceiptHtml ?? '').trim();
  }

  private toPrintOutcome(raw: PrintSaleReceiptResult | null | undefined): SaleReceiptPrintOutcome {
    if (!raw) {
      return { printed: false, message: 'Could not print receipt.' };
    }

    const record = raw as PrintSaleReceiptResult & {
      Printed?: boolean;
      Message?: string;
    };

    const printed = Boolean(record.printed ?? record.Printed);
    const message = String(record.message ?? record.Message ?? '').trim();

    if (printed) {
      return { printed: true, message: message || 'Receipt sent to printer.' };
    }

    return {
      printed: false,
      message: message || 'Receipt was not printed. Set the printer in Settings → Receipt.'
    };
  }
}
