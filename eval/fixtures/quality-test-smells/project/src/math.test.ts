import { add } from './math';

describe('add', () => {
  it.only('adds two numbers', () => {
    expect(add(1, 2)).toBe(3);
  });

  it.skip('handles negative numbers', () => {
    expect(add(-1, -2)).toBe(-3);
  });

  it('does not throw', () => {
    add(1, 1);
  });
});
