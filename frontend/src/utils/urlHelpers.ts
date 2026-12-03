export const normalizeApiBase = (url?: string): string => {
  if (!url || !url.trim()) return '/api';
  const trimmed = url.trim().replace(/\/+$/, '');
  return trimmed.endsWith('/api') ? trimmed : `${trimmed}/api`;
};

export const buildBuyRedirectUrl = (
  productId: string,
  store?: string | null,
  apiBase?: string,
): string => {
  const base = normalizeApiBase(apiBase);
  const encodedId = encodeURIComponent(productId);
  const storeParam = store && store.trim() ? `?store=${encodeURIComponent(store.trim())}` : '';
  return `${base}/products/${encodedId}/buy${storeParam}`;
};

export const isSafeHttpUrl = (rawUrl?: string | null): boolean => {
  if (!rawUrl || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
};
