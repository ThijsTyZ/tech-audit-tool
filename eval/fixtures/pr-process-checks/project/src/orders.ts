export function total(prices: ReadonlyArray<number>): number {
  return prices.reduce((sum, price) => sum + price, 0);
}

export function formatPrice(cents: number): string {
  return (cents / 100).toString();
}
