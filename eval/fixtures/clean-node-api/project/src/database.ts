export interface Table<Row extends { readonly id: string }> {
  insert(row: Row): Promise<void>;
  findById(id: string): Promise<Row | undefined>;
}

export function createInMemoryTable<Row extends { readonly id: string }>(): Table<Row> {
  const rows = new Map<string, Row>();
  return {
    insert: (row) => {
      rows.set(row.id, row);
      return Promise.resolve();
    },
    findById: (id) => Promise.resolve(rows.get(id)),
  };
}
