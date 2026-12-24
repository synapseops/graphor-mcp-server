// The whole account sign-in, against this server under `wrangler dev` and a stand-in for the API.
// Nothing leaves this computer.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

const PORT = Number(process.env.TEST_PORT ?? 18790);
const SERVER = `http://localhost:${PORT}`;
const APP = 'http://app.localhost';
const BACK = 'http://localhost:8787/callback';
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';

/** What the stand-in answers next, and what it was asked. */
const api = { calls: [], grant: {}, exchange: undefined, ended: new Set() };
const standIn = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString();
  const call = { path: req.url, headers: req.headers, body: text ? JSON.parse(text) : undefined };
  api.calls.push(call);
  const send = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (req.url === '/connect/health') return send(200, {});
  if (req.url === '/connect/requests') return send(201, { request_id: crypto.randomUUID() });
  if (req.url === '/connect/exchange') {
    if (api.exchange) return send(...api.exchange);
    const id = crypto.randomUUID();
    return send(200, { connection_id: id, credential: `credential-${id}`, access: 'write', all_projects: false, project_ids: [P1], ...api.grant });
  }
  const credential = req.headers.authorization?.replace('Bearer ', '');
  if (api.ended.has(credential)) return send(401, { detail: 'no', code: 'connection.revoked' });
  if (req.url === '/public/connection') return send(200, { access: 'write', projects: [{ id: P1, name: 'One' }, { id: P2, name: 'Two' }] });
  return send(200, []);
});

let server;
const state = mkdtempSync(join(tmpdir(), 'sign-in-'));
before(async () => {
  await new Promise((resolve) => standIn.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${standIn.address().port}`;
  const vars = {
    SIGN_IN: process.env.TEST_SIGN_IN ?? 'account',
    APP_URL: APP,
    CONNECT_API_URL: `${base}/connect`,
    CONNECT_SECRET: 'a-test-secret',
    GRAPHOR_API_BASE_URL: `${base}/public`,
    GRANT_ID_SECRET: crypto.randomBytes(32).toString('hex'),
  };
  server = spawn(
    process.execPath,
    ['node_modules/wrangler/bin/wrangler.js', 'dev', '--local', '--port', `${PORT}`, '--inspector-port', '0', '--persist-to', state]
      .concat(Object.entries(vars).flatMap(([name, value]) => ['--var', `${name}:${value}`])),
    { stdio: 'ignore', env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' }, detached: true },
  );
  for (let i = 0; ; i++) {
    if (await fetch(SERVER).then((r) => r.ok, () => false)) break;
    assert.ok(i < 120, 'the server did not start');
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
});
after(() => {
  try {
    process.kill(-server.pid);
  } catch {}
  standIn.close();
  rmSync(state, { recursive: true, force: true });
});

const form = (path, body, headers = {}) =>
  fetch(SERVER + path, { method: 'POST', redirect: 'manual', headers, body: new URLSearchParams(body) });
const cookies = (response) => response.headers.getSetCookie().map((cookie) => cookie.split(';')[0]).join('; ');
const location = (response) => new URL(response.headers.get('location'), SERVER);

// One client for every visit: registrations are limited, and two connections of one client must stay apart.
let client;
const register = () =>
  fetch(`${SERVER}/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Test', redirect_uris: [BACK], token_endpoint_auth_method: 'none' }),
  }).then(async (r) => (await r.json()).client_id);

/** A client's visit to the server's page. */
async function open() {
  client ??= await register();
  const verifier = crypto.randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: client,
    redirect_uri: BACK,
    state: 'client-state',
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  });
  const page = await fetch(`${SERVER}/authorize?${query}`);
  const text = await page.text();
  const handle = /name="handle" value="([^"]+)"/.exec(text)[1];
  return { client, verifier, query: `${query}`, handle, text, cookie: cookies(page) };
}

/** From the page to the app: what the app's address carries, and the cookie that must come back. */
async function toTheApp(visit) {
  const response = await form('/approve', { handle: visit.handle, action: 'account', query: visit.query }, { cookie: visit.cookie });
  return { response, cookie: cookies(response) };
}

const callback = (params, cookie) =>
  fetch(`${SERVER}/callback?${new URLSearchParams(params)}`, { redirect: 'manual', headers: cookie ? { cookie } : {} });

/** The whole way, to the client's tokens. */
async function signIn(grant = {}) {
  api.grant = grant;
  const visit = await open();
  const { response, cookie } = await toTheApp(visit);
  const app = location(response).searchParams;
  const answered = await callback({ request: app.get('request'), state: app.get('state'), code: 'the-code' }, cookie);
  const tokens = await form('/token', {
    grant_type: 'authorization_code',
    code: location(answered).searchParams.get('code'),
    redirect_uri: BACK,
    client_id: visit.client,
    code_verifier: visit.verifier,
  }).then((r) => r.json());
  return { ...tokens, client: visit.client };
}

