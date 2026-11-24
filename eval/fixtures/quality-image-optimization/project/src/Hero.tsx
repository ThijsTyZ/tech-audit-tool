export function Hero(): JSX.Element {
  return (
    <header>
      <img src="/images/hero.jpg" alt="Hero" loading="eager" fetchpriority="high" />
      <img src="/images/logo.png" alt="Logo" loading="lazy" />
    </header>
  );
}
