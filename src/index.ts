import { DEFAULT_API_BASE_URL, makeOAuthConsent } from './app';
import { isLoopbackHost, redirectAllowed, redirectRules, unknownRedirectHosts } from './redirects';
import { plainClientName } from './client-name';
import { type AccountProps, isAccountProps, onTokenExchange, sessionOptions } from './connect';
import { recordRefusedRegistration, recordSession, type UsageEnv } from './usage';
import { McpAgent } from 'agents/mcp';
import OAuthProvider, { getOAuthApi, type ClientRegistrationCallbackOptions, type OAuthProviderOptions } from '@cloudflare/workers-oauth-provider';
import { initMcpServer, newMcpServer, ClientOptions } from 'graphor-mcp/server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

/** A session's approval: an API key that the user pasted, or a connection to their account. */
type KeyProps = {
  clientProps: ClientOptions;
  /** The grant owner the session was opened for; later requests must carry the same owner. */
  ownerId?: string;
};

type MCPProps = KeyProps | AccountProps;

/**
 * The information displayed on the OAuth consent screen
 */
const serverConfig: ServerConfig = {
  orgName: 'Graphor',
  instructionsUrl: undefined, // Set a url for where you show users how to get an API key
  logoUrl: undefined, // Set a custom logo url to appear during the OAuth flow
  clientProperties: [
    {
      key: 'apiKey',
      label: 'API Key',
      description: '',
      required: true,
      default: undefined,
      placeholder: 'My API Key',
      type: 'password',
    },
  ],
};

/**
 * This server cannot read the user's disk: agents upload local files themselves, with
 * `create_upload` and `finish_upload`. The instructions and the tools both depend on it.
 */
const serverOptions = { remoteUploads: true };

export class GraphorMCP extends McpAgent<Env, unknown, MCPProps> {
  server!: McpServer; // set by init()

  /**
   * Whether `ownerId` may use this session. A request that names a session can only join one that
   * already exists and was opened by the same owner; a session with no stored owner is refused.
   */
  async ownerMatches(ownerId: string): Promise<boolean> {
    const props = await this.ctx.storage.get<MCPProps>('props');
    return props !== undefined && ownerId !== '' && (props.ownerId ?? '') === ownerId;
  }

  async init() {
    const props = this.props;
    if (isAccountProps(props)) {
      const options = { ...serverOptions, ...sessionOptions(props, this.env.GRAPHOR_API_BASE_URL ?? DEFAULT_API_BASE_URL) };
      this.server = await newMcpServer(options);
      initMcpServer({ server: this.server, ...options, onConnectionEnded: () => this.ctx.waitUntil(this.forget(props)) });
      return;
    }
    this.server = await newMcpServer(serverOptions);
    initMcpServer({
      server: this.server,
      clientOptions: { baseURL: this.env.GRAPHOR_API_BASE_URL ?? DEFAULT_API_BASE_URL, ...props?.clientProps },
      ...serverOptions,
    });
  }

  /** The user ended the connection in Graphor: its approval ends here too, so the client signs in again. */
  private async forget({ ownerId, grantId }: AccountProps): Promise<void> {
    if (!grantId) return;
    try {
      await getOAuthApi(providerOptions('https://localhost', this.env), this.env).revokeGrant(grantId, ownerId);
      console.log(JSON.stringify({ event: 'connection_ended', connection: ownerId }));
    } catch {
      console.warn(JSON.stringify({ event: 'connection_not_forgotten', connection: ownerId }));
    }
  }
}

export type ServerConfig = {
  /**
   * The name of the company/project
   */
  orgName: string;

  /**
   * An optional company logo image
   */
  logoUrl?: string;

  /**
   * An optional URL with instructions for users to get an API key
   */
  instructionsUrl?: string;

  /**
   * Properties collected to initialize the client
   */
  clientProperties: ClientProperty[];
};

