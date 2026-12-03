import { Injectable, signal } from '@angular/core';
import { ApiService } from './api.service';

@Injectable({ providedIn: 'root' })
export class CompanyBrandingService {
  readonly displayName = signal('Inventory Management System');
  readonly logoDataUrl = signal<string | null>(null);

  private logoLoad: Promise<string | null> | null = null;

  constructor(private api: ApiService) {}

  load(): void {
    this.api.get<{ companyName: string; tradeName?: string }>(
      '/settings/company',
      undefined,
      { skipGlobalLoading: true }
    ).subscribe({
      next: res => {
        const data = res.data;
        if (!data) return;
        const name = data.companyName?.trim() || data.tradeName?.trim();
        if (name) this.displayName.set(name);
      }
    });
    void this.ensureLogo(true);
  }

  refreshLogo(): Promise<string | null> {
    return this.ensureLogo(true);
  }

  ensureLogo(force = false): Promise<string | null> {
    if (!force && this.logoLoad) return this.logoLoad;

    this.logoLoad = new Promise(resolve => {
      this.api.getBlob('/settings/company/logo').subscribe({
        next: blob => {
          if (!blob || blob.size === 0 || !String(blob.type || '').startsWith('image/')) {
            this.logoDataUrl.set(null);
            resolve(null);
            return;
          }
          const reader = new FileReader();
          reader.onload = () => {
            const url = typeof reader.result === 'string' ? reader.result : null;
            this.logoDataUrl.set(url);
            resolve(url);
          };
          reader.onerror = () => {
            this.logoDataUrl.set(null);
            resolve(null);
          };
          reader.readAsDataURL(blob);
        },
        error: () => {
          this.logoDataUrl.set(null);
          resolve(null);
        }
      });
    });

    return this.logoLoad;
  }

  initials(name = this.displayName()): string {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return (parts[0].charAt(0) + parts[1].charAt(0)).toUpperCase();
    }
    return name.slice(0, 2).toUpperCase() || 'IM';
  }
}
