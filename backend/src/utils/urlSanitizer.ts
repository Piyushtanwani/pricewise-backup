/**
 * Retailer URL Sanitizer & Safety Utility
 *
 * Strictly validates HTTP/HTTPS URLs (rejecting javascript:, data:, file:, embedded credentials,
 * and malformed URLs), preserves essential product identifiers (Amazon ASIN, Flipkart PID/ITM,
 * Croma SKU, Vijay Sales product paths), and strips tracking bloat.
 */

const matchesDomain = (hostname: string, domain: string): boolean => {
  const h = hostname.toLowerCase();
  const d = domain.toLowerCase();
  return h === d || h.endsWith(`.${d}`);
};

const isPrivateOrLoopbackHost = (hostname: string): boolean => {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h === '0.0.0.0' ||
    h === '::1' ||
    h.startsWith('fc') ||
    h.startsWith('fd') ||
    h.startsWith('fe80:')
  ) {
    return true;
  }

  const ipv4Match = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [, a, b] = ipv4Match.map(Number);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }

  return false;
};

/**
 * Validates that a URL is a clean absolute HTTP or HTTPS URL with no embedded credentials.
 */
export function isSafeHttpUrl(rawUrl?: string | null): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (!parsed.hostname) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates that a URL is safe for server-side HTTP fetching (blocks private/loopback SSRF targets).
 */
export function isSafeServerFetchUrl(rawUrl?: string | null): boolean {
  if (!isSafeHttpUrl(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl!.trim());
    return !isPrivateOrLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Strictly sanitizes external retailer URLs. Returns empty string '' if invalid or unsafe.
 */
export function sanitizeRetailerUrl(rawUrl: string, _storeName = ''): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    if (parsed.username || parsed.password || !parsed.hostname) {
      return '';
    }

    const hostname = parsed.hostname.toLowerCase();

    // Amazon URL sanitization (Keep ASIN, drop affiliate tracking)
    if (matchesDomain(hostname, 'amazon.in') || matchesDomain(hostname, 'amazon.com')) {
      const asinMatch =
        parsed.pathname.match(/\/dp\/([A-Z0-9]{10})/i) ||
        parsed.pathname.match(/\/gp\/product\/([A-Z0-9]{10})/i);
      if (asinMatch) {
        return `https://${hostname}/dp/${asinMatch[1].toUpperCase()}`;
      }
    }

    // Flipkart URL sanitization (Keep base path and pid parameter if present)
    if (matchesDomain(hostname, 'flipkart.com')) {
      const pid = parsed.searchParams.get('pid');
      const cleanPath = parsed.pathname;
      if (pid) {
        return `https://${hostname}${cleanPath}?pid=${encodeURIComponent(pid)}`;
      }
      if (cleanPath.includes('/p/itm')) {
        return `https://${hostname}${cleanPath}`;
      }
    }

    // Croma URL sanitization (Keep SKU path)
    if (matchesDomain(hostname, 'croma.com')) {
      const skuMatch = parsed.pathname.match(/\/p\/([0-9]{5,8})/i);
      if (skuMatch) {
        return `https://${hostname}${parsed.pathname}`;
      }
    }

    // Vijay Sales URL sanitization
    if (matchesDomain(hostname, 'vijaysales.com')) {
      if (parsed.pathname.includes('/p/') || parsed.pathname.includes('/item/')) {
        return `https://${hostname}${parsed.pathname}`;
      }
    }

    // Default fallback: return cleaned HTTP/HTTPS URL without tracking tokens
    const trackingKeys = [
      'utm_source',
      'utm_medium',
      'utm_campaign',
      'utm_term',
      'utm_content',
      'gclid',
      'fbclid',
      'affid',
      'aff_id',
      'tag',
      'ref',
      'ref_',
      'ascsubtag',
    ];
    for (const key of trackingKeys) {
      parsed.searchParams.delete(key);
    }

    return parsed.toString();
  } catch {
    return '';
  }
}
