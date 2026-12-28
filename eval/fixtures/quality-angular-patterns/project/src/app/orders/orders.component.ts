import { Component, OnInit } from '@angular/core';
import { timer } from 'rxjs';

import { OrderService } from './order.service';

@Component({
  selector: 'app-orders',
  templateUrl: './orders.component.html',
})
export class OrdersComponent implements OnInit {
  public orders: Array<{ id: string; total: number }> = [];

  public constructor(private readonly orderService: OrderService) {}

  public ngOnInit(): void {
    timer(0, 5000).subscribe(() => this.refresh());
  }

  public totalOf(order: { total: number }): string {
    return order.total.toFixed(2);
  }

  public refresh(): void {
    this.orders = this.orderService.load();
  }
}
