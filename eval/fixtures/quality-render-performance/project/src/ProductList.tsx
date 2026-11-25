import { Table } from './Table';

export interface Product {
  readonly id: string;
  readonly name: string;
}

export function ProductList({ products, onSelect }: { readonly products: ReadonlyArray<Product>; readonly onSelect: (id: string) => void }): JSX.Element {
  return (
    <section style={{ padding: 16, display: 'grid' }}>
      <Table
        columns={['name', 'price']}
        options={{ isStriped: true }}
        items={products}
      />
      {products.map((product) => (
        <button key={product.id} type="button" onClick={() => onSelect(product.id)}>
          {product.name}
        </button>
      ))}
    </section>
  );
}