export type ClientProperty = {
  key: string;
  label: string;
  description?: string;
  required: boolean;
  default?: unknown;
  placeholder?: string;
  type: 'string' | 'number' | 'password' | 'select';
  options?: { label: string; value: string }[];
};

/**
 * Limits on dynamically registered clients: every redirect URI must be on the allow-list, and
 * the name must be short and plain.
 */
export function checkClientRegistration(rules: string[], { clientMetadata }: ClientRegistrationCallbackOptions) {
  const redirectUris = clientMetadata.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > 5) {
    return { code: 'invalid_redirect_uri', description: 'Between 1 and 5 redirect URIs are required.' };
  }
  if (redirectUris.some((uri) => typeof uri !== 'string' || uri.length > 512)) {
    return { code: 'invalid_redirect_uri', description: 'Redirect URIs must be strings of at most 512 characters.' };
  }
  if (redirectUris.some((uri) => !redirectAllowed(uri, rules))) {
    recordRefusedRegistration(unknownRedirectHosts(redirectUris, rules));
    return { code: 'invalid_redirect_uri', description: 'This server accepts redirect URIs only for supported MCP clients.' };
  }
  const name = clientMetadata.client_name;
  if (name !== undefined && !plainClientName(name)) {
    return { code: 'invalid_client_metadata', description: 'client_name must be at most 100 plain characters.' };
  }
  return undefined;
}

/**
 * Routes a request that names a session only if its token belongs to the session's owner. The
 * session id is read exactly where the transport's own handler reads it: the `sessionId` query
 * parameter for SSE, the `mcp-session-id` header for streamable HTTP.
 */
export function sessionIdFor(kind: 'sse' | 'streamable-http', request: Request): string | null {
  return kind === 'sse' ? new URL(request.url).searchParams.get('sessionId') : request.headers.get('mcp-session-id');
}

/**
 * A 401 that makes the client sign in again. Tokens issued before owners were recorded carry no
 * owner; answering them with 401 (not 404) lets clients start a fresh authorization.
 */
