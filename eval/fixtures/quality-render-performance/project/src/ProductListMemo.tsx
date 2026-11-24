import { useCallback } from 'react';

import { type Product } from './ProductList';
import { Table } from './Table';

const sectionStyle = { padding: 16, display: 'grid' } as const;
const tableColumns = ['name', 'price'] as const;
const tableOptions = { isStriped: true } as const;

export function ProductListMemo({ products, onSelect }: { readonly products: ReadonlyArray<Product>; readonly onSelect: (id: string) => void }): JSX.Element {
  const handleSelect = useCallback((id: string): void => onSelect(id), [onSelect]);
  return (
    <section style={sectionStyle}>
      <Table columns={tableColumns} options={tableOptions} items={products} onRowSelect={handleSelect} />
    </section>
  );
}
