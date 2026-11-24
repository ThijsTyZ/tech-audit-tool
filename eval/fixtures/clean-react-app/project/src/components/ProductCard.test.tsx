import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ProductCard } from './ProductCard';

describe('ProductCard', () => {
  it('adds the product when the button is pressed', () => {
    const onAdd = vi.fn();
    render(<ProductCard product={{ id: 'p1', name: 'Lamp', imageUrl: '/images/lamp.webp' }} onAdd={onAdd} />);

    fireEvent.click(screen.getByRole('button'));

    expect(onAdd).toHaveBeenCalledWith('p1');
  });
});
