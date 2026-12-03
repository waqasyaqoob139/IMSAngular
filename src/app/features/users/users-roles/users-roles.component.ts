import { Component, OnDestroy, OnInit } from '@angular/core';
import { SearchableSelectOption } from '../../../shared/components/searchable-select/searchable-select.models';
import { FormBuilder, Validators } from '@angular/forms';
import { Subscription, finalize } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { AuthService } from '../../../core/services/auth.service';
import { UiDialogService } from '../../../core/services/ui-dialog.service';
import { PaginatedList, getApiErrorMessage } from '../../../core/models/api.models';
import {
  PERMISSIONS,
  PERMISSION_GROUP_CONFIG,
  PERMISSION_GROUP_HINTS,
  PERMISSION_MENU_ORDER,
  collapseDisplayPermissionCodes,
  getFullAccessParent,
  isGroupedChildCode,
  normalizeGroupedPermissionsForEdit,
  stripGroupedChildrenWhenFullAccess
} from '../../../core/models/permissions';
import { ListPagination } from '../../../core/utils/list-pagination';

interface AppUser {
  userId: number;
  username: string;
  fullName: string;
  email?: string;
  phone?: string;
  roleId: number;
  roleName: string;
  isActive: boolean;
  isSuperUser: boolean;
  lastLoginOn?: string;
  extraPermissionCodes?: string[];
  deniedPermissionCodes?: string[];
}

interface AppRole {
  roleId: number;
  roleName: string;
  description?: string;
  isSystem: boolean;
  permissionCodes: string[];
}

interface PermissionItem {
  permissionId: number;
  permissionCode: string;
  displayName: string;
  category: string;
  sortOrder: number;
}

interface PermissionGroupView {
  category: string;
  hint?: string;
  items: PermissionItem[];
}

type UsersRolesView = 'users-list' | 'user-form' | 'roles-list' | 'role-form';

@Component({
  selector: 'app-users-roles',
  templateUrl: './users-roles.component.html',
  styleUrl: './users-roles.component.scss',
  standalone: false
})
export class UsersRolesComponent implements OnInit, OnDestroy {
  view: UsersRolesView = 'users-list';
  users: AppUser[] = [];
  userPagination = new ListPagination();
  roles: AppRole[] = [];
  permissions: PermissionItem[] = [];
  permissionGroups: PermissionGroupView[] = [];
  loading = false;
  saving = false;
  message = '';
  errorMessage = '';

  editingUserId: number | null = null;
  editingSuperUserSelf = false;
  userForm;
  /** Checked pages for this user (role baseline + custom adds/removes). */
  selectedUserPermissions = new Set<string>();
  private roleIdSub?: Subscription;

  editingRoleId: number | null = null;
  roleForm;
  selectedPermissions = new Set<string>();

  get roleSelectOptions(): SearchableSelectOption[] {
    return this.roles.map(r => ({ value: r.roleId, label: r.roleName }));
  }

  constructor(
    private api: ApiService,
    private auth: AuthService,
    private fb: FormBuilder,
    private dialogs: UiDialogService
  ) {
    this.userForm = this.fb.group({
      username: ['', Validators.required],
      fullName: ['', Validators.required],
      email: [''],
      phone: [''],
      roleId: [null as number | null, Validators.required],
      password: [''],
      isActive: [true]
    });

    this.roleForm = this.fb.group({
      roleName: ['', Validators.required],
      description: ['']
    });
  }

  ngOnInit(): void {
    this.roleIdSub = this.userForm.get('roleId')!.valueChanges.subscribe(roleId => {
      if (this.view !== 'user-form' || this.editingSuperUserSelf) return;
      this.applyRolePagesToUserSelection(roleId);
    });
    this.loadAll();
  }

  ngOnDestroy(): void {
    this.roleIdSub?.unsubscribe();
  }

  get userFormTitle(): string {
    return this.editingUserId ? 'Edit User' : 'Add User';
  }

  get roleFormTitle(): string {
    return this.editingRoleId ? 'Edit Role & Permissions' : 'Add Role';
  }

  switchToUsers(): void {
    if (this.saving) return;
    this.view = 'users-list';
    this.errorMessage = '';
  }

  switchToRoles(): void {
    if (this.saving) return;
    this.view = 'roles-list';
    this.errorMessage = '';
  }

