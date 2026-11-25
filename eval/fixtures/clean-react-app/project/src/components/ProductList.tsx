import { useTranslation } from 'react-i18next';

import { ProductCard } from './ProductCard';
import { useProducts } from '../hooks/useProducts';

export interface ProductListProps {
  readonly baseUrl: string;
  readonly onAdd: (productId: string) => void;
}

export function ProductList({ baseUrl, onAdd }: ProductListProps): JSX.Element {
  const { t } = useTranslation();
  const products = useProducts(baseUrl);
  return (
    <section className="product-list">
      <h2>{t('products.title')}</h2>
      {products.length === 0 ? <p>{t('products.empty')}</p> : null}
      {products.map((product) => (
        <ProductCard key={product.id} product={product} onAdd={onAdd} />
      ))}
    </section>
  );
}
