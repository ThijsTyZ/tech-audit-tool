import { useEffect, useState } from 'react';

async function loadPrices() {
  const response = await fetch('/api/prices');
  return response.json();
}

export function LivePrices() {
  const [prices, setPrices] = useState([]);
  useEffect(() => {
    loadPrices().then(setPrices);
  });
  useEffect(() => {
    const timer = setInterval(() => loadPrices().then(setPrices), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <ul>
      {prices.map((price) => (
        <li key={price.id}>{price.value}</li>
      ))}
    </ul>
  );
}
