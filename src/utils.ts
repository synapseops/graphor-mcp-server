// Helper to generate the layout
import { html, raw } from 'hono/html';
import type { HtmlEscapedString } from 'hono/utils/html';
import { marked } from 'marked';
import type { ConsentDescription } from '@cloudflare/workers-oauth-provider';
import { env } from 'cloudflare:workers';
import { ServerConfig, ClientProperty } from '.';
import { logoOf } from './connect';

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
        @font-face { font-family: Onest; src: url('/brand/onest-latin-wght-normal.woff2') format('woff2'); font-weight: 100 900; font-display: swap; }
        * { box-sizing: border-box; }
        body { margin: 0; background: #fafafa; color: #4a4058; font-family: Onest, system-ui, sans-serif; font-size: 14px; line-height: 1.5; -webkit-font-smoothing: antialiased; }
        main { width: 100%; max-width: 56rem; margin: 0 auto; padding: 32px 16px 48px; }
        main.consent { min-height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center; }
        .logo { height: 22px; width: auto; margin-bottom: 24px; }
        .card { width: 100%; max-width: 440px; background: #fff; border: 1px solid #e4e1e9; border-radius: 16px; overflow: hidden; }
        .card h1 { font-size: 23px; line-height: 1.2; font-weight: 600; color: #221a2e; margin: 0; overflow-wrap: anywhere; text-wrap: balance; }
        .head { padding: 32px 24px 24px; text-align: center; }
        .pair { display: flex; align-items: center; justify-content: center; gap: 12px; margin-bottom: 16px; color: #a99fb5; }
        .tile { display: flex; align-items: center; justify-content: center; width: 44px; height: 44px; border-radius: 12px; border: 1px solid #e4e1e9; background: #fff; color: #221a2e; font-size: 17px; font-weight: 600; }
        .tile img { width: 26px; height: 26px; }
        .tile img.full { width: 100%; height: 100%; }
        .tile.own { background: #f9eff3; border-color: #f9eff3; }
        .tile.own img { width: auto; height: 22px; }
        .facts { margin: 8px 0 0; color: #6e6279; font-size: 12px; }
        .facts b { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 400; color: #4a4058; overflow-wrap: anywhere; }
        .body { border-top: 1px solid #e4e1e9; padding: 24px; display: flex; flex-direction: column; gap: 16px; }
        .body p { margin: 0; }
        .warning { background: #fdf8ec; color: #8a5300; border-radius: 8px; padding: 8px 12px; font-size: 12px; font-weight: 500; }
        details { font-size: 12px; color: #6e6279; }
        summary { cursor: pointer; }
        details code { display: block; margin-top: 4px; overflow-wrap: anywhere; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
        form { display: flex; flex-direction: column; gap: 16px; margin: 0; }
        label { display: block; font-size: 13px; font-weight: 500; color: #5c5169; margin-bottom: 4px; }
        input, select { width: 100%; height: 36px; padding: 0 12px; border: 1px solid #e4e1e9; border-radius: 8px; font: inherit; color: #221a2e; background: #fff; }
        .actions { display: grid; grid-template-columns: 2fr 3fr; gap: 8px; }
        button { height: 36px; border-radius: 8px; font: 500 13px/1 Onest, system-ui, sans-serif; cursor: pointer; padding: 0 12px; white-space: nowrap; }
        button.primary { background: #9b2587; color: #fff; border: 1px solid #9b2587; }
        button.secondary { background: #fff; color: #221a2e; border: 1px solid #e4e1e9; }
        input:focus-visible, select:focus-visible, button:focus-visible, a:focus-visible, summary:focus-visible { outline: 2px solid #9b2587; outline-offset: 2px; }
        .other { text-align: center; font-size: 12px; }
        a { color: #9b2587; }
        .markdown h1 { font-size: 2.25rem; margin-bottom: 1rem; line-height: 1.2; }
        .markdown h2 { font-size: 1.5rem; margin: 1.5rem 0 0.75rem; }
        .markdown h3 { font-size: 1.25rem; margin: 1.25rem 0 0.5rem; }
        .markdown p, .markdown li { font-size: 1rem; }
        .markdown a { color: #9b2587; text-decoration: none; }
        .markdown pre { background: #f4f2f6; padding: 1rem; border-radius: 0.375rem; overflow-x: auto; }
        .markdown code { font-family: monospace; font-size: 0.875rem; }
      </style>
    </head>
    <body>
      <main class="${title === 'Authorization' ? 'consent' : ''}">
        <img class="logo" src="/brand/graphor-logo.webp" alt="${config.orgName}" />
        ${content}
      </main>
    </body>
  </html>
`;

export const homeContent = async (req: Request): Promise<HtmlEscapedString> => {
  // We have the README symlinked into the static directory, so we can fetch it
  // and render it into HTML
  const origin = new URL(req.url).origin;
  const res = await env.ASSETS.fetch(`${origin}/home.md`);
  let markdown = await res.text();
  markdown = markdown.replaceAll('{{cloudflareWorkerUrl}}', origin + '/mcp');
  const content = await marked(markdown);
  return html` <div class="max-w-4xl mx-auto markdown">${raw(content)}</div> `;
};

export const renderErrorContent = (message: string) => html`
  <div class="card">
    <div class="head">
      <h1>Not connected</h1>
      <p class="facts">${message}</p>
    </div>
  </div>
`;

export type ConsentChoices = {
  /** The page asks for an API key instead of sending the user to sign in. */
  useKey: boolean;
  /** This page again with the key field, while keys are still offered. */
  keyAddress?: string;
  /** The page's own query, for another try. */
  query: string;
  retry: boolean;
};

/**
 * The consent page. Every value in `description` may come from the client (dynamic
 * registration), so it is only ever interpolated through `html`, which escapes it.
 */
export const renderConsentScreen = (
  config: ServerConfig,
  description: ConsentDescription,
  handle: string,
  { useKey, keyAddress, query, retry }: ConsentChoices,
) => {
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

  const logo = logoOf(description);
  // OpenAI's file carries its clear space inside, so it fills the tile.
  const tile = logo ? html`<img class="${logo.includes('openai') ? 'full' : ''}" src="${logo}" alt="" />` : [...description.clientName][0]?.toUpperCase();
  const verified = description.clientDomain && description.clientDomain !== description.redirectHost;

  return html`
    <div class="card">
      <div class="head">
        <div class="pair" aria-hidden="true">
          <span class="tile">${tile}</span><span>&#8644;</span
          ><span class="tile own"><img src="/brand/graphor-symbol.svg" alt="" /></span>
        </div>
        <h1>Connect ${description.clientName} to ${config.orgName}</h1>
        <p class="facts">
          Access goes to <b>${description.redirectHost}</b>
          ${verified ? html`<br />Application of <b>${description.clientDomain}</b>` : ''}
        </p>
      </div>
      <form class="body" action="/approve" method="POST">
        ${retry ? html`<p role="alert">This is taking longer than usual. Continue again. If it repeats, check that this browser accepts cookies.</p>` : ''}
        <!-- Enter presses a form's first button: this one, and not Cancel. -->
        <button type="submit" name="action" value="${useKey ? 'approve' : 'account'}" hidden tabindex="-1"></button>
        <input type="hidden" name="handle" value="${handle}" />
        <input type="hidden" name="query" value="${query}" />
        ${useKey ? config.clientProperties.map(renderField) : html`<p>Next, you sign in to ${config.orgName} and choose what to share.</p>`}
        <div class="warning">
          ${description.redirectIsLoopback ?
            html`This address is on your own computer, and any program running on it could receive the access. `
          : ''}Continue only if you started this connection yourself.${useKey ? html` Whoever receives it can read and change your ${config.orgName} data.` : ''}
        </div>
        <details>
          <summary>Technical details</summary>
          <code>${description.redirectUri}</code>
        </details>
        <div class="actions">
          <button type="submit" name="action" value="deny" class="secondary" formnovalidate>Cancel</button>
          <button type="submit" name="action" value="${useKey ? 'approve' : 'account'}" class="primary">
            ${useKey ? 'Approve' : `Continue with ${config.orgName}`}
          </button>
        </div>
        ${keyAddress ? html`<div class="other"><a href="${keyAddress}">Use an API key instead</a></div>` : ''}
      </form>
    </div>
  `;
};
