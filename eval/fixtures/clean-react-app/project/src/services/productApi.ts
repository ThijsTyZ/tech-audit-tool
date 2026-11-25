export interface Product {
  readonly id: string;
  readonly name: string;
  readonly imageUrl: string;
}

export async function fetchProducts(baseUrl: string): Promise<ReadonlyArray<Product>> {
  const response = await fetch(`${baseUrl}/products`);
  if (!response.ok) {
    throw new Error(`Loading products failed with status ${response.status.toString()}`);
  }
  const body: unknown = await response.json();
  return Array.isArray(body) ? body.filter(isProduct) : [];
}

function isProduct(value: unknown): value is Product {
  return typeof value === 'object' && value !== null && 'id' in value && 'name' in value && 'imageUrl' in value;
}
