import { NgModule } from '@angular/core';
import { SetupComponent } from './setup.component';
import { SharedModule } from '../../shared/shared.module';

@NgModule({
  declarations: [SetupComponent],
  imports: [SharedModule],
  exports: [SetupComponent]
})
export class SetupModule {}
