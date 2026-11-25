import { logger } from './logger';

export interface NewUser {
  readonly id: string;
  readonly email: string;
}

export function signUp(user: NewUser): void {
  console.log('Signup started', user.id);
  logger.info({ userId: user.id, email: user.email }, 'User signed up');
}

export function retry(attempt: number): void {
  console.warn('Retrying signup', attempt);
}
