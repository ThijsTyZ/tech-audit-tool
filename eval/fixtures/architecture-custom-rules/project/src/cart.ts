export function cartTotal(prices: ReadonlyArray<number>): number {
  return prices.reduce((sum, price) => sum + price, 0);
}
