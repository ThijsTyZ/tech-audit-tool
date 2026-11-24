export async function fetchOrders(userId: string): Promise<ReadonlyArray<string>> {
  const response = await fetch(`/api/users/${userId}/orders`);
  return (await response.json()) as ReadonlyArray<string>;
}
