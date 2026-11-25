import { hasConsent } from './consent';

export function trackSignup(userId: string): void {
  if (hasConsent('analytics')) {
    gtag('event', 'sign_up', { userId });
  }
}

export function rememberVisit(): void {
  if (hasConsent('preferences')) {
    document.cookie = 'returning=1; path=/';
  }
}

export function notify(userId: string): void {
  console.info('Password reset email sent', { userId });
}
