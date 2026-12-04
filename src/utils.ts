// Helper to generate the layout
import { html, raw } from 'hono/html';
import type { HtmlEscapedString } from 'hono/utils/html';
import { marked } from 'marked';
import type { ConsentDescription } from '@cloudflare/workers-oauth-provider';
import { env } from 'cloudflare:workers';
import { ServerConfig, ClientProperty } from '.';

export const layout = (
  content: HtmlEscapedString | Promise<HtmlEscapedString> | string,
  title: string,
  config: ServerConfig,
) => html`
  <!doctype html>
  <html lang="en">
    <head>
      <meta charset="UTF-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <meta name="referrer" content="no-referrer" />
      <title>${title} - ${config.orgName} MCP server</title>
      <style>
        body { margin: 0; background: #f9fafb; color: #1f2937; font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; line-height: 1.6; display: flex; flex-direction: column; min-height: 100vh; }
        main { flex: 1; width: 100%; max-width: 56rem; margin: 0 auto; padding: 2rem 1rem 3rem; box-sizing: border-box; }
        footer { background: #f3f4f6; padding: 1.5rem 1rem; text-align: center; color: #4b5563; }
        .card { max-width: 28rem; margin: 0 auto; background: #fff; padding: 2rem; border-radius: 0.5rem; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1); }
        .card h1 { font-size: 1.5rem; margin: 0 0 1rem; }
        .client { background: #f3f4f6; border-radius: 0.375rem; padding: 0.75rem 1rem; margin: 1rem 0; }
        .client dt { font-size: 0.8rem; color: #6b7280; text-transform: uppercase; letter-spacing: 0.04em; }
        .client dd { margin: 0 0 0.5rem; font-weight: 600; word-break: break-all; }
        .warning { background: #fffbeb; border-left: 4px solid #f59e0b; padding: 0.75rem 1rem; margin: 1rem 0; }
        label { display: block; font-size: 0.875rem; font-weight: 500; margin-bottom: 0.25rem; }
        input, select { width: 100%; box-sizing: border-box; padding: 0.5rem 0.75rem; border: 1px solid #d1d5db; border-radius: 0.375rem; font-size: 1rem; }
        button { width: 100%; padding: 0.75rem 1rem; border-radius: 0.375rem; font-size: 1rem; font-weight: 500; cursor: pointer; margin-top: 0.75rem; }
        button.primary { background: #3498db; color: #fff; border: 0; }
        button.secondary { background: #fff; color: #374151; border: 1px solid #d1d5db; }
        .markdown h1 { font-size: 2.25rem; margin-bottom: 1rem; line-height: 1.2; }
        .markdown h2 { font-size: 1.5rem; margin: 1.5rem 0 0.75rem; }
        .markdown h3 { font-size: 1.25rem; margin: 1.25rem 0 0.5rem; }
        .markdown p, .markdown li { font-size: 1.125rem; color: #4a5568; }
        .markdown a { color: #3498db; text-decoration: none; }
        .markdown pre { background: #f7fafc; padding: 1rem; border-radius: 0.375rem; overflow-x: auto; }
        .markdown code { font-family: monospace; font-size: 0.875rem; }
      </style>
    </head>
    <body>
      <main>${content}</main>
      <footer>
        <p>&copy; ${new Date().getFullYear()} ${config.orgName}. All rights reserved.</p>
      </footer>
    </body>
  </html>
`;

export const homeContent = async (req: Request): Promise<HtmlEscapedString> => {
  // We have the README symlinked into the static directory, so we can fetch it
  // and render it into HTML
  const origin = new URL(req.url).origin;
  const res = await env.ASSETS.fetch(`${origin}/home.md`);
  let markdown = await res.text();
  markdown = markdown.replaceAll('{{cloudflareWorkerUrl}}', origin + '/sse');
  const content = await marked(markdown);
  return html` <div class="max-w-4xl mx-auto markdown">${raw(content)}</div> `;
};

export const renderErrorContent = (message: string) => html`
  <div class="card">
    <h1>Authorization failed</h1>
    <p>${message}</p>
    <p>Start again from your MCP client.</p>
  </div>
`;

/**
 * The consent page. Every value in `description` may come from the client (dynamic
 * registration), so it is only ever interpolated through `html`, which escapes it.
 */
export const renderConsentScreen = (config: ServerConfig, description: ConsentDescription, handle: string) => {
  const renderField = (field: ClientProperty) => {
    if (field.type === 'select' && field.options) {
      return html`
        <div>
          <label for="${`clientopt_${field.key}`}">${field.label}</label>
          <select id="${`clientopt_${field.key}`}" name="${`clientopt_${field.key}`}" ${field.required ? 'required' : ''}>
            ${field.options.map(
              (opt: { label: string; value: string }) =>
                html`<option value="${opt.value}" ${field.default === opt.value ? 'selected' : ''}>${opt.label}</option>`,
            )}
          </select>
        </div>
      `;
    }
    return html`
      <div>
        <label for="${`clientopt_${field.key}`}">${field.label}</label>
        <input
          type="${field.type}"
          id="${`clientopt_${field.key}`}"
          name="${`clientopt_${field.key}`}"
          autocomplete="off"
          ${field.required ? 'required' : ''}
          ${field.placeholder ? html`placeholder="${field.placeholder}"` : ''}
        />
      </div>
    `;
  };

  return html`
    <div class="card">
      <h1>Connect an application to ${config.orgName}</h1>
      <p>An application is asking for access to your ${config.orgName} account through this MCP server.</p>
      <dl class="client">
        <dt>Application</dt>
        <dd>${description.clientName}</dd>
        ${description.clientDomain ? html`<dt>Verified domain</dt><dd>${description.clientDomain}</dd>` : ''}
        <dt>Access will be sent to</dt>
        <dd>${description.redirectHost}</dd>
        <dt>Redirect address</dt>
        <dd>${description.redirectUri}</dd>
      </dl>
      ${description.redirectIsLoopback ?
        html`<div class="warning">
          This address is on your own computer. Any program running on it could receive the access.
          Continue only if you started this connection from a local MCP client.
        </div>`
      : ''}
      <div class="warning">
        Only continue if you started this connection yourself and recognise the application and the
        address above. Anyone who receives this access can read and change your ${config.orgName} data.
      </div>
      <form action="/approve" method="POST">
        <input type="hidden" name="handle" value="${handle}" />
        ${config.clientProperties.map(renderField)}
        <button type="submit" name="action" value="approve" class="primary">Approve</button>
        <button type="submit" name="action" value="deny" class="secondary" formnovalidate>Deny</button>
      </form>
    </div>
  `;
};