  onPageChange(page: number): void {
    this.userPagination.pageNumber = page;
    this.loadUsers();
  }

  onPageSizeChange(size: number): void {
    this.userPagination.pageSize = size;
    this.userPagination.reset();
    this.loadUsers();
  }

  loadAll(): void {
    this.loading = true;
    this.errorMessage = '';
    this.loadUsers();
    this.api.get<AppRole[]>('/roles').subscribe({
      next: res => (this.roles = res.data ?? []),
      error: () => (this.errorMessage = 'Failed to load roles.')
    });
    this.api
      .get<PermissionItem[]>('/roles/permissions')
      .pipe(finalize(() => (this.loading = false)))
      .subscribe({
        next: res => {
          this.permissions = res.data ?? [];
          this.rebuildPermissionGroups();
        },
        error: () => (this.errorMessage = 'Failed to load permissions.')
      });
  }

  private loadUsers(): void {
    this.api.get<PaginatedList<AppUser>>('/users', this.userPagination.queryParams()).subscribe({
      next: res => {
        this.users = res.data?.items ?? [];
        this.userPagination.applyResponse(res.data);
      },
      error: () => (this.errorMessage = 'Failed to load users.')
    });
  }

  private rebuildPermissionGroups(): void {
    const map = new Map<string, PermissionItem[]>();
    for (const p of this.permissions) {
      const list = map.get(p.category) ?? [];
      list.push(p);
      map.set(p.category, list);
    }

    this.permissionGroups = PERMISSION_MENU_ORDER.filter(category => map.has(category)).map(category => ({
      category,
      hint: PERMISSION_GROUP_HINTS[category],
      items: (map.get(category) ?? []).sort((a, b) => a.sortOrder - b.sortOrder)
    }));
  }

  permissionLabel(code: string): string {
    return this.permissions.find(p => p.permissionCode === code)?.displayName ?? code;
  }

  displayPermissionCodes(codes: string[]): string[] {
    return collapseDisplayPermissionCodes(codes);
  }

  trackPermissionGroup(_index: number, group: PermissionGroupView): string {
    return group.category;
  }

  trackPermissionItem(_index: number, item: PermissionItem): string {
    return item.permissionCode;
  }

  hasFullGroupAccess(fullAccessCode: string, target: Set<string> = this.selectedPermissions): boolean {
    return target.has(fullAccessCode);
  }

  isPermissionChecked(code: string, target: Set<string> = this.selectedPermissions): boolean {
    const parent = getFullAccessParent(code);
    if (parent && target.has(parent)) {
      return true;
    }
    return target.has(code);
  }

  isPermissionDisabled(code: string, target: Set<string> = this.selectedPermissions): boolean {
    const parent = getFullAccessParent(code);
    return !!parent && target.has(parent);
  }

  onPermissionToggle(code: string, event: Event, target: Set<string> = this.selectedPermissions): void {
    event.preventDefault();
    event.stopPropagation();
    this.togglePermission(code, !this.isPermissionChecked(code, target), target);
  }

  onCategoryToggle(group: PermissionGroupView, event: Event, target: Set<string> = this.selectedPermissions): void {
    event.preventDefault();
    event.stopPropagation();
    this.toggleCategory(group, !this.isCategoryFullySelected(group, target), target);
  }

  onCardClick(code: string, event: Event, target: Set<string> = this.selectedPermissions): void {
    if ((event.target as HTMLElement).tagName === 'INPUT') return;
    if (this.isPermissionDisabled(code, target)) return;
    this.togglePermission(code, !this.isPermissionChecked(code, target), target);
  }

  get currentUserId(): number | null {
    return this.auth.currentUser()?.userId ?? null;
  }

  canEditUser(user: AppUser): boolean {
    return !user.isSuperUser || user.userId === this.currentUserId;
  }

  canDeleteUser(user: AppUser): boolean {
    return !user.isSuperUser;
  }

