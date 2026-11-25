import { database } from './database';

export async function allOrders(): Promise<ReadonlyArray<unknown>> {
  return database.query('SELECT * FROM orders');
}

export async function orderTotals(): Promise<ReadonlyArray<unknown>> {
  return database.query('SELECT id, total FROM orders');
}
