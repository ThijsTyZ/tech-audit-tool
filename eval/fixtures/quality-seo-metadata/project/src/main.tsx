import { createRoot } from 'react-dom/client';

const product = { title: 'Lamp', description: 'A lamp for every room' };

createRoot(document.getElementById('root')!).render(<h1>{product.title}</h1>);
