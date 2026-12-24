/**
 * Redirect targets this server accepts, enforced at registration, at /authorize and at /approve.
 *
 * Each rule is one of:
 * - `loopback`: http on localhost, 127.0.0.0/8 or [::1], any port and path (native clients);
 * - an exact URI, compared as written;
 * - a prefix ending in `/*`: the prefix followed by exactly one path segment of letters, digits,
 *   `_` or `-`.
 *
 * Every URI must already be in its canonical form (what `new URL(uri).href` gives back), so dot
 * segments, backslashes, encoded dots, case and default-port variants are refused.
 *
 * The default list covers the hosted and desktop MCP clients this server supports. Override it with
 * the ALLOWED_REDIRECT_URIS variable (comma-separated rules).
 */
export const DEFAULT_REDIRECT_RULES = [
  'loopback',
  'https://claude.ai/api/mcp/auth_callback',
  'https://chatgpt.com/connector_platform_oauth_redirect',
  'https://chatgpt.com/connector/oauth/*',
  // Cursor registers all of its addresses in one request, so one missing here refuses every sign-in.
  'cursor://anysphere.cursor-mcp/oauth/callback',
  'https://www.cursor.com/agents/mcp/oauth/callback',
  'https://www.cursor.com/bot/mcp/oauth/callback',
  'https://antigravity.google/oauth-callback',
  'https://antigravity.google.com/oauth/callback',
  'https://vscode.dev/redirect',
  'https://insiders.vscode.dev/redirect',
];

export function redirectRules(env: { ALLOWED_REDIRECT_URIS?: string }): string[] {
  const configured = env.ALLOWED_REDIRECT_URIS?.split(',')
    .map((rule) => rule.trim())
    .filter(Boolean);
  return configured && configured.length > 0 ? configured : DEFAULT_REDIRECT_RULES;
}

export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1') return true;
  const parts = host.split('.');
  return parts.length === 4 && parts[0] === '127' && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

export function redirectAllowed(uri: string, rules: string[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password || parsed.hash) return false;
  // A loopback URI with no path is canonicalised with a trailing `/`; accept that one difference.
  const canonical = parsed.href === uri || (parsed.pathname === '/' && !parsed.search && parsed.href === `${uri}/`);
  if (!canonical) return false;
  for (const rule of rules) {
    if (rule === 'loopback') {
      if (parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname)) return true;
      continue;
    }
    if (rule.endsWith('/*')) {
      const prefix = rule.slice(0, -1);
      if (parsed.href === uri && uri.startsWith(prefix) && /^[A-Za-z0-9_-]+$/.test(uri.slice(prefix.length))) return true;
      continue;
    }
    if (uri === rule) return true;
  }
  return false;
}

/**
 * The hosts of the addresses that are not on the list, for the log: never a path or a query. A
 * private-use scheme is given as the scheme.
 */
export function unknownRedirectHosts(uris: string[], rules: string[]): string[] {
  const hosts = uris
    .filter((uri) => !redirectAllowed(uri, rules))
    .map((uri) => {
      try {
        const parsed = new URL(uri);
        return (parsed.host || parsed.protocol).slice(0, 100);
      } catch {
        return 'invalid';
      }
    });
  return [...new Set(hosts)];
}

/** The form-action source that lets the consent page's form follow the redirect to this URI. */
export function formActionSource(uri: string): string | undefined {
  try {
    const parsed = new URL(uri);
    // CSP host sources cannot name an IPv6 literal, so an IPv6 loopback target is allowed by scheme;
    // the target itself is checked against the allow-list on the server.
    if (parsed.protocol === 'http:' && parsed.hostname.startsWith('[')) return 'http:';
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.origin;
    // A private-use scheme (for example a desktop app's) is allowed by scheme.
    return /^[a-z][a-z0-9+.-]*:$/.test(parsed.protocol) ? parsed.protocol : undefined;
  } catch {
    return undefined;
  }
}
