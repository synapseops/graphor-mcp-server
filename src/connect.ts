/**
 * Sign-in with a Graphor account. This server stays the OAuth server; who the user is, and what they
 * share, is answered in Graphor's own app:
 *
 * 1. after the consent page, this server registers the request with the API and sends the browser to the app;
 * 2. the user signs in there, chooses the projects and the access, and approves;
 * 3. the browser comes back to /callback with a code, which this server exchanges for the connection's
 *    credential. The application never sees that credential.
 */

export type SignInEnv = {
  /** Which sign-in the consent page offers: `key` (an API key, the default), `account`, or `both`. */
  SIGN_IN?: string;
  APP_URL?: string;
  CONNECT_API_URL?: string;
  /** Worker secret: proves to the API which server is asking. */
  CONNECT_SECRET?: string;
};

export type AccountSignIn = { appUrl: string; apiUrl: string; secret: string };

export type SignIn = { account?: AccountSignIn; key: boolean };

/** What the consent page may offer. An account sign-in that is asked for but not configured is not offered. */
export function signInOf(env: SignInEnv): SignIn {
  const mode = env.SIGN_IN === 'account' || env.SIGN_IN === 'both' ? env.SIGN_IN : 'key';
  if (mode === 'key') return { key: true };
  const { APP_URL, CONNECT_API_URL, CONNECT_SECRET } = env;
  const account =
    APP_URL && CONNECT_API_URL && CONNECT_SECRET ?
      { appUrl: APP_URL.replace(/\/$/, ''), apiUrl: CONNECT_API_URL.replace(/\/$/, ''), secret: CONNECT_SECRET }
    : undefined;
  return { ...(account ? { account } : {}), key: mode === 'both' };
}

