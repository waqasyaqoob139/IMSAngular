import { Component, OnInit } from '@angular/core';
import { FormBuilder, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../../../core/services/auth.service';
import { ApiConfigService } from '../../../core/services/api-config.service';
import { GlobalLoadingService } from '../../../core/services/global-loading.service';
import { SetupService } from '../../../core/services/setup.service';
import { POST_LOGIN_ROUTE } from '../../../core/utils/route-access';
import { getApiErrorMessage } from '../../../core/models/api.models';
import { blockSaveIfInvalid } from '../../../core/utils/form-validation';

@Component({
  selector: 'app-login',
  templateUrl: './login.component.html',
  styleUrl: './login.component.scss',
  standalone: false
})
export class LoginComponent implements OnInit {
  loading = false;
  errorMessage = '';
  form;

  constructor(
    private fb: FormBuilder,
    private auth: AuthService,
    private apiConfig: ApiConfigService,
    private setup: SetupService,
    private router: Router,
    private globalLoading: GlobalLoadingService
  ) {
    this.form = this.fb.group({
      username: ['', [Validators.required]],
      password: ['', [Validators.required]]
    });
  }

  async ngOnInit(): Promise<void> {
    await this.setup.loadStatus();
    if (this.setup.isNeedsSetup === true) {
      await this.router.navigateByUrl('/setup');
      return;
    }
    if (this.auth.isLoggedIn()) {
      await this.router.navigateByUrl(POST_LOGIN_ROUTE);
    }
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
        void this.handleLoginError(err);
      }
    });
  }

  private async handleLoginError(err: { status?: number }): Promise<void> {
    this.finishLoginWait();
    if (err?.status === 0) {
      this.errorMessage = `Cannot connect to API. Check the API is running at ${this.apiConfig.apiUrl}`;
      return;
    }
    if (err?.status === 401) {
      this.errorMessage = 'Invalid username or password.';
      return;
    }

    const message = getApiErrorMessage(err, 'Login failed. Please try again.');
    const looksLikeMissingDb =
      err?.status === 503
      || /database is not configured/i.test(message)
      || /sql server/i.test(message)
      || /named pipes/i.test(message)
      || /network-related or instance-specific/i.test(message);

    if (looksLikeMissingDb) {
      await this.setup.loadStatus();
      if (this.setup.isNeedsSetup !== false) {
        await this.router.navigateByUrl('/setup');
        return;
      }
    }

    this.errorMessage = message;
  }

  private async afterLogin(res: { success: boolean; message?: string }): Promise<void> {
    if (!res.success) {
      this.finishLoginWait();
      this.errorMessage = res.message ?? 'Login failed.';
      return;
    }

    try {
      await this.router.navigateByUrl(POST_LOGIN_ROUTE);
    } finally {
      this.finishLoginWait();
    }
  }

  private finishLoginWait(): void {
    this.loading = false;
    this.globalLoading.release('login');
  }
}
