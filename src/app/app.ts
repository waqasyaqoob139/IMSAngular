import { Component, inject, signal } from '@angular/core';
import { GlobalLoadingService } from './core/services/global-loading.service';
import { ApiKeepAliveService } from './core/services/api-keep-alive.service';
import { PageFormKeyboardService } from './core/services/page-form-keyboard.service';
import { TitleCaseInputService } from './core/services/title-case-input.service';

@Component({
  selector: 'app-root',
  templateUrl: './app.html',
  standalone: false,
  styleUrl: './app.scss'
})
export class App {
  protected readonly title = signal('IMSAngular');
  protected readonly loading$ = inject(GlobalLoadingService).visible$;

  constructor() {
    // Ping IIS from the login screen too — otherwise the first click after idle waits on a cold API.
    inject(ApiKeepAliveService).start();
    inject(PageFormKeyboardService);
    inject(TitleCaseInputService);
  }
}
