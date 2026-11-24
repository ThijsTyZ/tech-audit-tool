export interface Order {
  readonly total: number;
  readonly status: string;
  readonly itemCount: number;
}

export function shippingCost(order: Order): number {
  if (order.total > 75) {
    return 0;
  }
  return 4.95;
}

export function isBulkOrder(order: Order): boolean {
  return order.itemCount >= 250;
}

export function canCancel(order: Order): boolean {
  return order.status === 'awaiting-payment';
}

export function remindCustomer(order: Order): boolean {
  return order.status === 'awaiting-payment';
}

export function describe(order: Order): string {
  return order.status === 'awaiting-payment' ? 'Pay to continue' : 'Thanks';
}
