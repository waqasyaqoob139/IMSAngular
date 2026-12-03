import { Injectable } from '@angular/core';
import { environment } from '../../../environments/environment';
import { resolveApiUrl, RuntimeApiConfig } from '../config/api-url';

@Injectable({ providedIn: 'root' })
export class ApiConfigService {
  private url = '/api';

  get apiUrl(): string {
    return this.url;
  }

  async load(): Promise<void> {
    let runtime: RuntimeApiConfig = {};
    if (!environment.useRelativeApi) {
      try {
        const res = await fetch('config.json', { cache: 'no-store' });
        if (res.ok) {
          runtime = (await res.json()) as RuntimeApiConfig;
        }
      } catch {
        runtime = {};
      }
    }

    this.url = resolveApiUrl(environment, runtime, window.location);
  }
}

export function initApiConfig(apiConfig: ApiConfigService): () => Promise<void> {
  return () => apiConfig.load();
}