  openCreateUser(): void {
    this.editingUserId = null;
    this.editingSuperUserSelf = false;
    this.view = 'user-form';
    this.errorMessage = '';
    const roleId = this.roles[0]?.roleId ?? null;
    this.userForm.reset({ isActive: true, roleId }, { emitEvent: false });
    this.applyRolePagesToUserSelection(roleId);
    this.userForm.get('username')?.enable({ emitEvent: false });
    this.userForm.get('roleId')?.enable({ emitEvent: false });
    this.userForm.get('isActive')?.enable({ emitEvent: false });
    this.userForm.get('password')?.setValidators([Validators.required, Validators.minLength(6)]);
    this.userForm.get('password')?.updateValueAndValidity();
  }

  openEditUser(user: AppUser): void {
    if (!this.canEditUser(user)) {
      this.errorMessage = 'The owner account can only be edited by signing in as that account.';
      return;
    }

    this.editingUserId = user.userId;
    this.editingSuperUserSelf = user.isSuperUser && user.userId === this.currentUserId;
    this.view = 'user-form';
    this.errorMessage = '';
    this.selectedUserPermissions = normalizeGroupedPermissionsForEdit(this.effectivePermissionCodes(user));
    this.userForm.patchValue({
      username: user.username,
      fullName: user.fullName,
      email: user.email ?? '',
      phone: user.phone ?? '',
      roleId: user.roleId,
      password: '',
      isActive: user.isActive
    }, { emitEvent: false });
    this.userForm.get('password')?.clearValidators();
    this.userForm.get('password')?.setValidators([Validators.minLength(6)]);
    this.userForm.get('password')?.updateValueAndValidity();

    if (this.editingSuperUserSelf) {
      this.userForm.get('username')?.disable({ emitEvent: false });
      this.userForm.get('roleId')?.disable({ emitEvent: false });
      this.userForm.get('isActive')?.disable({ emitEvent: false });
    } else {
      this.userForm.get('username')?.enable({ emitEvent: false });
      this.userForm.get('roleId')?.enable({ emitEvent: false });
      this.userForm.get('isActive')?.enable({ emitEvent: false });
    }
  }

  cancelUserForm(): void {
    if (this.saving) return;
    this.view = 'users-list';
    this.editingUserId = null;
    this.editingSuperUserSelf = false;
    this.selectedUserPermissions = new Set();
    this.userForm.get('username')?.enable({ emitEvent: false });
    this.userForm.get('roleId')?.enable({ emitEvent: false });
    this.userForm.get('isActive')?.enable({ emitEvent: false });
    this.errorMessage = '';
  }

  saveUser(): void {
    if (this.userForm.invalid) {
      this.userForm.markAllAsTouched();
      return;
    }
    if (!this.editingSuperUserSelf && this.selectedUserPermissions.size === 0) {
      this.errorMessage = 'Select at least one page for this user.';
      return;
    }
    const v = this.userForm.getRawValue();
    const body = {
      username: v.username,
      fullName: v.fullName,
      email: v.email || null,
      phone: v.phone || null,
      roleId: v.roleId,
      password: v.password || null,
      isActive: v.isActive,
      permissionCodes: this.editingSuperUserSelf
        ? undefined
        : stripGroupedChildrenWhenFullAccess(Array.from(this.selectedUserPermissions))
    };
    this.saving = true;
    this.message = '';
    this.errorMessage = '';
    const req = this.editingUserId
      ? this.api.put(`/users/${this.editingUserId}`, { userId: this.editingUserId, ...body })
      : this.api.post('/users', body);
    req.pipe(finalize(() => (this.saving = false))).subscribe({
      next: () => {
        this.loadAll();
        this.openCreateUser();
        this.message = 'User saved. Page changes apply after the user logs in again.';
      },
      error: err => (this.errorMessage = getApiErrorMessage(err, 'Save failed.'))
    });
  }

  /** Effective pages = (role pages − denied) + extras. */
  private effectivePermissionCodes(user: AppUser): string[] {
    const roleCodes = this.roles.find(r => r.roleId === user.roleId)?.permissionCodes ?? [];
    const denied = new Set(user.deniedPermissionCodes ?? []);
    const extras = user.extraPermissionCodes ?? [];
    return [...new Set([...roleCodes.filter(c => !denied.has(c)), ...extras])];
  }

  private applyRolePagesToUserSelection(roleId: number | null): void {
    const roleCodes = this.roles.find(r => r.roleId === roleId)?.permissionCodes ?? [];
    this.selectedUserPermissions = normalizeGroupedPermissionsForEdit(roleCodes);
  }

