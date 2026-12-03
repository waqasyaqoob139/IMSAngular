import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';
import { AuthService } from './auth.service';
import { TxnPaymentMode } from '../utils/txn-keyboard';

export type TxnHoldKind = 'purchase' | 'sale';

/** Snapshot fields so Alt+P / page resume can show name + stock before catalog reloads. */
export interface TxnHoldProductSnapshot {
  productName?: string;
  sku?: string;
  currentStock?: number;
  shortKey?: string | null;
  serialNo?: string | null;
}

export interface PurchaseHoldFormValue {
  supplierId: number | null;
  invoiceDate: string;
  locationId: number | null;
  discountAmount: number;
  taxAmount: number;
  additionalCharges: number;
  remarks: string;
  lines: Array<{
    productId: number | null;
    quantity: number;
    unitCost: number;
    lineTotalAmount?: number;
    tradePrice?: number;
    discountAmount?: number;
    retailPrice?: number;
    packSize?: number;
    packsPerBox?: number;
    piecesPerPack?: number;
  } & TxnHoldProductSnapshot>;
}

export interface SaleHoldFormValue {
  customerId: number | null;
  saleDate: string;
  locationId: number | null;
  discountAmount: number;
  taxAmount: number;
  remarks: string;
  lines: Array<{ productId: number | null; quantity: number; unitPrice: number; discountAmount?: number } & TxnHoldProductSnapshot>;
}

export interface TxnHoldDraft<TForm = Record<string, unknown>> {
  id: string;
  kind: TxnHoldKind;
  heldAt: string;
  partyName: string;
  /** Walk-in customer / new supplier name typed but not yet saved. */
  pendingPartyName?: string;
  lineCount: number;
  grandTotal: number;
  paymentMode: TxnPaymentMode;
  partialPayAmount: number;
  paymentMethodId?: number;
  taxManuallyEdited: boolean;
  showAdvanced: boolean;
  formValue: TForm;
}

interface TxnHoldStore {
  current: TxnHoldDraft | null;
  paused: TxnHoldDraft[];
}

/** Keeps in-progress Purchase/Sale forms — one current bill + multiple paused bills. */
@Injectable({ providedIn: 'root' })
export class TxnHoldService {
  private readonly storagePrefix = 'ims_txn_holds';
  private readonly changed$ = new Subject<void>();

  /** Emits when a sale/purchase draft is saved, paused, or cleared. */
  readonly draftsChanged$ = this.changed$.asObservable();

  constructor(private auth: AuthService) {}

  saveActiveDraft<TForm = Record<string, unknown>>(draft: Omit<TxnHoldDraft<TForm>, 'id' | 'heldAt'>): void {
    const store = this.readStore(draft.kind);
    store.current = this.materializeDraft({
      ...draft,
      id: store.current?.id ?? this.newDraftId(),
      heldAt: new Date().toISOString()
    } as Omit<TxnHoldDraft, 'id' | 'heldAt'> & Pick<TxnHoldDraft, 'id' | 'heldAt'>);
    this.writeStore(draft.kind, store);
    this.changed$.next();
  }

  getActiveDraft<TForm = Record<string, unknown>>(kind: TxnHoldKind): TxnHoldDraft<TForm> | null {
    const store = this.readStore(kind);
    const draft = store.current;
    return draft?.kind === kind ? (draft as TxnHoldDraft<TForm>) : null;
  }

  clearActiveDraft(kind: TxnHoldKind): void {
    const store = this.readStore(kind);
    store.current = null;
    this.writeStore(kind, store);
    this.changed$.next();
  }

  /** Move the current in-progress bill into the paused list (if it has lines). */
  pauseActiveDraft(kind: TxnHoldKind): TxnHoldDraft | null {
    const store = this.readStore(kind);
    const current = store.current;
    if (!current || current.lineCount <= 0) {
      store.current = null;
      this.writeStore(kind, store);
      this.changed$.next();
      return null;
    }

    const paused = this.materializeDraft({
      ...current,
      id: this.newDraftId(),
      heldAt: new Date().toISOString()
    });
    store.paused.unshift(paused);
    store.current = null;
    this.writeStore(kind, store);
    this.changed$.next();
    return paused;
  }

  /** Save a bill directly into the paused list (used by Pause & New). */
  pushPausedDraft<TForm = Record<string, unknown>>(draft: Omit<TxnHoldDraft<TForm>, 'id' | 'heldAt'>): void {
    const store = this.readStore(draft.kind);
    store.paused.unshift(this.materializeDraft(draft as Omit<TxnHoldDraft, 'id' | 'heldAt'>));
    store.current = null;
    this.writeStore(draft.kind, store);
    this.changed$.next();
  }

