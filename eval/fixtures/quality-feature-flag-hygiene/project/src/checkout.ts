import { isFeatureEnabled } from './flags';

export function checkoutSteps(): ReadonlyArray<string> {
  const steps = ['cart', 'address'];
  if (isFeatureEnabled('newCheckout')) steps.push('review');
  if (isFeatureEnabled('fastShipping')) steps.push('shipping-speed');
  if (isFeatureEnabled('giftCards')) steps.push('gift-card');
  return steps;
}

export function theme(): string {
  return isFeatureEnabled('darkMode') ? 'dark' : 'light';
}

export function searchEndpoint(): string {
  return isFeatureEnabled('searchV2') ? '/api/v2/search' : '/api/search';
}
