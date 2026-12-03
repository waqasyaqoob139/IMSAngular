import { HttpContextToken, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { finalize } from 'rxjs';
import { GlobalLoadingService } from '../services/global-loading.service';

export const SKIP_GLOBAL_LOADING = new HttpContextToken<boolean>(() => false);

export const globalLoadingInterceptor: HttpInterceptorFn = (req, next) => {
  const loading = inject(GlobalLoadingService);
  // Only saves/deletes cover the whole app. Page GETs already have local spinners;
  // tracking them made every screen feel frozen on a slow shop PC.
  const isMutation =
    req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH' || req.method === 'DELETE';
  const shouldTrack = isMutation && !req.context.get(SKIP_GLOBAL_LOADING);

  if (!shouldTrack) return next(req);

  const requestId = loading.begin();
  return next(req).pipe(finalize(() => loading.end(requestId)));
};
