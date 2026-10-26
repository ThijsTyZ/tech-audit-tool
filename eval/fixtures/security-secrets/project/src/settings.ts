// Safe: secrets are read from the environment.
export const apiKey = process.env.API_KEY ?? '';
export const tokenHeader = 'Authorization';
