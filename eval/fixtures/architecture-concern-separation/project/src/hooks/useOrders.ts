import { useEffect, useState } from 'react';

import { fetchOrders } from '../services/orderApi';

export function useOrders(userId: string): ReadonlyArray<string> {
  const [orders, setOrders] = useState<ReadonlyArray<string>>([]);
  useEffect(() => {
    void fetchOrders(userId).then(setOrders);
  }, [userId]);
  return orders;
}