  /**
   * Atomically stash the on-screen bill (optional) and resume a paused bill.
   * Prevents cross-bill corruption when switching between multiple paused bills.
   */
  swapToPausedDraft<TForm = Record<string, unknown>>(
    kind: TxnHoldKind,
    pausedDraftId: string,
    stashCurrent?: Omit<TxnHoldDraft<TForm>, 'id' | 'heldAt'> | null
  ): TxnHoldDraft<TForm> | null {
    const store = this.readStore(kind);
    let idx = this.findPausedIndex(store.paused, pausedDraftId);
    if (idx < 0) return null;

    // Stash shifts paused indices by one — resolve target index before splicing.
    if (stashCurrent) {
      store.paused.unshift(this.materializeDraft(stashCurrent as Omit<TxnHoldDraft, 'id' | 'heldAt'>));
      idx += 1;
    }

    const [target] = store.paused.splice(idx, 1);
    store.current = this.materializeDraft({ ...target, heldAt: new Date().toISOString() });
    this.writeStore(kind, store);
    this.changed$.next();
    return this.cloneDraft(target) as TxnHoldDraft<TForm>;
  }

  getPausedDrafts<TForm = Record<string, unknown>>(kind: TxnHoldKind): TxnHoldDraft<TForm>[] {
    return this.readStore(kind).paused.filter(d => d.kind === kind) as TxnHoldDraft<TForm>[];
  }

  getPausedCount(kind: TxnHoldKind): number {
    return this.getPausedDrafts(kind).length;
  }

  resumePausedDraft<TForm = Record<string, unknown>>(
    kind: TxnHoldKind,
    draftRef: string | TxnHoldDraft<TForm>
  ): TxnHoldDraft<TForm> | null {
    const store = this.readStore(kind);
    const idx = this.findPausedIndex(store.paused, draftRef);
    if (idx < 0) return null;

    const [draft] = store.paused.splice(idx, 1);
    store.current = this.materializeDraft({ ...draft, heldAt: new Date().toISOString() });
    this.writeStore(kind, store);
    this.changed$.next();
    return this.cloneDraft(draft) as TxnHoldDraft<TForm>;
  }

  deletePausedDraft<TForm = Record<string, unknown>>(kind: TxnHoldKind, draftRef: string | TxnHoldDraft<TForm>): void {
    const store = this.readStore(kind);
    const idx = this.findPausedIndex(store.paused, draftRef);
    if (idx < 0) return;

    store.paused.splice(idx, 1);
    this.writeStore(kind, store);
    this.changed$.next();
  }

  hasPausedDraft(kind: TxnHoldKind): boolean {
    return this.getPausedCount(kind) > 0 || this.hasActiveDraft(kind);
  }

  hasActiveDraft(kind: TxnHoldKind): boolean {
    const draft = this.getActiveDraft(kind);
    return !!draft && draft.lineCount > 0;
  }

  /** Most recently updated paused or current draft across sale/purchase. */
  getRecentPausedDraft(): { kind: TxnHoldKind; draft: TxnHoldDraft } | null {
    const candidates = (['sale', 'purchase'] as const)
      .flatMap(kind => {
        const store = this.readStore(kind);
        const items: TxnHoldDraft[] = [];
        if (store.current && store.current.lineCount > 0) items.push(store.current);
        items.push(...store.paused.filter(d => d.lineCount > 0));
        return items.map(draft => ({ kind, draft }));
      })
      .filter(x => x.draft.lineCount > 0);

    if (!candidates.length) return null;
    candidates.sort((a, b) => b.draft.heldAt.localeCompare(a.draft.heldAt));
    return candidates[0];
  }

  getGlobalPauseHint(): string | null {
    const salePaused = this.getPausedCount('sale');
    const purchasePaused = this.getPausedCount('purchase');
    const parts: string[] = [];
    if (salePaused) parts.push(`${salePaused} sale${salePaused > 1 ? 's' : ''} paused`);
    if (purchasePaused) parts.push(`${purchasePaused} purchase${purchasePaused > 1 ? 's' : ''} paused`);
    if (!parts.length) return null;
    return `${parts.join(' · ')} · Alt+P to resume`;
  }

  /** Summary of the other transaction page draft (for Alt+P resume hint). */
  getOppositeDraftHint(currentKind: TxnHoldKind): string | null {
    const other: TxnHoldKind = currentKind === 'sale' ? 'purchase' : 'sale';
    const paused = this.getPausedCount(other);
    const active = this.hasActiveDraft(other);
    if (!paused && !active) return null;
    const label = other === 'purchase' ? 'Purchase' : 'Sale';
    if (paused && active) {
      return `${label}: ${paused} paused + 1 in progress · Alt+P`;
    }
    if (paused) {
      return `${label}: ${paused} paused · Alt+P to switch`;
    }
    const d = this.getActiveDraft(other)!;
    return `${label} in progress · ${d.lineCount} item(s) · Alt+P`;
  }

