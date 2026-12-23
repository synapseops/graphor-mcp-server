# Graphor Remote MCP Server

This MCP server is available at:

```
{{cloudflareWorkerUrl}}
```

### Claude.ai

To connect Claude Web to this MCP server:

1. Open Claude Web
2. Go to Settings -> Connectors
3. Click "+ Add Custom Connector"
4. Add the MCP server URL: `{{cloudflareWorkerUrl}}`

### Claude Desktop

Claude Desktop requires using the `mcp-remote` package to connect to remote MCP servers:

1. Edit your Claude Desktop configuration file:
   - macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
   - Windows: `%APPDATA%\Claude\claude_desktop_config.json`
2. Add the following configuration:

```json
{
  "mcpServers": {
    "graphor_api": {
      "command": "npx",
      "args": ["-y", "mcp-remote@latest", "{{cloudflareWorkerUrl}}"]
    }
  }
}
```

3. Restart Claude Desktop to see the MCP server connection (look for the hammer icon)

### Cursor

1. Edit your Cursor MCP configuration file at `~/.cursor/mcp.json`
2. Add the following configuration:

```json
{
  "mcpServers": {
    "graphor_api": {
      "command": "npx",
      "args": ["-y", "mcp-remote@latest", "{{cloudflareWorkerUrl}}"]
    }
  }
}
```

### Windsurf

1. Edit your Windsurf configuration file at `~/.codeium/windsurf/mcp_config.json`
2. Add the following configuration:

```json
{
  "mcpServers": {
    "graphor_api": {
      "command": "npx",
      "args": ["-y", "mcp-remote@latest", "{{cloudflareWorkerUrl}}"]
    }
  }
}
```

## Uploading a file from your computer

This server cannot read your disk. An agent that can run shell commands on your computer, such as Claude Code or Cursor, uploads the file itself:

1. Ask it to send the file to Graphor, for example: "Send ~/Documents/report.pdf to Graphor".
2. It calls `create_upload` and gets a `curl` command. The address in it works for 20 minutes, for that one file, and holds no API key.
3. It runs the command, then calls `finish_upload` to start the ingestion.

Read the path in the command before you approve it, and do not let your client run every `curl` command without asking: this server cannot check which file an agent uploads.

This works on macOS and Linux. Windows is not supported yet, and Claude.ai in a browser or on a phone cannot send an attached file this way. Any client can still send text, with `ingest_file`.

## Troubleshooting

If you encounter issues connecting:

1. Ensure you have Node.js 18 or higher installed
2. Try clearing MCP authentication cache: `rm -rf ~/.mcp-auth`
3. Restart your MCP client application
4. Check client logs for error messages

## Learn More

For more information about MCP:

- [MCP Introduction](https://modelcontextprotocol.io/introduction)
- [mcp-remote package](https://www.npmjs.com/package/mcp-remote)