  async deleteUser(user: AppUser): Promise<void> {
    if (!(await this.dialogs.confirm(
      `Remove user "${user.fullName}"? They will no longer be able to sign in.`,
      { title: 'Delete User', severity: 'danger', confirmLabel: 'Delete' }
    ))) return;
    this.api.delete(`/users/${user.userId}`).subscribe({
      next: () => {
        this.message = 'User removed.';
        this.loadAll();
      },
      error: err => (this.errorMessage = getApiErrorMessage(err, 'Delete failed.'))
    });
  }

  openCreateRole(): void {
    this.editingRoleId = null;
    this.view = 'role-form';
    this.errorMessage = '';
    this.roleForm.reset({ roleName: '', description: '' });
    this.roleForm.get('roleName')?.enable({ emitEvent: false });
    this.selectedPermissions = new Set([PERMISSIONS.dashboard]);
  }

  openEditRole(role: AppRole): void {
    this.editingRoleId = role.roleId;
    this.view = 'role-form';
    this.errorMessage = '';
    this.roleForm.patchValue({ roleName: role.roleName, description: role.description ?? '' });
    this.selectedPermissions = normalizeGroupedPermissionsForEdit(role.permissionCodes);
    if (role.isSystem) {
      this.roleForm.get('roleName')?.disable({ emitEvent: false });
    } else {
      this.roleForm.get('roleName')?.enable({ emitEvent: false });
    }
  }

  cancelRoleForm(): void {
    if (this.saving) return;
    this.view = 'roles-list';
    this.editingRoleId = null;
    this.roleForm.get('roleName')?.enable({ emitEvent: false });
    this.errorMessage = '';
  }

  togglePermission(code: string, checked: boolean, target: Set<string> = this.selectedPermissions): void {
    const group = PERMISSION_GROUP_CONFIG.find(g => g.fullAccessCode === code);
    if (group) {
      if (checked) {
        target.add(code);
        for (const child of group.childCodes) {
          target.delete(child);
        }
      } else {
        target.delete(code);
      }
      return;
    }

    if (isGroupedChildCode(code) && this.hasFullGroupAccess(getFullAccessParent(code)!, target)) {
      return;
    }

    if (checked) target.add(code);
    else target.delete(code);
  }

  toggleCategory(group: PermissionGroupView, checked: boolean, target: Set<string> = this.selectedPermissions): void {
    for (const p of group.items) {
      this.togglePermission(p.permissionCode, checked, target);
    }
  }

  isCategoryFullySelected(group: PermissionGroupView, target: Set<string> = this.selectedPermissions): boolean {
    return group.items.every(p => this.isPermissionChecked(p.permissionCode, target));
  }

  saveRole(): void {
    if (this.roleForm.invalid || this.selectedPermissions.size === 0) {
      this.roleForm.markAllAsTouched();
      if (this.selectedPermissions.size === 0) this.errorMessage = 'Select at least one permission.';
      return;
    }
    const v = this.roleForm.getRawValue();
    const body = {
      roleName: v.roleName,
      description: v.description || null,
      permissionCodes: stripGroupedChildrenWhenFullAccess(Array.from(this.selectedPermissions))
    };
    this.saving = true;
    this.message = '';
    this.errorMessage = '';
    const req = this.editingRoleId
      ? this.api.put(`/roles/${this.editingRoleId}`, { roleId: this.editingRoleId, ...body })
      : this.api.post('/roles', body);
    req.pipe(finalize(() => (this.saving = false))).subscribe({
      next: () => {
        this.loadAll();
        this.openCreateRole();
        this.message = 'Role saved. Affected users must log in again for changes to apply.';
      },
      error: err => (this.errorMessage = getApiErrorMessage(err, 'Save failed.'))
    });
  }

  async deleteRole(role: AppRole): Promise<void> {
    if (role.isSystem) return;
    if (!(await this.dialogs.confirm(`Delete role "${role.roleName}"?`, {
      title: 'Delete Role',
      severity: 'danger',
      confirmLabel: 'Delete'
    }))) return;
    this.api.delete(`/roles/${role.roleId}`).subscribe({
      next: () => {
        this.message = 'Role deleted.';
        this.loadAll();
      },
      error: err => (this.errorMessage = getApiErrorMessage(err, 'Delete failed.'))
    });
  }
}
