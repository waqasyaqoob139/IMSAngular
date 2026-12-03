import { Injectable } from '@angular/core';

export type SharePdfResult = 'shared' | 'downloaded' | 'cancelled' | 'failed';

export function whatsAppSendUrl(text: string): string {
  return `whatsapp://send?text=${encodeURIComponent((text || 'PDF').trim())}`;
}

@Injectable({ providedIn: 'root' })
export class PdfShareService {
  whatsAppUrl(text: string): string {
    return whatsAppSendUrl(text);
  }

  async sharePdf(blob: Blob, filename: string, _message?: string): Promise<SharePdfResult> {
    this.downloadPdf(blob, filename);
    return 'downloaded';
  }

  downloadPdf(blob: Blob, filename: string): void {
    const safeName = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = safeName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
