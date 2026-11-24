export function total(prices: ReadonlyArray<number>): number {
  // TODO: apply discounts
  return prices.reduce((sum, price) => sum + price, 0);
}

export function evaluateDiscount(expression: string): unknown {
  return eval(expression);
}
