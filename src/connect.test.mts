import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  appAddress,
  consentAgain,
  exchangeCode,
  IDLE_SECONDS,
  isAccountProps,
  logoOf,
  newVerifier,
  onTokenExchange,
  registerRequest,
  sessionOptions,
  signInOf,
} from './connect.ts';

const ACCOUNT = { appUrl: 'https://app.example', apiUrl: 'https://api.example/api/v1/app-connections', secret: 's3cret' };
const ENV = { APP_URL: 'https://app.example/', CONNECT_API_URL: `${ACCOUNT.apiUrl}/`, CONNECT_SECRET: 's3cret' };
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';

const realFetch = globalThis.fetch;
afterEach(() => void (globalThis.fetch = realFetch));
function answer(status: number, body?: unknown) {
  const calls: { url: string; init: any }[] = [];
  globalThis.fetch = (async (url: any, init: any) => {
    calls.push({ url: String(url), init });
    if (status === 0) throw new TypeError('network');
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  }) as any;
  return calls;
}

test('a key is the default, and an account needs all of its settings', () => {
  assert.deepEqual(signInOf({}), { key: true });
  assert.deepEqual(signInOf({ ...ENV }), { key: true });
  assert.deepEqual(signInOf({ ...ENV, SIGN_IN: 'other' }), { key: true });
  assert.deepEqual(signInOf({ ...ENV, SIGN_IN: 'account' }), { account: ACCOUNT, key: false });
  assert.deepEqual(signInOf({ ...ENV, SIGN_IN: 'both' }), { account: ACCOUNT, key: true });
  for (const name of ['APP_URL', 'CONNECT_API_URL', 'CONNECT_SECRET']) {
    assert.deepEqual(signInOf({ ...ENV, SIGN_IN: 'account', [name]: undefined }), { key: false });
    assert.deepEqual(signInOf({ ...ENV, SIGN_IN: 'both', [name]: '' }), { key: true });
  }
});

test('the verifier and its challenge are what the API takes', async () => {
  const { verifier, challenge } = await newVerifier();
  assert.match(verifier, /^[A-Za-z0-9_-]{43,128}$/);
  assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual((await newVerifier()).verifier, verifier);
});

test('a request is registered with the secret in its header only', async () => {
  const calls = answer(201, { request_id: ID });
  const app = { clientName: 'Claude', clientDomain: 'claude.ai', redirectHost: 'claude.ai' };
  assert.equal(await registerRequest(ACCOUNT, 'https://mcp.example', app, 'c'), ID);
  assert.equal(calls[0]!.url, `${ACCOUNT.apiUrl}/requests`);
  assert.equal(calls[0]!.init.headers.authorization, 'Bearer s3cret');
  assert.deepEqual(JSON.parse(calls[0]!.init.body), {
    origin: 'https://mcp.example',
    client_name: 'Claude',
    client_domain: 'claude.ai',
    redirect_host: 'claude.ai',
    code_challenge: 'c',
  });
});

test('no request when the API refuses, fails or answers something else', async () => {
  const app = { clientName: 'Claude', redirectHost: 'localhost' };
  for (const [status, body] of [
    [401, {}],
    [404, {}],
    [503, 'down'],
    [201, {}],
    [201, { request_id: '../x' }],
    [200, { request_id: ID }],
    [0, undefined],
  ] as const) {
    answer(status, body);
    assert.equal(await registerRequest(ACCOUNT, 'https://mcp.example', app, 'c'), undefined, `${status}`);
  }
});

const GRANT = { connection_id: ID, credential: 'cred', access: 'write', all_projects: false, project_ids: [P1] };
const exchange = () => exchangeCode(ACCOUNT, 'https://mcp.example', ID, 'code', 'verifier');

test('one project is named; several, or all, are asked for', async () => {
  answer(200, GRANT);
  assert.deepEqual(await exchange(), { connection: { id: ID, credential: 'cred', access: 'write', projectId: P1 } });
  answer(200, { ...GRANT, project_ids: [P1, P2] });
  assert.deepEqual(await exchange(), { connection: { id: ID, credential: 'cred', access: 'write' } });
  answer(200, { ...GRANT, all_projects: true, project_ids: [] });
  assert.deepEqual(await exchange(), { connection: { id: ID, credential: 'cred', access: 'write' } });
  answer(200, { ...GRANT, all_projects: true, project_ids: [P1] });
  assert.equal(((await exchange()) as any).connection.projectId, undefined);
});

