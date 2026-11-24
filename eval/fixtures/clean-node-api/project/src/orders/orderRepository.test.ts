import { describe, expect, it } from 'vitest';

import { findOrder, saveOrder } from './orderRepository';

describe('orderRepository', () => {
  it('finds a saved order by its id', async () => {
    const saved = await saveOrder({ customerId: '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed', quantity: 2 });

    await expect(findOrder(saved.id)).resolves.toEqual(saved);
  });

  it('returns undefined for an unknown id', async () => {
    await expect(findOrder('00000000-0000-0000-0000-000000000000')).resolves.toBeUndefined();
  });
});
