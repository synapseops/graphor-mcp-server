# Graphor Remote MCP Server

The Graphor Remote MCP Server lets you connect AI assistants and agentic frameworks to the [Graphor](https://graphorlm.com) API using the [Model Context Protocol (MCP)](https://modelcontextprotocol.io). It runs on Cloudflare Workers and uses **OAuth** for authentication.

**Server URL:**

```
https://mcp.graphor.workers.dev/mcp
```

It speaks the current protocol (2026-07-28) and the ones from 2025, and keeps no session: each request carries its own approval. `/sse`, the address of an older protocol, is deprecated: it still works, with the tools of `graphor-mcp` 0.30.

> Looking for the local MCP server instead? See the [Local MCP Server](#local-mcp-server) section below or the [graphor-mcp](https://www.npmjs.com/package/graphor-mcp) package.

**Supported clients.** The server completes sign-in only for these redirect targets: Claude (claude.ai, Claude Desktop and mobile through the hosted callback, Claude Code through a local loopback callback), ChatGPT, Cursor, Google Antigravity, VS Code, and any client that uses a local loopback callback (`localhost`, `127.0.0.1` or `[::1]`). The page shows the application and where it returns to: approve only a request you started yourself.

## Local MCP Server

For local MCP clients (e.g. Cursor, VS Code), you can use the [`graphor-mcp`](https://www.npmjs.com/package/graphor-mcp) package which authenticates via API key instead of OAuth.

Install directly using the buttons below:

[![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en-US/install-mcp?name=graphor-mcp&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImdyYXBob3ItbWNwIl0sImVudiI6eyJHUkFQSE9SX0FQSV9LRVkiOiJNeSBBUEkgS2V5In19)
[![Install in VS Code](https://img.shields.io/badge/_-Add_to_VS_Code-blue?style=for-the-badge&logo=data:image/svg%2bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIGZpbGw9Im5vbmUiIHZpZXdCb3g9IjAgMCA0MCA0MCI+PHBhdGggZmlsbD0iI0VFRSIgZmlsbC1ydWxlPSJldmVub2RkIiBkPSJNMzAuMjM1IDM5Ljg4NGEyLjQ5MSAyLjQ5MSAwIDAgMS0xLjc4MS0uNzNMMTIuNyAyNC43OGwtMy40NiAyLjYyNC0zLjQwNiAyLjU4MmExLjY2NSAxLjY2NSAwIDAgMS0xLjA4Mi4zMzggMS42NjQgMS42NjQgMCAwIDEtMS4wNDYtLjQzMWwtMi4yLTJhMS42NjYgMS42NjYgMCAwIDEgMC0yLjQ2M0w3LjQ1OCAyMCA0LjY3IDE3LjQ1MyAxLjUwNyAxNC41N2ExLjY2NSAxLjY2NSAwIDAgMSAwLTIuNDYzbDIuMi0yYTEuNjY1IDEuNjY1IDAgMCAxIDIuMTMtLjA5N2w2Ljg2MyA1LjIwOUwyOC40NTIuODQ0YTIuNDg4IDIuNDg4IDAgMCAxIDEuODQxLS43MjljLjM1MS4wMDkuNjk5LjA5MSAxLjAxOS4yNDVsOC4yMzYgMy45NjFhMi41IDIuNSAwIDAgMSAxLjQxNSAyLjI1M3YuMDk5LS4wNDVWMzMuMzd2LS4wNDUuMDk1YTIuNTAxIDIuNTAxIDAgMCAxLTEuNDE2IDIuMjU3bC04LjIzNSAzLjk2MWEyLjQ5MiAyLjQ5MiAwIDAgMS0xLjA3Ny4yNDZabS43MTYtMjguOTQ3LTExLjk0OCA5LjA2MiAxMS45NTIgOS4wNjUtLjAwNC0xOC4xMjdaIi8+PC9zdmc+)](https://vscode.stainless.com/mcp/%7B%22name%22%3A%22graphor-mcp%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22graphor-mcp%22%5D%2C%22env%22%3A%7B%22GRAPHOR_API_KEY%22%3A%22My%20API%20Key%22%7D%7D)

Or manually add it to your MCP client's configuration:

```json
{
  "mcpServers": {
    "graphor_api": {
      "command": "npx",
      "args": ["-y", "graphor-mcp@latest"],
      "env": {
        "GRAPHOR_API_KEY": "grlm-your_api_key_here"
      }
    }
  }
}
```

> Note: You can get your API key from [graphorlm.com](https://graphorlm.com).

## Remote MCP Server

For web-based AI clients (e.g. Claude.ai) or agentic frameworks (e.g. LangChain, CrewAI) that cannot run local `npx` processes, use the hosted remote MCP server. A browser window opens the first time: you sign in to Graphor and choose the projects to share, and whether the application may change them. Your AI application never sees your password or an API key. You can see and end each connection in your Graphor account, under **Connected apps**. The same page also takes an API key, if you prefer.

### Claude.ai

1. Go to **Settings > Connectors > Add custom connector**
2. Fill in the **Name** (e.g. "Graphor")
3. Set the **Remote MCP server URL** to:

```
https://mcp.graphor.workers.dev/mcp
```

4. A page asks you to approve the connection. Continue with Graphor, sign in, and choose what to share
5. Once authenticated, Graphor tools will be available in your conversations

### Claude Desktop

Add the following to your Claude Desktop configuration file (Settings > Developer > Edit Config):

```json
{
  "mcpServers": {
    "graphor_api": {
      "command": "npx",
      "args": ["mcp-remote", "https://mcp.graphor.workers.dev/mcp"]
    }
  }
}
```

When you open Claude Desktop, a browser window will open for you to approve the connection. After that, the Graphor tools will appear in the bottom right of your conversation.

### Cursor

Add the following to your Cursor MCP configuration (Settings > Tools & MCP > New MCP Server):

```json
{
  "mcpServers": {
    "graphor_api": {
      "command": "npx",
      "args": ["mcp-remote", "https://mcp.graphor.workers.dev/mcp"]
    }
  }
}
```

### Agentic Workflows (LangChain, CrewAI, etc.)

For agentic frameworks that support MCP, connect to the remote server over Streamable HTTP:

**LangChain (Python):**

```python
from langchain_mcp_adapters.client import MultiServerMCPClient

async with MultiServerMCPClient(
    {
        "graphor": {
            "url": "https://mcp.graphor.workers.dev/mcp",
            "transport": "streamable_http",
        }
    }
) as client:
    tools = client.get_tools()
    # Use tools with your LangChain agent
```

**LangChain (TypeScript):**

```typescript
import { MultiServerMCPClient } from "@langchain/mcp-adapters";

const client = new MultiServerMCPClient({
  graphor: {
    url: "https://mcp.graphor.workers.dev/mcp",
    transport: "http",
  }
});

const tools = await client.getTools();
// Use tools with your LangChain agent
```

> Note: The OAuth flow will open a browser window on first connection. For headless environments, you may need to complete the OAuth flow beforehand or use [`mcp-remote`](https://www.npmjs.com/package/mcp-remote) as a local proxy.

### Any MCP-compatible Client

For any client that supports remote MCP servers, use the URL:

```
https://mcp.graphor.workers.dev/mcp
```

For clients that only support `stdio` transport, use [`mcp-remote`](https://www.npmjs.com/package/mcp-remote) as a bridge:

```json
{
  "mcpServers": {
    "graphor_api": {
      "command": "npx",
      "args": ["mcp-remote", "https://mcp.graphor.workers.dev/mcp"]
    }
  }
}
```

## Troubleshooting

If you run into issues connecting, try the following. If a connector that used to work stops, remove it from your client and add it again: that starts a new approval.

1. **Restart your client** (Claude Desktop, Cursor, etc.)

2. **Test the connection directly** on the command line:

```bash
npx mcp-remote https://mcp.graphor.workers.dev/mcp
```

3. **Clear the OAuth cache** if authentication seems stuck:

```bash
rm -rf ~/.mcp-auth
```

## Self-hosting

You can deploy your own instance of this server to Cloudflare Workers.

### One-click deploy

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/synapseops/graphor-typescript-sdk/tree/main/packages/mcp-server/cloudflare-worker)

### Manual deploy

1. Clone this repository and install the locked dependencies:

```bash
npm ci
```

   `npm run check` runs the type check, the unit tests, and a whole sign-in with the official clients of each protocol against a local server.

   To ship a newer `graphor-mcp`, run `npm install --save-exact graphor-mcp@latest` and commit `package.json` and `package-lock.json`. `graphor-mcp-v1` stays at 0.30.0: it serves `/sse` only.

2. Create the KV namespace:

```bash
npx wrangler@latest kv namespace create remote-mcp-server-oauth-kv
```

3. Add the KV namespace ID to `wrangler.jsonc`

4. Deploy:

```bash
npm run deploy
```

### Sign-in

The `SIGN_IN` variable in `wrangler.jsonc` says what the approval page asks for:

| `SIGN_IN` | The page |
|---|---|
| `key` (the default when it is not set) | asks for a Graphor API key |
| `account` | sends the user to Graphor, where they sign in and choose the projects to share |
| `both` | the same as `account`, with a link to use an API key instead |

`account` and `both` also need `APP_URL`, `CONNECT_API_URL` and the `CONNECT_SECRET` secret (`npx wrangler secret put CONNECT_SECRET`), and work only on a server that Graphor knows. Without them, `both` asks for a key and `account` answers that the server is not configured. Connections that already exist keep working when the variable changes.

### What a server without sessions changes

- **A client that closes the connection ends this server's call to Graphor** within about 10 seconds. A client of the 2025 protocols that only sends a cancel message, and keeps the connection open, does not: the message arrives in another request, which knows nothing of the first.
- **Going back to a version with sessions** makes the clients that connected meanwhile fail until their users connect again: the older code asks for a session id that they never got.

### Web pages that may call the server

A page in a browser may call `/mcp` only from this server's own address, `localhost`, or a host in `ALLOWED_ORIGIN_HOSTS`. Programs that send no `Origin` header are not affected.

### Local development

```bash
npm install
npm run dev
```

The server will be available at [`http://localhost:8787/`](http://localhost:8787/).

To test with the [MCP Inspector](https://modelcontextprotocol.io/docs/tools/inspector):

1. Run `npx @modelcontextprotocol/inspector`
2. Switch Transport Type to `Streamable HTTP` and enter `http://localhost:8787/mcp`
3. Click "Connect" and log in through the OAuth screen
