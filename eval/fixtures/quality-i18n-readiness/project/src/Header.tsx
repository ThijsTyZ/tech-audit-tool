import { useTranslation } from 'react-i18next';

export function Header(): JSX.Element {
  const { t } = useTranslation();
  return (
    <header>
      <h1>{t('header.title')}</h1>
      <input placeholder={t('header.search')} />
    </header>
  );
}
