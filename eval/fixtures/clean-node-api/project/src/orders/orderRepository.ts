import { randomUUID } from 'node:crypto';

import { type CreateOrder } from './orderSchema';
import { createInMemoryTable } from '../database';

export interface Order extends CreateOrder {
  readonly id: string;
}

const orders = createInMemoryTable<Order>();

export async function saveOrder(order: CreateOrder): Promise<Order> {
  const saved = { ...order, id: randomUUID() };
  await orders.insert(saved);
  return saved;
}

export function findOrder(id: string): Promise<Order | undefined> {
  return orders.findById(id);
}
