import { readFileSync } from 'node:fs';

export const GENRES = ['product-demo', 'tech-explainer', 'history-documentary'];
export function resolveGenre(id) {
  if (!GENRES.includes(id)) throw new Error('Unknown genreId. Choose ' + GENRES.join(', '));
  const url = new URL('../visual-skills/genres/' + id + '/genre.json', import.meta.url);
  const pack = JSON.parse(readFileSync(url, 'utf8'));
  if (pack.id !== id || pack.contractVersion !== 1 || !pack.subStyles.includes(pack.defaultSubStyle)) throw new Error('Invalid genre pack: ' + id);
  return pack;
}