async function rpc(token, method, params, session) {
  const response = await fetch(`${SERVER}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(session ? { 'mcp-session-id': session } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const text = await response.text();
  const data = /^data: (.*)$/m.exec(text)?.[1];
  return { status: response.status, session: response.headers.get('mcp-session-id'), result: data && JSON.parse(data).result };
}
const start = (token) =>
  rpc(token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });

test('the page sends the user to the app with a request and a state, and the secret stays between servers', async () => {
  const visit = await open();
  assert.doesNotMatch(visit.text, /clientopt_apiKey/);
  api.calls = [];
  const { response } = await toTheApp(visit);
  const app = location(response);
  assert.equal(app.origin + app.pathname, `${APP}/connect`);
  assert.deepEqual([...app.searchParams.keys()], ['request', 'state']);
  const [asked] = api.calls.filter(({ path }) => path === '/connect/requests');
  assert.equal(asked.headers.authorization, 'Bearer a-test-secret');
  assert.equal(asked.body.origin, SERVER);
  assert.doesNotMatch(`${app}`, /a-test-secret/);
});

test('one project: every call goes to it, and nobody hears of projects', async () => {
  const { access_token: token } = await signIn();
  const { session } = await start(token);
  const { result } = await rpc(token, 'tools/list', {}, session);
  assert.ok(result.tools.length > 20);
  assert.ok(!result.tools.some(({ name, inputSchema }) => name === 'list_projects' || inputSchema.properties?.project_id));
  api.calls = [];
  await rpc(token, 'tools/call', { name: 'list_sources', arguments: {} }, session);
  assert.equal(api.calls[0].headers['x-graphor-project'], P1);
  assert.match(api.calls[0].headers.authorization, /^Bearer credential-/);
});

test('several projects, read only', async () => {
  const { access_token: token } = await signIn({ project_ids: [P1, P2], access: 'read' });
  const { session } = await start(token);
  const names = (await rpc(token, 'tools/list', {}, session)).result.tools.map(({ name }) => name);
  assert.ok(names.includes('list_projects') && names.includes('ask'));
  assert.ok(!names.includes('delete_source') && !names.includes('create_upload'));
  api.calls = [];
  await rpc(token, 'tools/call', { name: 'list_sources', arguments: { project_id: P2 } }, session);
  assert.equal(api.calls[0].headers['x-graphor-project'], P2);
});

test('a session belongs to its own connection, also for the same user', async () => {
  const one = await signIn();
  const two = await signIn();
  const { session } = await start(one.access_token);
  assert.equal((await rpc(two.access_token, 'tools/list', {}, session)).status, 404);
  assert.equal((await rpc(one.access_token, 'tools/list', {}, session)).status, 200);
});

test('a connection that the user ended is forgotten: the client signs in again', async () => {
  const tokens = await signIn();
  const { session } = await start(tokens.access_token);
  api.calls = [];
  await rpc(tokens.access_token, 'tools/call', { name: 'list_sources', arguments: {} }, session);
  api.ended.add(api.calls[0].headers.authorization.replace('Bearer ', ''));
  const { result } = await rpc(tokens.access_token, 'tools/call', { name: 'list_sources', arguments: {} }, session);
  assert.match(result.content[0].text, /was ended in Graphor/);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await rpc(tokens.access_token, 'tools/list', {}, session)).status, 401);
  const refreshed = await form('/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: tokens.client });
  assert.equal(refreshed.status, 400);
});

test('an answer works once, in the browser that asked, for its own request', async () => {
  const visit = await open();
  const { response, cookie } = await toTheApp(visit);
  const app = Object.fromEntries(location(response).searchParams);
  assert.equal((await callback({ ...app, code: 'c' })).status, 400, 'no cookie');
  const other = await toTheApp(await open());
  assert.equal((await callback({ ...app, code: 'c' }, other.cookie)).status, 400, 'the cookie of another visit');
  api.calls = [];
  const wrong = await callback({ ...app, request: crypto.randomUUID(), code: 'c' }, cookie);
  assert.equal(location(wrong).searchParams.get('error'), 'server_error');
  assert.equal(api.calls.length, 0, 'nothing is asked of the API');
  assert.equal((await callback({ ...app, code: 'c' }, cookie)).status, 400, 'used');
});

test('a refusal, a limit and a failure go back to the client in words it knows', async () => {
  const back = async (answer, exchange) => {
    const { response, cookie } = await toTheApp(await open());
    const app = Object.fromEntries(location(response).searchParams);
    api.exchange = exchange;
    const address = location(await callback({ ...app, ...answer }, cookie));
    api.exchange = undefined;
    assert.equal(address.origin + address.pathname, BACK);
    assert.equal(address.searchParams.get('state'), 'client-state');
    assert.equal(address.searchParams.get('code'), null);
    return address.searchParams.get('error');
  };
  assert.equal(await back({ error: 'access_denied' }), 'access_denied');
  assert.equal(await back({ code: 'c' }, [409, { code: 'connection.limit' }]), 'access_denied');
  assert.equal(await back({ code: 'c' }, [500, {}]), 'temporarily_unavailable');
});

test('a page that was used already is offered again, and a key is not taken where none is asked', async () => {
  const visit = await open();
  await toTheApp(visit);
  const again = location((await toTheApp(visit)).response);
  assert.equal(again.pathname, '/authorize');
  assert.equal(again.searchParams.get('retry'), '1');
  const key = await open();
  const posted = await form('/approve', { handle: key.handle, action: 'approve', clientopt_apiKey: 'k' }, { cookie: key.cookie });
  assert.equal(posted.status, 400);
});
