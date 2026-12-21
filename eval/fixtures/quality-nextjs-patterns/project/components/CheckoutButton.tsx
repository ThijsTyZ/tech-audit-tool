'use client';
import { readFileSync } from 'node:fs';
import { useState } from 'react';

export default function CheckoutButton() {
  const [isBusy, setBusy] = useState(false);
  const secret = process.env.STRIPE_SECRET_KEY;
  const publishable = process.env.NEXT_PUBLIC_STRIPE_KEY;
  return (
    <button disabled={isBusy} onClick={() => setBusy(true)} data-key={publishable}>
      <img src="/cart.svg" alt="" />
      Checkout {String(secret)} {String(readFileSync)}
    </button>
  );
}
