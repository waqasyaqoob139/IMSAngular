import { Injectable } from '@angular/core';
import { firstValueFrom, Subscription, interval } from 'rxjs';
import { getApiErrorMessage } from '../models/api.models';
import { PERMISSIONS } from '../models/permissions';
import { ApiService } from './api.service';
import { AuthService } from './auth.service';
import { UiDialogService } from './ui-dialog.service';

/**
 * While the app is open and Settings → Backup → daily reminder is enabled,
 * prompts once per day at DatabaseBackupAutoTime.
 * Backup runs only after the user clicks OK.
 */
@Injectable({ providedIn: 'root' })
export class MidnightBackupPromptService {
  private static readonly storagePrefix = 'ims.backupPrompt.';
  private static readonly enabledKey = 'DatabaseBackupAutoEnabled';
  private static readonly timeKey = 'DatabaseBackupAutoTime';
  private sub: Subscription | null = null;
  private busy = false;
  private cachedEnabled = false;
  private cachedTime = '00:00';
  private cacheLoadedAt = 0;

  constructor(
    private auth: AuthService,
    private api: ApiService,
    private dialogs: UiDialogService
  ) {}

  start(): void {
    if (this.sub) return;
    this.sub = interval(20_000).subscribe(() => void this.tick());
    void this.tick();
  }

  stop(): void {
    this.sub?.unsubscribe();
    this.sub = null;
  }

  /** Call after saving reminder settings so enable/time apply immediately. */
  invalidateScheduleCache(): void {
    this.cacheLoadedAt = 0;
    void this.tick();
  }

  private async tick(): Promise<void> {
    if (this.busy) return;
    if (!this.auth.isLoggedIn()) return;
    if (!this.auth.hasPermission(PERMISSIONS.settings)) return;

    const schedule = await this.getSchedule();
    if (!schedule.enabled) return;

    const reminderTime = schedule.time;
    const now = new Date();
    if (!this.isInReminderWindow(now, reminderTime)) return;

    const storageKey =
      MidnightBackupPromptService.storagePrefix + this.dayKey(now) + '.' + reminderTime;
    if (localStorage.getItem(storageKey)) return;

    this.busy = true;
    localStorage.setItem(storageKey, '1');

    try {
      await this.dialogs.alert(
        `It is ${this.formatDisplayTime(reminderTime)}. Click OK to create the database backup.`,
        {
          title: 'Database backup',
          severity: 'info',
          confirmLabel: 'OK',
          dismissible: false
        }
      );

      try {
        const res = await firstValueFrom(
          this.api.post<{ filePath: string; fileName: string }>('/settings/database-backup', {})
        );
        const path = res.data?.filePath ?? '';
        await this.dialogs.alert(
          res.message || (path ? `Backup saved to ${path}.` : 'Backup completed.'),
          { title: 'Database backup', severity: 'success', confirmLabel: 'OK', dismissible: false }
        );
      } catch (err) {
        await this.dialogs.alert(getApiErrorMessage(err, 'Database backup failed.'), {
          title: 'Database backup',
          severity: 'danger',
          confirmLabel: 'OK',
          dismissible: false
        });
      }
    } finally {
      this.busy = false;
    }
  }

  private async getSchedule(): Promise<{ enabled: boolean; time: string }> {
    // When disabled, refresh less often so we do not load settings every tick.
    const ttlMs = this.cachedEnabled ? 60_000 : 5 * 60_000;
    if (Date.now() - this.cacheLoadedAt < ttlMs) {
      return { enabled: this.cachedEnabled, time: this.cachedTime };
    }

    try {
      const res = await firstValueFrom(
        this.api.get<Array<{ settingKey: string; settingValue: string }>>(
          '/settings/app-settings',
          undefined,
          { skipGlobalLoading: true }
        )
      );
      const settings = res.data ?? [];
      const enabledRaw = settings.find(
        s => s.settingKey === MidnightBackupPromptService.enabledKey
      )?.settingValue;
      const timeRaw = settings.find(
        s => s.settingKey === MidnightBackupPromptService.timeKey
      )?.settingValue;
      this.cachedEnabled = (enabledRaw || '').trim().toLowerCase() === 'true';
      this.cachedTime = this.normalizeTime(timeRaw) ?? '00:00';
      this.cacheLoadedAt = Date.now();
    } catch {
      if (!this.cacheLoadedAt) {
        this.cachedEnabled = false;
        this.cachedTime = '00:00';
      }
      this.cacheLoadedAt = Date.now();
    }

    return { enabled: this.cachedEnabled, time: this.cachedTime };
  }

  private isInReminderWindow(now: Date, hhmm: string): boolean {
    const parsed = this.parseTime(hhmm);
    if (!parsed) return false;
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const target = parsed.hours * 60 + parsed.minutes;
    return nowMinutes >= target && nowMinutes <= target + 2;
  }

  private normalizeTime(raw: string | null | undefined): string | null {
    const parsed = this.parseTime(raw);
    if (!parsed) return null;
    return `${String(parsed.hours).padStart(2, '0')}:${String(parsed.minutes).padStart(2, '0')}`;
  }

  private parseTime(raw: string | null | undefined): { hours: number; minutes: number } | null {
    if (!raw) return null;
    const m = raw.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    const hours = Number(m[1]);
    const minutes = Number(m[2]);
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
    return { hours, minutes };
  }

  private formatDisplayTime(hhmm: string): string {
    const parsed = this.parseTime(hhmm);
    if (!parsed) return hhmm;
    const h24 = parsed.hours;
    const min = String(parsed.minutes).padStart(2, '0');
    const period = h24 >= 12 ? 'PM' : 'AM';
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return `${h12}:${min} ${period}`;
  }

  private dayKey(d: Date): string {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
}
