export interface Account {
  readonly id: string;
  readonly email: string;
}

export function register(account: Account, request: { readonly body: { readonly password: string } }): void {
  console.log('Registering', account.email);
  localStorage.setItem('profile', JSON.stringify(account));
  const password = request.body.password;
  if (password.length < 12) throw new Error(`Weak password for ${account.email}`);
}

export function trackSignup(): void {
  gtag('event', 'sign_up');
  document.cookie = 'returning=1; path=/';
}
