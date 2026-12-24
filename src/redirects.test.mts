import assert from 'node:assert/strict';
import test from 'node:test';
import { plainClientName } from './client-name.ts';
import { DEFAULT_REDIRECT_RULES, redirectAllowed, unknownRedirectHosts } from './redirects.ts';
import { readFileSync } from 'node:fs';

const allowed = (uri: string) => redirectAllowed(uri, DEFAULT_REDIRECT_RULES);

test('every address that a supported client registers is accepted', () => {
  for (const uri of [
    'https://claude.ai/api/mcp/auth_callback',
    'http://localhost:51234/callback',
    'http://127.0.0.1:51234/callback',
    'https://chatgpt.com/connector_platform_oauth_redirect',
    'https://chatgpt.com/connector/oauth/abc_123',
    // Cursor sends its addresses together, and one unknown address refuses the registration.
    'cursor://anysphere.cursor-mcp/oauth/callback',
    'https://www.cursor.com/agents/mcp/oauth/callback',
    'https://www.cursor.com/bot/mcp/oauth/callback',
    'http://localhost:8787/callback',
    'https://antigravity.google/oauth-callback',
    'https://antigravity.google.com/oauth/callback',
    'http://127.0.0.1:33418',
    'https://vscode.dev/redirect',
  ]) {
    assert.equal(allowed(uri), true, uri);
  }
});

test('a lookalike is refused', () => {
  for (const uri of [
    'https://www.cursor.com/agents/mcp/oauth/callback/',
    'https://www.cursor.com/agents/mcp/oauth/callback?x=1',
    'https://www.cursor.com.evil.example/agents/mcp/oauth/callback',
    'https://cursor.com/agents/mcp/oauth/callback',
    'http://www.cursor.com/agents/mcp/oauth/callback',
    'https://antigravity.google/oauth/callback',
    'https://claude.ai/api/mcp/../mcp/auth_callback',
    'https://user@vscode.dev/redirect',
    'javascript:alert(1)',
  ]) {
    assert.equal(allowed(uri), false, uri);
  }
});

test('the log names the unknown hosts only', () => {
  const uris = ['https://new.example/cb?token=secret', 'https://new.example/other', 'myapp://x/y', 'nonsense', 'https://vscode.dev/redirect'];
  assert.deepEqual(unknownRedirectHosts(uris, DEFAULT_REDIRECT_RULES), ['new.example', 'x', 'invalid']);
});

test('the deployed list is the default list', () => {
  const config = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  const deployed = /"ALLOWED_REDIRECT_URIS": "([^"]+)"/.exec(config)?.[1].split(',');
  assert.deepEqual(deployed, DEFAULT_REDIRECT_RULES);
});

test('only plain client names are shown', () => {
  for (const name of ['Claude Code', 'Visual Studio Code', "Ana's agent (2)"]) assert.equal(plainClientName(name), true, name);
  for (const name of ['Cl\u0430ude', 'Claude\u202e', '\uff23laude', '', '<b>x</b>', 'x'.repeat(101), undefined, 7]) assert.equal(plainClientName(name), false, String(name));
});
