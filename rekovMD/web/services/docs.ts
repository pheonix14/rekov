import { getApiBase } from './api';

export interface DocLike {
  name?: string;
  url?: string;
  download_url?: string;
  type?: string;
}

/** Resolve relative document download/view URLs against the active backend origin. */
export function resolveDocUrl(doc: DocLike): string {
  const raw = (doc.download_url || doc.url || '').trim();
  if (!raw) return '';
  if (/^(?:https?:\/\/|data:)/i.test(raw)) return raw;
  const originBase = getApiBase().replace(/\/api\/v1\/?$/, '');
  return raw.startsWith('/') ? `${originBase}${raw}` : `${originBase}/${raw}`;
}

/** Determine whether an attached ticket document is an image preview rather than PDF/other binary. */
export function isImageDoc(doc: DocLike): boolean {
  const nameOrUrl = String(doc.name || doc.url || doc.download_url || '').toLowerCase();
  const target = `${doc.name || ''} ${doc.type || ''}`.toLowerCase();
  return (
    /\.(png|jpe?g|webp|gif|bmp|svg)(\?|$)/i.test(nameOrUrl) ||
    target.includes('image') ||
    target.includes('prescription')
  );
}
