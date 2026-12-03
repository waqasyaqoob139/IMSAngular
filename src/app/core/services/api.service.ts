import { Injectable } from '@angular/core';
import { HttpClient, HttpContext } from '@angular/common/http';
import { Observable } from 'rxjs';
import { ApiResponse } from '../models/api.models';
import { SKIP_GLOBAL_LOADING } from '../interceptors/global-loading.interceptor';
import { ApiConfigService } from './api-config.service';

@Injectable({ providedIn: 'root' })
export class ApiService {
  constructor(
    private http: HttpClient,
    private apiConfig: ApiConfigService
  ) {}

  private get baseUrl(): string {
    return this.apiConfig.apiUrl;
  }

  get<T>(
    url: string,
    params?: Record<string, string | number | boolean | undefined>,
    options?: { skipGlobalLoading?: boolean }
  ): Observable<ApiResponse<T>> {
    return this.http.get<ApiResponse<T>>(`${this.baseUrl}${url}`, {
      params: this.cleanParams(params),
      context: options?.skipGlobalLoading ? new HttpContext().set(SKIP_GLOBAL_LOADING, true) : undefined
    });
  }

  post<T>(url: string, body: unknown): Observable<ApiResponse<T>> {
    return this.http.post<ApiResponse<T>>(`${this.baseUrl}${url}`, body);
  }

  postForm<T>(url: string, formData: FormData): Observable<ApiResponse<T>> {
    return this.http.post<ApiResponse<T>>(`${this.baseUrl}${url}`, formData);
  }

  putForm<T>(url: string, formData: FormData): Observable<ApiResponse<T>> {
    return this.http.put<ApiResponse<T>>(`${this.baseUrl}${url}`, formData);
  }

  getBlob(url: string): Observable<Blob> {
    return this.http.get(`${this.baseUrl}${url}`, { responseType: 'blob' });
  }

  put<T>(url: string, body: unknown): Observable<ApiResponse<T>> {
    return this.http.put<ApiResponse<T>>(`${this.baseUrl}${url}`, body);
  }

  delete<T>(url: string): Observable<ApiResponse<T>> {
    return this.http.delete<ApiResponse<T>>(`${this.baseUrl}${url}`);
  }

  private cleanParams(params?: Record<string, string | number | boolean | undefined>) {
    if (!params) return undefined;
    const cleaned: Record<string, string> = {};
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') {
        cleaned[key] = String(value);
      }
    });
    return cleaned;
  }
}
