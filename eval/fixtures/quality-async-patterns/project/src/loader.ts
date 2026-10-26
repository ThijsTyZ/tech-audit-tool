export function loadAll(urls: ReadonlyArray<string>): Promise<Array<string>> {
  return new Promise(async (resolve) => {
    const bodies: Array<string> = [];
    for (const url of urls) {
      const page = await fetch(url);
      bodies.push(await page.text());
    }
    resolve(bodies);
  });
}

export async function version(): Promise<string> {
  return '1.0.0';
}

export async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url);
  return response.json();
}
