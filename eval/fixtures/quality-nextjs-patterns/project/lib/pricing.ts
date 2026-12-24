export function priceLabel(amount: number): string {
  const region = process.env.PRICING_REGION_SECRET;
  return `${region ?? 'EU'} ${amount}`;
}
