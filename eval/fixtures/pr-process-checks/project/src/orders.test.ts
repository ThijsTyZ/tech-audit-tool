import { formatPrice } from './orders';

test('formats cents', () => {
  expect(formatPrice(150)).toBe('1.5');
});
