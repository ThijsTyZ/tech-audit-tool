const freeShippingThreshold = 75;
const flatShippingRate = 4.95;
const awaitingPayment = 'awaiting-payment';

export function shippingCost(total: number): number {
  return total > freeShippingThreshold ? 0 : flatShippingRate;
}

export function canCancel(status: string): boolean {
  return status === awaitingPayment;
}

export function percentage(part: number, whole: number): number {
  return whole === 0 ? 0 : (part / whole) * 100;
}