test('an access that is not known is the smaller one', async () => {
  for (const access of ['read', 'admin', undefined]) {
    answer(200, { ...GRANT, access });
    assert.equal(((await exchange()) as any).connection.access, 'read');
  }
});

test('a refused, lost or odd exchange gives no connection', async () => {
  answer(409, { code: 'connection.limit' });
  assert.deepEqual(await exchange(), { refused: 'limit' });
  for (const [status, body] of [
    [400, { code: 'connection.code_invalid' }],
    [409, {}],
    [0, undefined],
    [200, 'not json'],
    [200, { ...GRANT, credential: '' }],
    [200, { ...GRANT, connection_id: 'x' }],
    [200, { ...GRANT, project_ids: [] }],
    [200, { ...GRANT, project_ids: undefined }],
    [200, { ...GRANT, all_projects: undefined }],
    [201, GRANT],
  ] as const) {
    answer(status, body);
    assert.deepEqual(await exchange(), { refused: 'failed' }, JSON.stringify(body));
  }
});

test('the app is reached with the request and the state only', () => {
  assert.equal(appAddress(ACCOUNT, ID, 'a_b-c'), `https://app.example/connect?request=${ID}&state=a_b-c`);
});

test('another try is always a page of this server', () => {
  assert.equal(consentAgain('client_id=a&state=s'), '/authorize?client_id=a&state=s&retry=1');
  assert.equal(consentAgain('client_id=a&retry=1&retry=2'), '/authorize?client_id=a&retry=1');
  for (const query of [undefined, 1, '', 'state=s', 'x'.repeat(5000), '//evil.example', '\\evil']) assert.equal(consentAgain(query), undefined);
  assert.equal(new URL(consentAgain('client_id=a&x=//evil.example\r\nLocation: b')!, 'https://mcp.example').origin, 'https://mcp.example');
});

const PROPS = { v: 2 as const, ownerId: ID, connection: { id: ID, credential: 'cred', access: 'read' as const, projectId: P1 } };

test("only a connection's approval slides, and carries its own id", () => {
  assert.deepEqual(onTokenExchange({ props: PROPS, grantId: 'g' }), {
    newProps: { ...PROPS, grantId: 'g' },
    refreshTokenTTL: IDLE_SECONDS,
    refreshTokenIdleTTL: IDLE_SECONDS,
  });
  for (const props of [{ clientProps: { apiKey: 'k' }, ownerId: 'o' }, undefined, null, {}, { v: 2 }]) {
    assert.equal(isAccountProps(props), false);
    assert.equal(onTokenExchange({ props, grantId: 'g' }), undefined);
  }
});

test('a session has exactly what was granted', () => {
  assert.deepEqual(sessionOptions(PROPS, 'https://api.example'), {
    projects: undefined,
    access: 'read',
    clientOptions: { apiKey: 'cred', baseURL: 'https://api.example', defaultHeaders: { 'X-Graphor-Project': P1 } },
  });
  const { projectId: _one, ...several } = PROPS.connection;
  const options = sessionOptions({ ...PROPS, connection: several }, 'https://api.example');
  assert.equal(options.projects, 'several');
  assert.deepEqual(options.clientOptions.defaultHeaders, {});
});

test('a logo comes from the domain, never from a name', () => {
  assert.equal(logoOf({ redirectHost: 'claude.ai' }), '/brand/claude.svg');
  assert.equal(logoOf({ clientDomain: 'claude.ai', redirectHost: 'localhost' }), '/brand/claude.svg');
  assert.equal(logoOf({ redirectHost: 'www.cursor.com' }), '/brand/cursor.svg');
  assert.equal(logoOf({ redirectHost: 'anysphere.cursor-mcp' }), '/brand/cursor.svg');
  for (const redirectHost of ['localhost', 'evil-claude.ai', 'x.claude.ai', 'claude.ai.evil.example', 'constructor']) {
    assert.equal(logoOf({ redirectHost }), undefined);
  }
  assert.equal(logoOf({ clientDomain: 'evil.example', redirectHost: 'claude.ai' }), undefined);
});
