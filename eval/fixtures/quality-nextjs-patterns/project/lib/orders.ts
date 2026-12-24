'use server';
import { appendFileSync } from 'node:fs';

export async function placeOrder(amount: number): Promise<void> {
  appendFileSync('orders.log', String(amount));
}
