import { Component, OnInit } from '@angular/core';
import { Router } from '@angular/router';
import { SetupService } from '../../core/services/setup.service';

@Component({
  selector: 'app-setup',
  templateUrl: './setup.component.html',
  styleUrl: '../auth/login/login.component.scss',
  standalone: false
})
export class SetupComponent implements OnInit {
  loading = false;
  errorMessage = '';

  constructor(
    private setup: SetupService,
    private router: Router
  ) {}

  async ngOnInit(): Promise<void> {
    await this.tryLogin();
  }

  checkAgain(): void {
    void this.tryLogin();
  }

  private async tryLogin(): Promise<void> {
    this.loading = true;
    this.errorMessage = '';
    await this.setup.loadStatus();
    this.loading = false;

    if (this.setup.isNeedsSetup === false) {
      await this.router.navigateByUrl('/login');
      return;
    }

    if (this.setup.isNeedsSetup === null) {
      this.errorMessage = 'Cannot reach the API. Start the API, then try again.';
      return;
    }

    this.errorMessage = 'Connection string is still empty. Set ConnectionStrings:DefaultConnection in appsettings.json and restart the API.';
  }
}
