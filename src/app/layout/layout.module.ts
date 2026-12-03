import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { MainLayoutComponent } from './main-layout/main-layout.component';
import { PageFormKeyboardDirective } from '../shared/directives/page-form-keyboard.directive';

@NgModule({
  declarations: [MainLayoutComponent],
  imports: [CommonModule, FormsModule, RouterModule, PageFormKeyboardDirective],
  exports: [MainLayoutComponent]
})
export class LayoutModule {}
