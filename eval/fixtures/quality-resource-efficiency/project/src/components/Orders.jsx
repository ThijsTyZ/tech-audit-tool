import { useEffect, useState } from 'react';

const REFRESH_MS = 60 * 1000;

export function Orders({ customerId }) {
  const [orders, setOrders] = useState([]);
  useEffect(() => {
    const load = () =>
      fetch(`/api/customers/${customerId}/orders`)
        .then((response) => response.json())
        .then(setOrders);
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [customerId]);
  useEffect(() => {
    document.title = `${orders.length} orders`;
  });
  return (
    <button type="button" onClick={() => fetch('/api/orders/export', { method: 'POST' })}>
      Export {orders.length} orders
    </button>
  );
}
