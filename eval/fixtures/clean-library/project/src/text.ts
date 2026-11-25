const nonWordPattern = /[^\p{L}\p{N}]+/gu;
const edgeDashPattern = /^-+|-+$/g;

export function slugify(text: string): string {
  return text.normalize('NFKD').toLowerCase().replaceAll(nonWordPattern, '-').replaceAll(edgeDashPattern, '');
}

export function truncate(text: string, maxLength: number, ellipsis = '…'): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(0, maxLength - ellipsis.length))}${ellipsis}`;
}
