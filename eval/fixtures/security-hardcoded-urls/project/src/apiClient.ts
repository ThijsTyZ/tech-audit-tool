const baseUrl = 'https://api.production-backend.com/v2';

export async function fetchUsers(): Promise<Response> {
  return fetch(`${baseUrl}/users`);
}

export async function fetchStatus(): Promise<Response> {
  return fetch('https://status.production-backend.com/health');
}
