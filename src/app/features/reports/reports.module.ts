import { NgModule } from '@angular/core';
import { RouterModule } from '@angular/router';
import { ReportsCatalogComponent } from './reports-catalog/reports-catalog.component';
import { ReportsHubComponent } from './reports-hub/reports-hub.component';
import { LedgersComponent } from './ledgers/ledgers.component';
import { CashBankComponent } from './cash-bank/cash-bank.component';
import { SharedModule } from '../../shared/shared.module';

@NgModule({
  declarations: [ReportsCatalogComponent, ReportsHubComponent, LedgersComponent, CashBankComponent],
  imports: [SharedModule, RouterModule],
  exports: [ReportsCatalogComponent, ReportsHubComponent, LedgersComponent, CashBankComponent]
})
export class ReportsModule {}
