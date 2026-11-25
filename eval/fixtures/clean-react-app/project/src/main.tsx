import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import './i18n';
import { ProductList } from './components/ProductList';

const container = document.querySelector('#root');
if (container !== null) {
  createRoot(container).render(
    <StrictMode>
      <ProductList baseUrl={import.meta.env.VITE_API_URL} onAdd={addToCart} />
    </StrictMode>,
  );
}

function addToCart(productId: string): void {
  document.dispatchEvent(new CustomEvent('cart:add', { detail: productId }));
}
