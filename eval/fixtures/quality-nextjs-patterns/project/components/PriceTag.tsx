'use client';
import { priceLabel } from '../lib/pricing';
import { placeOrder } from '../lib/orders';

export function PriceTag({ amount }: { amount: number }) {
  return <span onClick={() => placeOrder(amount)}>{priceLabel(amount)}</span>;
}
