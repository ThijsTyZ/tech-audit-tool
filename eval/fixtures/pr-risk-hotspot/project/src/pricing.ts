export interface Line {
  readonly price: number;
  readonly quantity: number;
  readonly category: string;
  readonly isMember: boolean;
}

export function linePrice(line: Line, country: string): number {
  let price = line.price * line.quantity;
  if (line.isMember) {
    price = line.quantity > 10 ? price * 0.85 : price * 0.9;
  } else if (line.quantity > 20) {
    price *= 0.95;
  }
  switch (line.category) {
    case 'food': {
      price *= country === 'NL' ? 1.09 : 1.07;
      break;
    }
    case 'books': {
      price *= country === 'NL' ? 1.09 : country === 'DE' ? 1.07 : 1.05;
      break;
    }
    default: {
      price *= country === 'NL' ? 1.21 : country === 'DE' ? 1.19 : 1.2;
    }
  }
  if (price > 1000 && !line.isMember) {
    price -= 25;
  } else if (price > 500 && line.isMember) {
    price -= 10;
  }
  return Math.round(price * 100) / 100;
}
