import { useEffect, useState } from 'react';

import { type Product, fetchProducts } from '../services/productApi';

export function useProducts(baseUrl: string): ReadonlyArray<Product> {
  const [products, setProducts] = useState<ReadonlyArray<Product>>([]);
  useEffect(() => {
    fetchProducts(baseUrl).then(setProducts, () => setProducts([]));
  }, [baseUrl]);
  return products;
}