  private materializeDraft(
    draft: Omit<TxnHoldDraft, 'id' | 'heldAt'> & Partial<Pick<TxnHoldDraft, 'id' | 'heldAt'>>
  ): TxnHoldDraft {
    const cloned = this.cloneDraft(draft as TxnHoldDraft);
    return {
      ...cloned,
      id: draft.id ?? cloned.id ?? this.newDraftId(),
      heldAt: draft.heldAt ?? cloned.heldAt ?? new Date().toISOString()
    };
  }

  private cloneDraft<T extends TxnHoldDraft>(draft: T): T {
    return JSON.parse(JSON.stringify(draft)) as T;
  }

  private newDraftId(): string {
    // Ensure uniqueness even when pausing/resuming rapidly.
    const uuid = (globalThis as any)?.crypto?.randomUUID?.();
    if (uuid) return `hold_${uuid}`;
    return `hold_${Date.now()}_${Math.random().toString(36).slice(2, 10)}_${Math.random().toString(36).slice(2, 10)}`;
  }

  private findPausedIndex<TForm = Record<string, unknown>>(
    paused: TxnHoldDraft[],
    draftRef: string | TxnHoldDraft<TForm>
  ): number {
    if (typeof draftRef === 'string') {
      const id = draftRef.trim();
      if (!id) return -1;
      const byId = paused.findIndex(d => String(d.id) === id);
      if (byId >= 0) return byId;
      return -1;
    }

    const byId = draftRef.id ? paused.findIndex(d => String(d.id) === String(draftRef.id)) : -1;
    if (byId >= 0) return byId;

    return paused.findIndex(
      d =>
        d.heldAt === draftRef.heldAt &&
        d.partyName === draftRef.partyName &&
        d.lineCount === draftRef.lineCount &&
        d.grandTotal === draftRef.grandTotal
    );
  }

  private dedupePaused(paused: TxnHoldDraft[]): TxnHoldDraft[] {
    const seen = new Set<string>();
    return paused.filter(d => {
      const key = d.id ? String(d.id) : `${d.heldAt}|${d.partyName}|${d.lineCount}|${d.grandTotal}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  private readStore(kind: TxnHoldKind): TxnHoldStore {
    try {
      const raw = localStorage.getItem(this.storeKey(kind));
      if (raw) {
        const parsed = JSON.parse(raw) as TxnHoldStore;
        if (parsed && Array.isArray(parsed.paused)) {
          let changed = false;
          const pausedWithMissingFixed = parsed.paused
            .filter(d => d.kind === kind)
            .map(d => {
              if (!d.id) {
                changed = true;
                return { ...d, id: this.newDraftId() };
              }
              return d;
            });

          // Detect duplicate ids in storage and re-id everything after the first occurrence.
          const seenIds = new Set<string>();
          const paused = pausedWithMissingFixed.map(d => {
            const id = d.id ? String(d.id) : '';
            if (!id) {
              changed = true;
              const newId = this.newDraftId();
              seenIds.add(newId);
              return { ...d, id: newId };
            }
            if (seenIds.has(id)) {
              changed = true;
              const newId = this.newDraftId();
              seenIds.add(newId);
              return { ...d, id: newId };
            }
            seenIds.add(id);
            return d;
          });
          const current =
            parsed.current?.kind === kind
              ? !parsed.current.id
                ? ((changed = true), { ...parsed.current, id: this.newDraftId() })
                : parsed.current
              : null;
          const store: TxnHoldStore = { current, paused };
          if (changed) {
            this.writeStore(kind, store);
            this.changed$.next();
          }
          return store;
        }
      }
    } catch {
      /* fall through to migration */
    }

    return this.migrateLegacyStore(kind);
  }

  private migrateLegacyStore(kind: TxnHoldKind): TxnHoldStore {
    try {
      const legacyRaw = localStorage.getItem(this.legacyActiveKey(kind));
      if (legacyRaw) {
        const legacy = JSON.parse(legacyRaw) as TxnHoldDraft;
        localStorage.removeItem(this.legacyActiveKey(kind));
        if (legacy?.kind === kind && legacy.lineCount > 0) {
          const store: TxnHoldStore = {
            current: null,
            paused: [{ ...legacy, id: legacy.id || this.newDraftId() }]
          };
          this.writeStore(kind, store);
          return store;
        }
      }
    } catch {
      /* ignore */
    }
    return { current: null, paused: [] };
  }

  private writeStore(kind: TxnHoldKind, store: TxnHoldStore): void {
    localStorage.setItem(this.storeKey(kind), JSON.stringify(store));
  }

  private storeKey(kind: TxnHoldKind): string {
    const userId = this.auth.currentUser()?.userId ?? 0;
    return `${this.storagePrefix}_v2_${kind}_${userId}`;
  }

  private legacyActiveKey(kind: TxnHoldKind): string {
    const userId = this.auth.currentUser()?.userId ?? 0;
    return `${this.storagePrefix}_active_${kind}_${userId}`;
  }
}
