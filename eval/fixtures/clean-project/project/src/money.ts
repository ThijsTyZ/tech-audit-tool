export interface Money {
  readonly amountInCents: number;
  readonly currency: string;
}

export function addMoney(left: Money, right: Money): Money {
  if (left.currency !== right.currency) {
    throw new Error('Cannot add amounts in different currencies');
  }
  return { amountInCents: left.amountInCents + right.amountInCents, currency: left.currency };
}

export async function fetchRate(baseUrl: string, currency: string): Promise<number> {
  const response = await fetch(`${baseUrl}/rates/${currency}`);
  if (!response.ok) {
    throw new Error(`Rate lookup failed with status ${response.status.toString()}`);
  }
  const body: unknown = await response.json();
  return typeof body === 'number' ? body : Number.NaN;
}
