import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';

/**
 * What this server counts about its use: which client opens a session, over which transport. Never a
 * key, a token, a question, a file name or an address of the caller.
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

/** Counts a new session. The response never waits for it, and a failure here never fails a request. */
export function recordSession(env: UsageEnv, ctx: ExecutionContext, transport: string, ownerId: string): void {
  const clientId = (ctx as { auth?: { clientId?: string } }).auth?.clientId ?? '';
  ctx.waitUntil(
    (async () => {
      const found = clientId && !clientId.startsWith('https://') ? await env.OAUTH_PROVIDER?.lookupClient(clientId) : undefined;
      const client = clientLabel(clientId, found?.clientName);
      env.USAGE?.writeDataPoint({ indexes: [ownerId.slice(0, 32)], blobs: [transport, client], doubles: [1] });
      console.log(JSON.stringify({ event: 'mcp_session', transport, client }));
    })().catch(() => console.warn(JSON.stringify({ event: 'mcp_session_not_counted', transport }))),
  );
}

/** A registration refused for its redirect addresses: the hosts show which client is missing. */
export function recordRefusedRegistration(hosts: string[]): void {
  console.warn(JSON.stringify({ event: 'registration_refused', reason: 'redirect_uri', hosts }));
}
