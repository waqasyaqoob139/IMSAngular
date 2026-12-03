import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, throwError } from 'rxjs';
import { AuthService } from '../services/auth.service';

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthService);
  const token = auth.getToken();

  let request = req;
  if (token) {
    request = req.clone({
      setHeaders: { Authorization: `Bearer ${token}` }
    });
  }

  return next(request).pipe(
    catchError((err: HttpErrorResponse) => {
      if (
        err.status === 401
        && !req.url.includes('/auth/login')
        && !req.url.includes('/health')
        && !req.url.includes('/setup/')
      ) {
        auth.logout();
      }
      return throwError(() => err);
    })
  );
};
