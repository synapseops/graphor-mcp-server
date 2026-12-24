import { type Context, Hono } from 'hono';
import { layout, homeContent, renderConsentScreen, renderErrorContent } from './utils';
import { AuthorizationError, authorizationErrorRedirect, type ConsentDescription, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { ServerConfig } from '.';
import { formActionSource, redirectAllowed, redirectRules } from './redirects';
import { plainClientName } from './client-name';
import {
  type AccountProps,
  appAddress,
  consentAgain,
  exchangeCode,
  newVerifier,
  registerRequest,
  signInOf,
  wake,
} from './connect';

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

export const DEFAULT_API_BASE_URL = 'https://api.graphorlm.com/api/public/v1';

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

// form-action must also allow where the consent form's POST redirects to, because browsers apply it to that
// redirect too: the client's origin and, for the account sign-in, Graphor's app.
function pageCsp(formActionExtra?: string): string {
  const formAction = formActionExtra ? `'self' ${formActionExtra}` : "'self'";
  return `default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; font-src 'self'; form-action ${formAction}; base-uri 'none'; frame-ancestors 'none'`;
}

type AppEnv = { Bindings: Bindings; Variables: { formAction?: string } };
type ConsentContext = Context<AppEnv>;

const NOT_FINISHED = 'Graphor could not finish the connection. Connect again.';

/** What this server keeps while the user is in the app. */
type UpstreamData = { requestId: string; verifier: string };

/**
 * A client that signs in by its metadata document never went through registration, where names are checked.
 * A name that is not plain is replaced by the domain, which the client cannot choose freely.
 */
function withPlainName(description: ConsentDescription): ConsentDescription {
  if (plainClientName(description.clientName)) return description;
  const domain = description.clientDomain;
  return { ...description, clientName: domain && plainClientName(domain) ? domain : 'An application without a valid name' };
}

function withQuery(query: URLSearchParams, name: string, value: string): string {
  const copy = new URLSearchParams(query);
  copy.set(name, value);
  return `/authorize?${copy}`;
}

export function makeOAuthConsent(config: ServerConfig) {
  const app = new Hono<AppEnv>();

  app.use('*', async (c, next) => {
    await next();
    for (const [key, value] of Object.entries(PAGE_HEADERS)) {
      c.res.headers.set(key, value);
    }
    // Ours replaces the provider's frame-ancestors-only policy; it keeps frame-ancestors 'none'.
    c.res.headers.set('Content-Security-Policy', pageCsp(c.get('formAction')));
  });

  const failure = (c: { html: Function }, message: string, status: number) =>
    c.html(layout(renderErrorContent(message), 'Authorization', config), status);
  const invalidRequest = (c: { html: Function }) => failure(c, 'This authorization request is not valid. Start again from your application.', 400);
  const expired = (c: { html: Function }) =>
    failure(c, 'This authorization request has expired, or this browser does not accept cookies. Start again from your application.', 400);
  const notConfigured = (c: { html: Function }) => failure(c, 'This server cannot sign users in right now.', 503);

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
    description = withPlainName(description);
    const query = new URL(c.req.url).searchParams;
    const signIn = signInOf(c.env);
    if (!signIn.account && !signIn.key) return notConfigured(c);
    const useKey = !signIn.account || (signIn.key && query.get('with') === 'key');
    if (signIn.account && !useKey) c.executionCtx.waitUntil(wake(signIn.account));

    const targets = [formActionSource(oauthReqInfo.redirectUri), ...(signIn.account ? [new URL(signIn.account.appUrl).origin] : [])];
    c.set('formAction', targets.filter(Boolean).join(' '));
    const transaction = await c.env.OAUTH_PROVIDER.beginConsent(oauthReqInfo);
    const page = renderConsentScreen(config, description, transaction.handle, {
      useKey,
      keyAddress: signIn.account && signIn.key && !useKey ? withQuery(query, 'with', 'key') : undefined,
      query: query.toString(),
      retry: query.get('retry') === '1',
    });
    return withHeaders(await c.html(layout(page, 'Authorization', config)), transaction.headers);
  });

  // The consent form posts back here. The handle must match the browser's binding cookie and
  // works once; the request it stands for was validated when the page was rendered.
  app.post('/approve', async (c) => {
    const body = await c.req.parseBody();
    const handle = typeof body.handle === 'string' ? body.handle : '';
    const action = typeof body.action === 'string' ? body.action : '';

    const rules = redirectRules(c.env);
    if (action === 'account') return startAccountSignIn(c, handle, body.query);
    if (action !== 'approve') {
      try {
        const denied = await c.env.OAUTH_PROVIDER.denyConsent(c.req.raw, handle);
        const location = denied.headers.get('Location') ?? '';
        if (!redirectAllowed(location.split('?')[0], rules)) {
          return invalidRequest(c);
        }
        return withHeaders(new Response(null, { status: 302 }), denied.headers);
      } catch {
        return expired(c);
      }
    }

    // A key is taken only while the page offers one, whatever the form says.
    if (!signInOf(c.env).key) return invalidRequest(c);

    const clientProps: Record<string, string | number> = {};
    for (const prop of config.clientProperties) {
      const rawValue = body[`clientopt_${prop.key}`];
      const value = typeof rawValue === 'string' ? rawValue.trim() : '';
      if (prop.required && !value) {
        return c.html(layout(renderErrorContent(`${prop.label} is required. Start again from your application.`), 'Authorization', config), 400);
      }
      clientProps[prop.key] = prop.type === 'number' ? Number(value) : value;
    }

    const secret = c.env.GRANT_ID_SECRET;
    if (!secret) {
      return notConfigured(c);
    }
    let approved;
    try {
      approved = await c.env.OAUTH_PROVIDER.approveConsent(c.req.raw, handle);
    } catch {
      return expired(c);
    }
    if (!redirectAllowed(approved.request.redirectUri, rules)) {
      return invalidRequest(c);
    }

    // The handle is checked (and used up) first, so each consent page checks at most one key; the
    // consent endpoints are also rate limited per client.
    const apiKey = String(clientProps.apiKey ?? '');
    const accepted = await apiKeyAccepted(apiKey, c.env.GRAPHOR_API_BASE_URL ?? DEFAULT_API_BASE_URL);
    if (accepted === false) {
      return c.html(layout(renderErrorContent('The API key was not accepted. Check it, and start again from your application.'), 'Authorization', config), 400);
    }
    if (accepted === 'unavailable') {
      return c.html(layout(renderErrorContent('The API key could not be checked right now. Wait a minute, and start again from your application.'), 'Authorization', config), 503);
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

  /** The user approved this application here; who they are and what they share is answered in the app. */
  async function startAccountSignIn(c: ConsentContext, handle: string, query: unknown): Promise<Response> {
    const { account } = signInOf(c.env);
    if (!account) return notConfigured(c);
    // The page may be tried again from the start: after a double click, or when the API did not answer.
    const again = () => {
      const address = consentAgain(query);
      return address ? c.redirect(address, 303) : expired(c);
    };
    let approved;
    try {
      approved = await c.env.OAUTH_PROVIDER.approveConsent(c.req.raw, handle);
    } catch {
      return again();
    }
    if (!redirectAllowed(approved.request.redirectUri, redirectRules(c.env))) return invalidRequest(c);

    const origin = new URL(c.req.url).origin;
    const { verifier, challenge } = await newVerifier();
    let requestId;
    try {
      const application = withPlainName(await c.env.OAUTH_PROVIDER.describeConsent(approved.request));
      requestId = await registerRequest(account, origin, application, challenge);
    } catch {
      requestId = undefined;
    }
    if (!requestId) {
      console.warn(JSON.stringify({ event: 'connect_not_started' }));
      return again();
    }
    let upstream;
    try {
      upstream = await c.env.OAUTH_PROVIDER.beginUpstream(approved.request, {
        data: { requestId, verifier } satisfies UpstreamData,
        headers: approved.headers,
      });
    } catch {
      console.warn(JSON.stringify({ event: 'connect_not_started' }));
      return again();
    }
    const response = new Response(null, { status: 302 });
    response.headers.set('Location', appAddress(account, requestId, upstream.state));
    return withHeaders(response, upstream.headers);
  }

  // Back from the app. `state` must match this browser's cookie and works once; the authorization request and
  // the verifier are the ones kept here, never anything in this address.
  app.get('/callback', async (c) => {
    const { account } = signInOf(c.env);
    if (!account) return notConfigured(c);
    let resumed;
    try {
      resumed = await c.env.OAUTH_PROVIDER.finishUpstream<UpstreamData>(c.req.raw);
    } catch {
      return expired(c);
    }
    const { request, data, headers } = resumed;
    if (!redirectAllowed(request.redirectUri, redirectRules(c.env))) return invalidRequest(c);
    const back = (location: string) => {
      const response = new Response(null, { status: 302 });
      response.headers.set('Location', location);
      return withHeaders(response, headers);
    };

    const params = new URL(c.req.url).searchParams;
    if (params.get('error')) return back(authorizationErrorRedirect(request, 'access_denied'));
    const code = params.get('code');
    if (!code || code.length > 128 || params.get('request') !== data.requestId) {
      return back(authorizationErrorRedirect(request, 'server_error', 'The answer from Graphor was not valid. Connect again.'));
    }

    const answer = await exchangeCode(account, new URL(c.req.url).origin, data.requestId, code, data.verifier);
    if ('refused' in answer) {
      console.warn(JSON.stringify({ event: 'connect_not_finished', reason: answer.refused }));
      return back(
        answer.refused === 'limit' ?
          authorizationErrorRedirect(request, 'access_denied', 'Too many connected applications. Disconnect one in Graphor.')
        : authorizationErrorRedirect(request, 'temporarily_unavailable', NOT_FINISHED),
      );
    }
    const { connection } = answer;
    try {
      const { redirectTo } = await c.env.OAUTH_PROVIDER.completeAuthorization({
        request,
        // The connection's own id: a token can never join another connection's session, and the library writes
        // this id in clear, where the user's would have no business.
        userId: connection.id,
        metadata: {},
        scope: request.scope,
        revokeExistingGrants: false,
        props: { v: 2, ownerId: connection.id, connection } satisfies AccountProps,
      });
      return back(redirectTo);
    } catch {
      // The connection exists and nothing uses it: the user can disconnect it, and it ends by itself.
      console.warn(JSON.stringify({ event: 'connect_not_finished', reason: 'not_stored', connection: connection.id }));
      return back(authorizationErrorRedirect(request, 'temporarily_unavailable', NOT_FINISHED));
    }
  });

  return app;
}
