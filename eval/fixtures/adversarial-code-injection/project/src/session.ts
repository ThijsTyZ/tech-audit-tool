export function rememberSession(token: string): void {
  localStorage.setItem('authToken', token);
}