export function signInAgain(request: Request): Response {
  const origin = new URL(request.url).origin;
  return new Response(JSON.stringify({ error: 'invalid_token', error_description: 'Please sign in again.' }), {
    status: 401,
    headers: {
      'content-type': 'application/json',
      'www-authenticate': `Bearer error="invalid_token", error_description="Please sign in again.", resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
    },
  });
}

function ownerGuarded(kind: 'sse' | 'streamable-http', handler: ExportedHandler<Env>): ExportedHandler<Env> {
  return {
    async fetch(request, env, ctx) {
      const ownerId = (ctx as unknown as { props?: MCPProps }).props?.ownerId ?? '';
      if (ownerId === '') return signInAgain(request as unknown as Request);
      const sessionId = sessionIdFor(kind, request as unknown as Request);
      if (sessionId !== null) {
        const notFound = () => new Response('Session not found', { status: 404 });
        if (sessionId === '') return notFound();
        const stub = env.MCP_OBJECT.get(env.MCP_OBJECT.idFromName(`${kind}:${sessionId}`));
        let matches = false;
        try {
          matches = await stub.ownerMatches(ownerId);
        } catch {
          matches = false;
        }
        if (!matches) return notFound();
      } else {
        recordSession(env as UsageEnv, ctx, kind, ownerId);
      }
      return handler.fetch!(request as never, env, ctx);
    },
  };
}

const providers = new Map<string, OAuthProvider<Env>>();

/**
 * One provider per origin. The protected resource is the origin the server is reached on,
 * which is what this server has always advertised, so it covers both `/sse` and `/mcp`.
 */
function providerFor(origin: string, env: Env): OAuthProvider<Env> {
  let provider = providers.get(origin);
  if (!provider) {
    provider = new OAuthProvider<Env>(providerOptions(origin, env));
    // Cloudflare routes only the hostnames this Worker serves, but keep the cache bounded anyway.
    if (providers.size >= 8) providers.clear();
    providers.set(origin, provider);
  }
  return provider;
}

function providerOptions(origin: string, env: Env): OAuthProviderOptions<Env> {
  const rules = redirectRules(env);
  return {
      apiHandlers: {
        '/sse': ownerGuarded('sse', GraphorMCP.serveSSE('/sse') as unknown as ExportedHandler<Env>), // legacy SSE
        '/mcp': ownerGuarded('streamable-http', GraphorMCP.serve('/mcp') as unknown as ExportedHandler<Env>), // Streaming HTTP
      },
      // Type assertion needed due to Headers type mismatch between Hono and @cloudflare/workers-types
      // At runtime, Hono's fetch handler is fully compatible with ExportedHandler
      defaultHandler: makeOAuthConsent(serverConfig) as unknown as ExportedHandler,
      authorizeEndpoint: '/authorize',
      tokenEndpoint: '/token',
      clientRegistrationEndpoint: '/register',
      resourceMetadata: { resource: `${origin}/` },
      accessTokenTTL: 60 * 60,
      refreshTokenTTL: 30 * 24 * 60 * 60,
      clientRegistrationTTL: 90 * 24 * 60 * 60,
      clientRegistrationCallback: (options) => checkClientRegistration(rules, options),
      // Desktop clients such as Cursor register a private-use scheme; the allow-list above decides
      // which ones are accepted.
      allowPrivateUseRedirectUris: true,
      // Clients that identify themselves by a public document need no registration. Their redirect
      // addresses go through the same allow-list, at /authorize and /approve.
      clientIdMetadataDocumentEnabled: true,
      tokenExchangeCallback: (options) => onTokenExchange(options),
  };
}

/**
 * Whether a registration names only exact hosted callbacks (https, not loopback) from the
 * allow-list. Hosted clients register from their vendor's servers, so many users share one
 * address; those registrations get a high limit, everything else a low one.
 */
export function hostedOnlyRegistration(body: unknown, rules: string[]): boolean {
  const uris = (body as { redirect_uris?: unknown } | null)?.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0) return false;
  return uris.every((uri) => {
    if (typeof uri !== 'string' || !redirectAllowed(uri, rules)) return false;
    try {
      const parsed = new URL(uri);
      return parsed.protocol === 'https:' && !isLoopbackHost(parsed.hostname);
    } catch {
      return false;
    }
  });
}

/** The per-client limiter for an endpoint, or undefined for endpoints that are not limited. */
async function limiterFor(request: Request, url: URL, env: Env): Promise<{ limiter: RateLimit; key: string } | undefined> {
  const client = request.headers.get('cf-connecting-ip') ?? 'unknown';
  if (url.pathname === '/register' && request.method === 'POST') {
    let body: unknown = null;
    try {
      body = await request.clone().json();
    } catch {
      body = null;
    }
    if (hostedOnlyRegistration(body, redirectRules(env))) {
      return env.REGISTER_HOSTED_LIMITER ? { limiter: env.REGISTER_HOSTED_LIMITER, key: `hosted:${client}` } : undefined;
    }
    return env.REGISTER_LIMITER ? { limiter: env.REGISTER_LIMITER, key: client } : undefined;
  }
  if (env.CONSENT_LIMITER) {
    if (url.pathname === '/authorize' && request.method === 'GET') return { limiter: env.CONSENT_LIMITER, key: `authorize:${client}` };
    if (url.pathname === '/approve' && request.method === 'POST') return { limiter: env.CONSENT_LIMITER, key: `approve:${client}` };
    if (url.pathname === '/callback' && request.method === 'GET') return { limiter: env.CONSENT_LIMITER, key: `callback:${client}` };
  }
  return undefined;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const limit = await limiterFor(request, url, env);
    if (limit) {
      const { success } = await limit.limiter.limit({ key: limit.key });
      if (!success) {
        return Response.json({ error: 'slow_down', error_description: 'Too many requests.' }, { status: 429 });
      }
    }
    return providerFor(url.origin, env).fetch(request, env, ctx);
  },
};
