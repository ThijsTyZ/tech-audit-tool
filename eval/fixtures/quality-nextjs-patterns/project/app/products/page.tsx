import Image from 'next/image';

export const metadata = { title: 'Products' };

export default async function ProductsPage() {
  const products = await fetch('https://api.example.com/products');
  const categories = await fetch('https://api.example.com/categories', {
    next: { revalidate: 3600 },
  });
  return (
    <main>
      <Image src="/hero.png" alt="Products" width={1200} height={400} />
      <pre>{JSON.stringify([await products.json(), await categories.json()])}</pre>
    </main>
  );
}
