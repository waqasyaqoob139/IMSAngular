import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { catchError, of, Subscription, interval, startWith, switchMap } from 'rxjs';
import { ApiConfigService } from './api-config.service';

/**
 * Pings the API so IIS does not idle-timeout the app pool during a shop day.
 */
@Injectable({ providedIn: 'root' })
export class ApiKeepAliveService {
  private sub: Subscription | null = null;

  constructor(
    private http: HttpClient,
    private apiConfig: ApiConfigService
  ) {}

  start(): void {
    if (this.sub) return;
    this.sub = interval(90 * 1000)
      .pipe(
        startWith(0),
        switchMap(() =>
          this.http.get(`${this.apiConfig.apiUrl}/health`).pipe(catchError(() => of(null)))
        )
      )
      .subscribe();
  }

  stop(): void {
    this.sub?.unsubscribe();
    this.sub = null;
  }
}
