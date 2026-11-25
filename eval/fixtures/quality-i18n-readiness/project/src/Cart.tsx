import { useTranslation } from 'react-i18next';

export function Cart({ itemCount }: { readonly itemCount: number }): JSX.Element {
  const { t } = useTranslation();
  if (itemCount === 0) return <p>{t('cart.empty')}</p>;
  return (
    <section>
      <h2>Shopping basket</h2>
      <input aria-label="Discount code" />
      <button type="submit">{t('cart.checkout')}</button>
    </section>
  );
}
