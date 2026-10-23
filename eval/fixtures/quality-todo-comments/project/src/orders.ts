export function orderTotal(prices: ReadonlyArray<number>): number {
  // TODO: apply discounts before summing
  return prices.reduce((sum, price) => sum + price, 0);
}

export function shippingCost(weight: number): number {
  // FIXME: rates are wrong for international parcels
  return weight * 2;
}

export function taxRate(): number {
  // HACK: hard-coded until the tax service exists
  return 0.21;
}