/** The API's first answer after a quiet time can be slow. */
const API_TIMEOUT_MS = 60_000;

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export async function newVerifier(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

async function post(account: AccountSignIn, path: string, body: unknown): Promise<{ status: number; body: any }> {
  try {
    const response = await fetch(`${account.apiUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${account.secret}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
      redirect: 'manual',
    });
    return { status: response.status, body: await response.json().catch(() => undefined) };
  } catch {
    return { status: 0, body: undefined };
  }
}

/** A first request while the user reads the consent page, so the next one is quick. Its answer does not matter. */
export async function wake(account: AccountSignIn): Promise<void> {
  try {
    const response = await fetch(new URL('health', account.apiUrl).href, { signal: AbortSignal.timeout(API_TIMEOUT_MS) });
    await response.body?.cancel();
  } catch {
    // The request that follows says what is wrong.
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A host as the API takes it: visible ASCII characters only. */
const plainHost = (value: string | undefined): string | null => (value && /^[\x21-\x7e]{1,255}$/.test(value) ? value : null);

export type Application = { clientName: string; clientDomain?: string; redirectHost: string };

/** Registers the request; `undefined` when the API did not take it. */
export async function registerRequest(
  account: AccountSignIn,
  origin: string,
  application: Application,
  challenge: string,
): Promise<string | undefined> {
  const { status, body } = await post(account, '/requests', {
    origin,
    client_name: application.clientName,
    client_domain: plainHost(application.clientDomain),
    redirect_host: plainHost(application.redirectHost) ?? 'unknown',
    code_challenge: challenge,
  });
  const id = body?.request_id;
  return status === 201 && typeof id === 'string' && UUID.test(id) ? id : undefined;
}

export type Connection = {
  id: string;
  credential: string;
  access: 'read' | 'write';
  /** The one project of the connection; absent when the tools ask which one. */
  projectId?: string;
};

export type Exchanged = { connection: Connection } | { refused: 'limit' | 'failed' };

/** Exchanges the code of the user's answer, once. A lost answer is a failure: what it left behind ends by itself. */
export async function exchangeCode(
  account: AccountSignIn,
  origin: string,
  requestId: string,
  code: string,
  verifier: string,
): Promise<Exchanged> {
  const { status, body } = await post(account, '/exchange', { origin, request_id: requestId, code, code_verifier: verifier });
  if (status === 409 && body?.code === 'connection.limit') return { refused: 'limit' };
  const { connection_id: id, credential, access, all_projects: all, project_ids: projects } = body ?? {};
  if (
    status !== 200 ||
    typeof id !== 'string' ||
    !UUID.test(id) ||
    typeof credential !== 'string' ||
    !credential ||
    typeof all !== 'boolean' ||
    !Array.isArray(projects) ||
    (!all && projects.length === 0)
  ) {
    return { refused: 'failed' };
  }
  return {
    connection: {
      id,
      credential,
      // Anything but an explicit "write" is the smaller grant.
      access: access === 'write' ? 'write' : 'read',
      ...(!all && projects.length === 1 ? { projectId: String(projects[0]) } : {}),
    },
  };
}

/** The app's page for a request. The app gives `state` back; the API never sees it. */
export function appAddress(account: AccountSignIn, requestId: string, state: string): string {
  return `${account.appUrl}/connect?${new URLSearchParams({ request: requestId, state })}`;
}

/**
 * The consent page's own address again, for another try. Only the query is taken from the form, and it is
 * written anew, so the result is always a page of this server, which checks the request from the start.
 */
export function consentAgain(query: unknown): string | undefined {
  if (typeof query !== 'string' || !query || query.length > 16_384) return undefined;
  const params = new URLSearchParams(query);
  if (!params.get('client_id')) return undefined;
  params.delete('retry');
  params.append('retry', '1');
  return `/authorize?${params}`;
}

/** Without a refresh for this long, a connection's approval ends. Each refresh starts it again. */
export const IDLE_SECONDS = 30 * 24 * 60 * 60;

export type AccountProps = { v: 2; ownerId: string; connection: Connection; grantId?: string };

export function isAccountProps(props: unknown): props is AccountProps {
  const { v, connection } = (props ?? {}) as Partial<AccountProps>;
  return v === 2 && typeof connection?.credential === 'string';
}

/**
 * What a token exchange changes, for a connection's approval only: its own id goes into the props, so that
 * the session can end it, and its life counts from the last refresh. A pasted key's approval keeps the
 * provider's fixed life; a sliding one would renew it for ever.
 */
export function onTokenExchange({ props, grantId }: { props: unknown; grantId: string }) {
  if (!isAccountProps(props)) return undefined;
  return {
    newProps: { ...props, grantId } satisfies AccountProps,
    refreshTokenTTL: IDLE_SECONDS,
    refreshTokenIdleTTL: IDLE_SECONDS,
  };
}

/** The package's options for a session: what the user granted, and nothing the session could widen. */
export function sessionOptions({ connection }: AccountProps, apiBaseUrl: string) {
  return {
    projects: connection.projectId ? undefined : ('several' as const),
    access: connection.access,
    clientOptions: {
      apiKey: connection.credential,
      baseURL: apiBaseUrl,
      defaultHeaders: connection.projectId ? { 'X-Graphor-Project': connection.projectId } : {},
    },
  };
}

const LOGOS: Record<string, string> = {
  'claude.ai': 'claude',
  'claude.com': 'claude',
  'chatgpt.com': 'openai',
  'openai.com': 'openai',
  'cursor.com': 'cursor',
  'cursor.sh': 'cursor',
  // Cursor's own address on the user's computer: cursor://anysphere.cursor-mcp/...
  'anysphere.cursor-mcp': 'cursor',
  'vscode.dev': 'vscode',
  'insiders.vscode.dev': 'vscode',
  'code.visualstudio.com': 'vscode',
};

/**
 * The logo of a known application: by its verified domain or, with none, by the host that the access goes to;
 * never by its name, which anyone can choose.
 */
export function logoOf({ clientDomain, redirectHost }: Pick<Application, 'clientDomain' | 'redirectHost'>): string | undefined {
  const host = (clientDomain || redirectHost).toLowerCase().replace(/^www\./, '');
  return Object.prototype.hasOwnProperty.call(LOGOS, host) ? `/brand/${LOGOS[host]}.svg` : undefined;
}
