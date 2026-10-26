export function addItem(items: Array<string>, item: string): Array<string> {
  // const legacyItems = items.filter((entry) => entry !== item);
  // legacyItems.push(item);
  // return legacyItems;
  return [...items, item];
}

/**
 * Removes an item from the cart. Duplicates are removed one at a time,
 * so callers that need a full purge should loop until it is gone.
 */
export function removeItem(items: ReadonlyArray<string>, item: string): Array<string> {
  const index = items.indexOf(item);
  return index === -1 ? [...items] : [...items.slice(0, index), ...items.slice(index + 1)];
}
