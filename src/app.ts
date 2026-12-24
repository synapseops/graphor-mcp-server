import { Hono } from 'hono';
import { layout, homeContent, renderConsentScreen, renderErrorContent } from './utils';
import { AuthorizationError, authorizationErrorRedirect, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { ServerConfig } from '.';
import { formActionSource, redirectAllowed, redirectRules } from './redirects';
import { plainClientName } from './client-name';

export type Bindings = Env & {
  OAUTH_PROVIDER: OAuthHelpers;
};

/**
 * Grant owner id: an HMAC of the API key under a server secret, so an operator holding a key can
 * list and revoke its grants while the id reveals nothing about the key.
 */
export async function grantUserIdForKey(apiKey: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(apiKey));
  const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `key-${hex.slice(0, 32)}`;
}

const DEFAULT_API_BASE_URL = 'https://api.graphorlm.com/api/public/v1';

/** Checks the API key with one authenticated read; `false` only when the API refuses the key. */
export async function apiKeyAccepted(apiKey: string, baseUrl: string): Promise<boolean | 'unavailable'> {
  try {
    const response = await fetch(`${baseUrl.replace(/\/$/, '')}/sources`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(8000),
      redirect: 'manual',
    });
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403) return false;
    return response.ok ? true : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

function withHeaders(response: Response, headers: Headers): Response {
  headers.forEach((value, key) => response.headers.append(key, value));
  return response;
}

// The provider sets frame-ancestors on consent pages; these apply to every page here.
const PAGE_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

// form-action must also allow the client's redirect origin: browsers apply it to the redirect
// that follows the consent form's POST, not only to the POST itself.
function pageCsp(formActionExtra?: string): string {
  const formAction = formActionExtra ? `'self' ${formActionExtra}` : "'self'";
  return `default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action ${formAction}; base-uri 'none'; frame-ancestors 'none'`;
}

