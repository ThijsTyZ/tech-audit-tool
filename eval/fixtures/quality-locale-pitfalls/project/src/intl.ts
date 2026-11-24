const euroFormat = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'EUR' });
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const numberFormat = new Intl.NumberFormat();

export function priceLabel(price: number): string {
  return euroFormat.format(price);
}

export function dateLabel(date: Date): string {
  return dateFormat.format(date);
}

export function withSeparators(value: number): string {
  return numberFormat.format(value);
}

export function minutesSinceMidnight(date: Date): number {
  return date.getHours() * 60 + date.getMinutes();
}
