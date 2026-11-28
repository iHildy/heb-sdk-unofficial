import { readFileSync } from 'fs';

const TEMPLATE_TOKEN = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

export type SpaPageConfig = {
  signInUrl?: string | null;
  clerkPublishableKey?: string | null;
  clerkFrontendApi?: string | null;
  clerkJwtTemplate?: string | null;
};

/**
 * Replaces `{{TOKEN}}` placeholders in one pass.
 * Tokens with no replacement are removed so a page can never show raw `{{...}}` text.
 * Replacement values are inserted as-is and are not scanned again.
 */
export function applyTemplate(content: string, replacements: Record<string, string> = {}): string {
  return content.replace(TEMPLATE_TOKEN, (_match, key: string) => {
    const value = replacements[key];
    return value == null ? '' : value;
  });
}

/**
 * Renders a page by reading a file and replacing placeholders.
 * @param filePath Path to the HTML template file.
 * @param replacements Map of placeholders (without {{}}) to their values.
 * @returns The rendered HTML content.
 */
export function renderPage(filePath: string, replacements: Record<string, string> = {}): string {
  return applyTemplate(readFileSync(filePath, 'utf8'), replacements);
}

export function spaPageConfigFromEnv(signInUrl?: string | null): SpaPageConfig {
  return {
    signInUrl: signInUrl ?? null,
    clerkPublishableKey: process.env.CLERK_PUBLISHABLE_KEY || null,
    clerkFrontendApi: process.env.CLERK_FRONTEND_URL || null,
    clerkJwtTemplate: process.env.CLERK_JWT_TEMPLATE_NAME || null,
  };
}

function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;');
}

export function buildSpaPageReplacements(config: SpaPageConfig): Record<string, string> {
  const publishableKey = config.clerkPublishableKey || '';
  const frontendApi = config.clerkFrontendApi || '';
  const connectConfig = jsonForScript({
    signInUrl: config.signInUrl ?? null,
    clerkPublishableKey: publishableKey || null,
    clerkFrontendApi: frontendApi || null,
    clerkJwtTemplate: config.clerkJwtTemplate || null,
  });
  const configScript = `<script>window.__connectConfig = ${connectConfig};</script>`;

  const clerkSrc = frontendApi
    ? `${frontendApi}/npm/@clerk/clerk-js@5/dist/clerk.browser.js`
    : 'https://cdn.jsdelivr.net/npm/@clerk/clerk-js@5/dist/clerk.browser.js';
  // ClerkProvider loads Clerk. Do not set onload="onClerkLoad()" — the SPA does not define that function.
  const clerkScript = publishableKey
    ? `<script id="clerkScript" async crossorigin="anonymous" data-clerk-publishable-key="${escapeHtmlAttr(publishableKey)}" data-clerk-frontend-api="${escapeHtmlAttr(frontendApi)}" src="${escapeHtmlAttr(clerkSrc)}"></script>`
    : '';

  return {
    CONFIG_SCRIPT: configScript,
    CLERK_SCRIPT: clerkScript,
    SIGN_IN_URL: '',
  };
}

/**
 * Renders web/dist/index.html with the connect/OAuth config the SPA expects.
 * Every server path that sends this file should go through here.
 */
export function renderSpaPage(filePath: string, config: SpaPageConfig = spaPageConfigFromEnv()): string {
  const replacements = buildSpaPageReplacements(config);
  let html = renderPage(filePath, replacements);
  if (!html.includes('window.__connectConfig =')) {
    html = html.replace('</body>', `${replacements.CONFIG_SCRIPT}\n${replacements.CLERK_SCRIPT}\n</body>`);
  }
  return html;
}
