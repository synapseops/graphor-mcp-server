import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The handler recognises a server by its class: with a second copy of the library, every request fails.
test('the lock file holds one copy of the server library, which the package uses, and the old package for /sse', () => {
  const { packages } = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  const copies = (name: string) => Object.keys(packages).filter((path) => path.endsWith(`node_modules/${name}`));
  assert.deepEqual(copies('@modelcontextprotocol/server'), ['node_modules/@modelcontextprotocol/server']);
  assert.ok(packages['node_modules/graphor-mcp'].dependencies['@modelcontextprotocol/server'], 'graphor-mcp is a version for the old library');
  assert.equal(packages['node_modules/graphor-mcp-v1'].version, '0.30.0');
});
