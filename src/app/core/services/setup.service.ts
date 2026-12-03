import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { ApiConfigService } from './api-config.service';

export interface SetupStatus {
  needsSetup: boolean;
}

@Injectable({ providedIn: 'root' })
export class SetupService {
  /** null = unknown (API unreachable during init). */
  private needsSetup: boolean | null = null;

  constructor(
    private http: HttpClient,
    private apiConfig: ApiConfigService
  ) {}

  get isNeedsSetup(): boolean | null {
    return this.needsSetup;
  }

  async loadStatus(): Promise<void> {
    try {
      const res = await firstValueFrom(
        this.http.get<SetupStatus>(`${this.apiConfig.apiUrl}/setup/status`)
      );
      this.needsSetup = !!res.needsSetup;
    } catch {
      this.needsSetup = null;
    }
  }
}

export function initSetupStatus(setup: SetupService): () => Promise<void> {
  return () => setup.loadStatus();
}
