import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { from, map } from 'rxjs';
import { SetupService } from '../services/setup.service';

/** Redirect to /setup when the API reports that database setup is required. */
export const requireDatabaseConfiguredGuard: CanActivateFn = () => {
  const setup = inject(SetupService);
  const router = inject(Router);

  return from(setup.loadStatus()).pipe(
    map(() => {
      if (setup.isNeedsSetup === true) {
        return router.createUrlTree(['/setup']);
      }
      return true;
    })
  );
};

/** Allow /setup only while configuration is still required (or status unknown). */
export const setupPageGuard: CanActivateFn = () => {
  const setup = inject(SetupService);
  const router = inject(Router);

  return from(setup.loadStatus()).pipe(
    map(() => {
      if (setup.isNeedsSetup === false) {
        return router.createUrlTree(['/login']);
      }
      return true;
    })
  );
};
