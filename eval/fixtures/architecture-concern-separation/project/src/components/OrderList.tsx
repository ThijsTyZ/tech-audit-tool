import { useEffect, useState } from 'react';
import { useSelector } from 'react-redux';

export let lastLoadedAt = 0;

export function OrderList(): JSX.Element {
  const userId = useSelector((state: { readonly userId: string }) => state.userId);
  const [orders, setOrders] = useState<ReadonlyArray<string>>([]);
  useEffect(() => {
    fetch(`/api/users/${userId}/orders`).then(async (response) => setOrders(await response.json()));
    lastLoadedAt = Date.now();
    window.lastOrderUser = userId;
  }, [userId]);
  return <ul>{orders.map((order) => <li key={order}>{order}</li>)}</ul>;
}
