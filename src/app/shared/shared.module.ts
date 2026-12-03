import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormsModule } from '@angular/forms';
import { AppDatePipe } from './pipes/app-date.pipe';
import { DisplayEmptyPipe } from './pipes/display-empty.pipe';
import { SaveShortcutDirective } from './directives/save-shortcut.directive';
import { PageNewShortcutDirective } from './directives/page-new-shortcut.directive';
import { BusyDirective } from './directives/busy.directive';
import { PlainNumberInputDirective } from './directives/plain-number-input.directive';
import { MoneyInputDirective } from './directives/money-input.directive';
import { PageFormKeyboardDirective } from './directives/page-form-keyboard.directive';
import { SearchableSelectComponent } from './components/searchable-select/searchable-select.component';
import { ListPaginationComponent } from './components/list-pagination/list-pagination.component';
import { MaskedProfitComponent } from './components/masked-profit/masked-profit.component';
import { ActionIconButtonComponent } from './components/action-icon-button/action-icon-button.component';
import { UiAlertComponent } from './components/ui-alert/ui-alert.component';
import { DatePickerComponent } from './components/date-picker/date-picker.component';
import { ReportHeaderComponent } from './components/report-header/report-header.component';
import { ReportFiltersComponent } from './components/report-filters/report-filters.component';
import { ReportSummaryComponent } from './components/report-summary/report-summary.component';
import { ReportStatusBadgeComponent } from './components/report-status-badge/report-status-badge.component';

@NgModule({
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    AppDatePipe,
    DisplayEmptyPipe,
    SaveShortcutDirective,
    PageNewShortcutDirective,
    BusyDirective,
    PlainNumberInputDirective,
    MoneyInputDirective,
    PageFormKeyboardDirective,
    SearchableSelectComponent,
    ListPaginationComponent,
    MaskedProfitComponent,
    ActionIconButtonComponent,
    UiAlertComponent,
    DatePickerComponent,
    ReportHeaderComponent,
    ReportFiltersComponent,
    ReportSummaryComponent,
    ReportStatusBadgeComponent
  ],
  exports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    AppDatePipe,
    DisplayEmptyPipe,
    SaveShortcutDirective,
    PageNewShortcutDirective,
    BusyDirective,
    PlainNumberInputDirective,
    MoneyInputDirective,
    PageFormKeyboardDirective,
    SearchableSelectComponent,
    ListPaginationComponent,
    MaskedProfitComponent,
    ActionIconButtonComponent,
    UiAlertComponent,
    DatePickerComponent,
    ReportHeaderComponent,
    ReportFiltersComponent,
    ReportSummaryComponent,
    ReportStatusBadgeComponent
  ]
})
export class SharedModule {}
