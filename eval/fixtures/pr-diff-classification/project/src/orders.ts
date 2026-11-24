export function total(prices: ReadonlyArray<number>): number {
  // TODO: apply discounts
  return prices.reduce((sum, price) => sum + price, 0);
}

export function parseOrder(raw: string): unknown {
  // FIXME: validate the payload before parsing
  try {
    return JSON.parse(raw);
  } catch (error) {}
  return undefined;
}
