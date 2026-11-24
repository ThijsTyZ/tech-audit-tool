export interface Money {
  readonly amountInCents: number;
  readonly currency: string;
}

export function addMoney(left: Money, right: Money): Money {
  if (left.currency !== right.currency) {
    throw new RangeError(`Cannot add ${left.currency} to ${right.currency}`);
  }
  return { amountInCents: left.amountInCents + right.amountInCents, currency: left.currency };
}

/** Splits an amount into `parts` shares that differ by at most one cent and sum to the total. */
export function splitEvenly(money: Money, parts: number): ReadonlyArray<Money> {
  if (!Number.isInteger(parts) || parts < 1) {
    throw new RangeError('parts must be a positive integer');
  }
  const share = Math.floor(money.amountInCents / parts);
  const remainder = money.amountInCents - share * parts;
  return Array.from({ length: parts }, (_, index) => ({
    amountInCents: share + (index < remainder ? 1 : 0),
    currency: money.currency,
  }));
}
