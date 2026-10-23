import { addMoney } from './money';

describe('addMoney', () => {
  it('adds amounts in the same currency', () => {
    const total = addMoney(
      { amountInCents: 100, currency: 'EUR' },
      { amountInCents: 250, currency: 'EUR' },
    );
    expect(total).toEqual({ amountInCents: 350, currency: 'EUR' });
  });

  it('rejects mixed currencies', () => {
    expect(() =>
      addMoney({ amountInCents: 1, currency: 'EUR' }, { amountInCents: 1, currency: 'USD' }),
    ).toThrow('different currencies');
  });
});
