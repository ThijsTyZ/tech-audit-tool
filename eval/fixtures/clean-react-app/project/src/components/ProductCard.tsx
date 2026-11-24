import { useTranslation } from 'react-i18next';

import { type Product } from '../services/productApi';

export interface ProductCardProps {
  readonly product: Product;
  readonly onAdd: (productId: string) => void;
}

export function ProductCard({ product, onAdd }: ProductCardProps): JSX.Element {
  const { t } = useTranslation();
  const handleAdd = (): void => onAdd(product.id);
  return (
    <article className="product-card">
      <h3>{product.name}</h3>
      <img src={product.imageUrl} alt={t('products.imageAlt')} loading="lazy" width={320} height={240} />
      <button type="button" onClick={handleAdd}>
        {t('products.add')}
      </button>
    </article>
  );
}
