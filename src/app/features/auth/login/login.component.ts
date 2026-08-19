import { Component } from '@angular/core';
import { FormBuilder, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../../../core/services/auth.service';
import { GlobalLoadingService } from '../../../core/services/global-loading.service';
import { getDefaultRouteForPermissions } from '../../../core/utils/route-access';
import { getApiErrorMessage } from '../../../core/models/api.models';
import { blockSaveIfInvalid } from '../../../core/utils/form-validation';
import { environment } from '../../../../environments/environment';

@Component({
  selector: 'app-login',
  templateUrl: './login.component.html',
  styleUrl: './login.component.scss',
  standalone: false
})
export class LoginComponent {
  loading = false;
  errorMessage = '';
  form;

  constructor(
    private fb: FormBuilder,
    private auth: AuthService,
    private router: Router,
    private globalLoading: GlobalLoadingService
  ) {
    this.form = this.fb.group({
      username: ['', [Validators.required]],
      password: ['', [Validators.required]]
    });
  }

  submit(): void {
    const invalidMessage = blockSaveIfInvalid(this.form);
    if (invalidMessage) {
      this.errorMessage = invalidMessage;
      return;
    }

    this.loading = true;
    this.errorMessage = '';
    this.globalLoading.hold('login');
    const { username, password } = this.form.getRawValue();

    this.auth.login(username!, password!).subscribe({
      next: res => {
        void this.afterLogin(res);
      },
      error: (err: { status?: number }) => {
        this.finishLoginWait();
        if (err?.status === 0) {
          this.errorMessage = `Cannot connect to API. Check the API is running at ${environment.apiUrl}`;
        } else if (err?.status === 401) {
          this.errorMessage = 'Invalid username or password.';
        } else {
          this.errorMessage = getApiErrorMessage(err, 'Login failed. Please try again.');
        }
      }
    });
  }

  private async afterLogin(res: { success: boolean; message?: string }): Promise<void> {
    if (!res.success) {
      this.finishLoginWait();
      this.errorMessage = res.message ?? 'Login failed.';
      return;
    }

    try {
      const perms = this.auth.currentUser()?.permissions;
      await this.router.navigateByUrl(getDefaultRouteForPermissions(perms));
    } finally {
      this.finishLoginWait();
    }
  }

  private finishLoginWait(): void {
    this.loading = false;
    this.globalLoading.release('login');
  }
}
