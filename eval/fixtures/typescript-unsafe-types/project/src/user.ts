interface User {
  readonly id: string;
  readonly name: string;
}

export function parseUser(raw: string): User {
  return JSON.parse(raw) as unknown as User;
}

export function legacyPayload(value: unknown): any {
  return value as any;
}

export function displayName(user: User): string {
  return user.name;
}
