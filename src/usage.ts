import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';

/**
 * What this server counts about its use: which client, over which transport and protocol. Never a key, a
 * token, a question, a file name or an address of the caller.
 */

export type UsageEnv = {
  USAGE?: { writeDataPoint(point: { indexes?: string[]; blobs?: string[]; doubles?: number[] }): void };
  OAUTH_PROVIDER?: Pick<OAuthHelpers, 'lookupClient'>;
};

/** A client that signs in with a metadata document is named by that document's host. */
export function clientLabel(clientId: string, name: string | undefined): string {
  if (clientId.startsWith('https://')) {
    try {
      return new URL(clientId).host.slice(0, 100);
    } catch {
      return 'unknown';
    }
  }
  return (name ?? 'unknown').slice(0, 100);
}

async function count(env: UsageEnv, ctx: ExecutionContext, event: string, transport: string, ownerId: string, protocol = '') {
  const clientId = clientOf(ctx);
  const found = clientId && !clientId.startsWith('https://') ? await env.OAUTH_PROVIDER?.lookupClient(clientId) : undefined;
  const client = clientLabel(clientId, found?.clientName);
  env.USAGE?.writeDataPoint({ indexes: [ownerId.slice(0, 32)], blobs: [transport, client, protocol], doubles: [1] });
  console.log(JSON.stringify({ event, transport, client, protocol }));
}

const clientOf = (ctx: ExecutionContext) => (ctx as { auth?: { clientId?: string } }).auth?.clientId ?? '';
const notCounted = (transport: string) => () => console.warn(JSON.stringify({ event: 'mcp_use_not_counted', transport }));

/** Counts a new session. The response never waits for it, and a failure here never fails a request. */
export function recordSession(env: UsageEnv, ctx: ExecutionContext, transport: string, ownerId: string): void {
  ctx.waitUntil(count(env, ctx, 'mcp_session', transport, ownerId).catch(notCounted(transport)));
}

/**
 * Counts one use of a connection by an application on a day, at the first request seen: without sessions there
 * is nothing else to count once. The mark is kept in the cache of the data center, so a user who changes data
 * center may count twice. An empty protocol is one from before 2026: its first request does not name it in a header.
 */
export function recordUse(env: UsageEnv, ctx: ExecutionContext, ownerId: string, protocol: string | null): void {
  const transport = 'streamable-http';
  ctx.waitUntil(
    (async () => {
      const day = new Date().toISOString().slice(0, 10);
      const key = new Request(`https://use.invalid/${day}/${encodeURIComponent(ownerId)}/${encodeURIComponent(clientOf(ctx))}`);
      const cache = (caches as unknown as { default: Cache }).default;
      if (await cache.match(key)) return;
      await count(env, ctx, 'mcp_use', transport, ownerId, protocol && /^\d{4}-\d{2}-\d{2}$/.test(protocol) ? protocol : '');
      await cache
        .put(key, new Response(null, { headers: { 'cache-control': 'max-age=86400' } }))
        .catch(() => console.warn(JSON.stringify({ event: 'mcp_use_not_marked', transport })));
    })().catch(notCounted(transport)),
  );
}

/** A page of a website that this server does not know tried to call it: its origin shows which one is missing. */
export function recordRefusedOrigin(origin: string | null): void {
  let from = origin === 'null' ? 'null' : 'invalid';
  try {
    const { protocol, host } = new URL(origin ?? '');
    from = `${protocol}//${host}`.slice(0, 100);
  } catch {}
  console.warn(JSON.stringify({ event: 'origin_refused', origin: from }));
}

/** A registration refused for its redirect addresses: the hosts show which client is missing. */
export function recordRefusedRegistration(hosts: string[]): void {
  console.warn(JSON.stringify({ event: 'registration_refused', reason: 'redirect_uri', hosts }));
}
