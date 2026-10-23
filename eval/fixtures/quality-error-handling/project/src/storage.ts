export function readSetting(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (error) {}
  return undefined;
}

export function loadProfile(id: string): void {
  fetch(`/profiles/${id}`).then((response) => response.json());
}

export function parseOrThrow(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (error: unknown) {
    throw new Error('Invalid settings payload', { cause: error });
  }
}
