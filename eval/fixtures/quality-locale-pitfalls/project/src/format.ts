import { format } from 'date-fns';

export function priceLabel(price: number): string {
  return '€' + price;
}

export function amountLabel(amount: number): string {
  return amount.toFixed(2);
}

export function dateLabel(date: Date): string {
  return `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()}`;
}

export function invoiceDate(date: Date): string {
  return format(date, 'MM/dd/yyyy');
}

export function withSeparators(value: number): string {
  return value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
