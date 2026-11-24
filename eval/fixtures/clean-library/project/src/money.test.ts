import { describe, expect, it } from 'vitest';

import { addMoney, splitEvenly } from './money';

describe('addMoney', () => {
  it('adds amounts in the same currency', () => {
    expect(addMoney({ amountInCents: 150, currency: 'EUR' }, { amountInCents: 250, currency: 'EUR' })).toEqual({
      amountInCents: 400,
      currency: 'EUR',
    });
  });

  it('rejects amounts in different currencies', () => {
    expect(() => addMoney({ amountInCents: 1, currency: 'EUR' }, { amountInCents: 1, currency: 'USD' })).toThrow(RangeError);
  });
});

describe('splitEvenly', () => {
  it('spreads the remainder over the first shares', () => {
    const shares = splitEvenly({ amountInCents: 100, currency: 'EUR' }, 3);
    expect(shares.map((share) => share.amountInCents)).toEqual([34, 33, 33]);
  });
});