export function makeOAuthConsent(config: ServerConfig) {
  const app = new Hono<{
    Bindings: Bindings;
    Variables: { formAction?: string };
  }>();

  app.use('*', async (c, next) => {
    await next();
    for (const [key, value] of Object.entries(PAGE_HEADERS)) {
      c.res.headers.set(key, value);
    }
    // Ours replaces the provider's frame-ancestors-only policy; it keeps frame-ancestors 'none'.
    c.res.headers.set('Content-Security-Policy', pageCsp(c.get('formAction')));
  });

  const invalidRequest = (c: { html: Function }) =>
    c.html(layout(renderErrorContent('This authorization request is not valid.'), 'Authorization', config), 400);

  // Render a reasonable home page just to show the app is up
  app.get('/', async (c) => {
    const content = await homeContent(c.req.raw);
    return c.html(layout(content, 'Home', config));
  });

  // The consent page. The provider validates the client and its redirect URI, and binds the
  // transaction handle to this browser; nothing about the request is carried in the form.
  app.get('/authorize', async (c) => {
    let oauthReqInfo;
    let description;
    const rules = redirectRules(c.env);
    try {
      oauthReqInfo = await c.env.OAUTH_PROVIDER.parseAuthRequest(c.req.raw);
      description = await c.env.OAUTH_PROVIDER.describeConsent(oauthReqInfo);
    } catch (error) {
      // An error the provider can safely send back to a validated, allowed redirect goes back to
      // the client, so it sees the OAuth error instead of waiting; anything else is shown here.
      if (error instanceof AuthorizationError && error.redirectTo && error.redirectUri && redirectAllowed(error.redirectUri, rules)) {
        return c.redirect(error.redirectTo, 302);
      }
      return invalidRequest(c);
    }
    if (!redirectAllowed(oauthReqInfo.redirectUri, rules)) {
      return invalidRequest(c);
    }
    // S256 PKCE for every client, confidential ones included (the provider requires it only for
    // public clients).
    if (!oauthReqInfo.codeChallenge || oauthReqInfo.codeChallengeMethod !== 'S256') {
      return c.redirect(authorizationErrorRedirect(oauthReqInfo, 'invalid_request', 'PKCE with S256 is required.'), 302);
    }
    // A client that signs in by its metadata document never went through registration, where names are
    // checked. One that is not plain is replaced by the domain, which the client cannot choose freely.
    if (!plainClientName(description.clientName)) {
      description = { ...description, clientName: description.clientDomain ?? 'An application without a valid name' };
    }
    c.set('formAction', formActionSource(oauthReqInfo.redirectUri));
    const transaction = await c.env.OAUTH_PROVIDER.beginConsent(oauthReqInfo);
    const response = await c.html(layout(renderConsentScreen(config, description, transaction.handle), 'Authorization', config));
    return withHeaders(response, transaction.headers);
  });

  // The consent form posts back here. The handle must match the browser's binding cookie and
  // works once; the request it stands for was validated when the page was rendered.
  app.post('/approve', async (c) => {
    const body = await c.req.parseBody();
    const handle = typeof body.handle === 'string' ? body.handle : '';
    const action = typeof body.action === 'string' ? body.action : '';

    const rules = redirectRules(c.env);
    if (action !== 'approve') {
      try {
        const denied = await c.env.OAUTH_PROVIDER.denyConsent(c.req.raw, handle);
        const location = denied.headers.get('Location') ?? '';
        if (!redirectAllowed(location.split('?')[0], rules)) {
          return invalidRequest(c);
        }
        return withHeaders(new Response(null, { status: 302 }), denied.headers);
      } catch {
        return c.html(layout(renderErrorContent('This authorization request has expired.'), 'Authorization', config), 400);
      }
    }

    const clientProps: Record<string, string | number> = {};
    for (const prop of config.clientProperties) {
      const rawValue = body[`clientopt_${prop.key}`];
      const value = typeof rawValue === 'string' ? rawValue.trim() : '';
      if (prop.required && !value) {
        return c.html(layout(renderErrorContent(`${prop.label} is required.`), 'Authorization', config), 400);
      }
      clientProps[prop.key] = prop.type === 'number' ? Number(value) : value;
    }

    const secret = c.env.GRANT_ID_SECRET;
    if (!secret) {
      return c.html(layout(renderErrorContent('This server is not configured to issue tokens.'), 'Authorization', config), 503);
    }
    let approved;
    try {
      approved = await c.env.OAUTH_PROVIDER.approveConsent(c.req.raw, handle);
    } catch {
      return c.html(layout(renderErrorContent('This authorization request has expired.'), 'Authorization', config), 400);
    }
    if (!redirectAllowed(approved.request.redirectUri, rules)) {
      return invalidRequest(c);
    }

    // The handle is checked (and used up) first, so each consent page checks at most one key; the
    // consent endpoints are also rate limited per client.
    const apiKey = String(clientProps.apiKey ?? '');
    const accepted = await apiKeyAccepted(apiKey, c.env.GRAPHOR_API_BASE_URL ?? DEFAULT_API_BASE_URL);
    if (accepted === false) {
      return c.html(layout(renderErrorContent('The API key was not accepted. Check it and start again.'), 'Authorization', config), 400);
    }
    if (accepted === 'unavailable') {
      return c.html(layout(renderErrorContent('The API key could not be checked right now. Try again shortly.'), 'Authorization', config), 503);
    }

    const userId = await grantUserIdForKey(apiKey, secret);
    const { redirectTo } = await c.env.OAUTH_PROVIDER.completeAuthorization({
      request: approved.request,
      userId,
      metadata: {},
      scope: approved.request.scope,
      // A second connection of the same client does not end the first one.
      revokeExistingGrants: false,
      props: {
        clientProps,
        ownerId: userId,
      },
    });

    const response = new Response(null, { status: 302 });
    response.headers.set('Location', redirectTo);
    return withHeaders(response, approved.headers);
  });

  return app;
}
