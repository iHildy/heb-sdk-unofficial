import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const PLACEHOLDER = /\{\{\s*[A-Za-z0-9_]+\s*\}\}/;
const CODE_CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const PUBLISHABLE_KEY = 'pk_test_example';
const FRONTEND_API = 'https://clerk.example.com';
const JWT_TEMPLATE = 'heb-mcp';
const SIGN_IN_URL = 'https://sign-in.example.com/login';

function restoreEnv(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function assertNoTemplatePlaceholders(html, label) {
  const match = html.match(PLACEHOLDER);
  assert.equal(match, null, `${label} leaked template token ${match?.[0] ?? ''}`);
}

function readConnectConfig(html) {
  const match = html.match(/<script>window\.__connectConfig = ([\s\S]*?);<\/script>/);
  assert.ok(match, 'missing window.__connectConfig script');
  return JSON.parse(match[1]);
}

async function reservePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const { port } = address;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

function createMockResponse(locals) {
  return {
    locals: { ...locals },
    statusCode: 200,
    body: undefined,
    redirected: undefined,
    headers: {},
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    send(body) {
      this.body = body;
      return this;
    },
    redirect(url) {
      this.statusCode = 302;
      this.redirected = url;
      return this;
    },
  };
}

test('template rendering never leaves {{placeholders}} and keeps replacement text intact', async () => {
  const { applyTemplate, renderSpaPage } = await import('../packages/heb-mcp/dist/utils.js');
  const rendered = applyTemplate(
    '<p>{{CONFIG_SCRIPT}}</p>{{CLERK_SCRIPT}}{{SIGN_IN_URL}}{{UNKNOWN}}',
    {
      CONFIG_SCRIPT: 'value with $& and {{CLERK_SCRIPT}}',
      CLERK_SCRIPT: '<script id="clerkScript"></script>',
      SIGN_IN_URL: '',
    },
  );
  assert.equal(rendered, '<p>value with $& and {{CLERK_SCRIPT}}</p><script id="clerkScript"></script>');
  assert.equal(PLACEHOLDER.test(rendered.replace('{{CLERK_SCRIPT}}', '')), false);

  const rawShell = await readFile(new URL('../packages/heb-mcp/web/dist/index.html', import.meta.url), 'utf8');
  assert.match(rawShell, /\{\{CONFIG_SCRIPT\}\}/);
  assert.match(rawShell, /\{\{CLERK_SCRIPT\}\}/);

  const previousKey = process.env.CLERK_PUBLISHABLE_KEY;
  const previousFrontend = process.env.CLERK_FRONTEND_URL;
  const previousTemplate = process.env.CLERK_JWT_TEMPLATE_NAME;
  process.env.CLERK_PUBLISHABLE_KEY = PUBLISHABLE_KEY;
  process.env.CLERK_FRONTEND_URL = FRONTEND_API;
  process.env.CLERK_JWT_TEMPLATE_NAME = JWT_TEMPLATE;
  try {
    const html = renderSpaPage(new URL('../packages/heb-mcp/web/dist/index.html', import.meta.url).pathname, {
      signInUrl: 'https://sign-in.example.com/login?redirect_url=https%3A%2F%2Fmcp.example%2Fauthorize%3Fstate%3Dabc',
      clerkPublishableKey: PUBLISHABLE_KEY,
      clerkFrontendApi: FRONTEND_API,
      clerkJwtTemplate: JWT_TEMPLATE,
    });
    assertNoTemplatePlaceholders(html, 'renderSpaPage');
    assert.equal(html.includes('onClerkLoad'), false);
    const config = readConnectConfig(html);
    assert.equal(config.clerkPublishableKey, PUBLISHABLE_KEY);
    assert.equal(config.clerkFrontendApi, FRONTEND_API);
    assert.equal(config.clerkJwtTemplate, JWT_TEMPLATE);
    assert.match(config.signInUrl, /state%3Dabc/);
    assert.match(html, /https:\/\/clerk\.example\.com\/npm\/@clerk\/clerk-js@5\/dist\/clerk\.browser\.js/);

    const hostile = renderSpaPage(new URL('../packages/heb-mcp/web/dist/index.html', import.meta.url).pathname, {
      signInUrl: 'https://sign-in.example.com/login?q=</script><script>alert(1)</script>',
      clerkPublishableKey: PUBLISHABLE_KEY,
      clerkFrontendApi: FRONTEND_API,
      clerkJwtTemplate: JWT_TEMPLATE,
    });
    assert.equal(hostile.includes('</script><script>alert'), false);
    assert.equal(
      readConnectConfig(hostile).signInUrl,
      'https://sign-in.example.com/login?q=</script><script>alert(1)</script>',
    );
  } finally {
    restoreEnv('CLERK_PUBLISHABLE_KEY', previousKey);
    restoreEnv('CLERK_FRONTEND_URL', previousFrontend);
    restoreEnv('CLERK_JWT_TEMPLATE_NAME', previousTemplate);
  }
});

test('signed-in authorize redirects the OAuth client back with a code', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'heb-mcp-oauth-'));
  const previous = {
    tokens: process.env.MCP_OAUTH_TOKENS_FILE,
    clients: process.env.MCP_OAUTH_CLIENTS_FILE,
    key: process.env.HEB_SESSION_ENCRYPTION_KEY,
    publishable: process.env.CLERK_PUBLISHABLE_KEY,
    frontend: process.env.CLERK_FRONTEND_URL,
    template: process.env.CLERK_JWT_TEMPLATE_NAME,
    scopes: process.env.MCP_OAUTH_SCOPES,
  };
  process.env.MCP_OAUTH_TOKENS_FILE = join(dataDir, 'tokens.json');
  process.env.MCP_OAUTH_CLIENTS_FILE = join(dataDir, 'clients.json');
  process.env.HEB_SESSION_ENCRYPTION_KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
  process.env.CLERK_PUBLISHABLE_KEY = PUBLISHABLE_KEY;
  process.env.CLERK_FRONTEND_URL = FRONTEND_API;
  process.env.CLERK_JWT_TEMPLATE_NAME = JWT_TEMPLATE;
  process.env.MCP_OAUTH_SCOPES = 'mcp:tools';

  try {
    const { ClerkOAuthProvider } = await import('../packages/heb-mcp/dist/oauth.js');
    const resource = new URL('http://127.0.0.1:3999/mcp');
    const provider = new ClerkOAuthProvider({ publicUrl: resource });
    const client = {
      client_id: 'client-1',
      redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
    };
    const params = {
      state: 'state-1',
      scopes: ['mcp:tools'],
      redirectUri: client.redirect_uris[0],
      codeChallenge: CODE_CHALLENGE,
      resource,
    };

    const authed = createMockResponse({ clerkAuth: { userId: 'user_1' } });
    await provider.authorize(client, params, authed);
    assert.equal(authed.statusCode, 302);
    const redirected = new URL(authed.redirected);
    assert.equal(`${redirected.origin}${redirected.pathname}`, 'https://claude.ai/api/mcp/auth_callback');
    assert.equal(redirected.searchParams.get('state'), 'state-1');
    const code = redirected.searchParams.get('code');
    assert.ok(code);
    const tokens = await provider.exchangeAuthorizationCode(client, code, undefined, params.redirectUri, resource);
    assert.equal(tokens.token_type, 'bearer');
    assert.ok(tokens.access_token);

    const signInUrl = 'https://sign-in.example.com/login?redirect_url=http%3A%2F%2F127.0.0.1%3A3999%2Fauthorize%3Fstate%3Dstate-1';
    const anon = createMockResponse({ clerkSignInUrl: signInUrl });
    await provider.authorize(client, params, anon);
    assert.equal(anon.redirected, undefined);
    assert.equal(anon.statusCode, 200);
    assert.match(anon.headers['content-type'], /text\/html/);
    assertNoTemplatePlaceholders(anon.body, 'authorize interstitial');
    assert.equal(anon.body.includes('onClerkLoad'), false);
    const config = readConnectConfig(anon.body);
    assert.equal(config.signInUrl, signInUrl);
    assert.equal(config.clerkPublishableKey, PUBLISHABLE_KEY);
  } finally {
    restoreEnv('MCP_OAUTH_TOKENS_FILE', previous.tokens);
    restoreEnv('MCP_OAUTH_CLIENTS_FILE', previous.clients);
    restoreEnv('HEB_SESSION_ENCRYPTION_KEY', previous.key);
    restoreEnv('CLERK_PUBLISHABLE_KEY', previous.publishable);
    restoreEnv('CLERK_FRONTEND_URL', previous.frontend);
    restoreEnv('CLERK_JWT_TEMPLATE_NAME', previous.template);
    restoreEnv('MCP_OAUTH_SCOPES', previous.scopes);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('remote sign-in pages fill the SPA shell for every OAuth client entry', async (t) => {
  const { decideOAuthInterstitialNavigation } = await import('../packages/heb-mcp/web/src/oauthNavigation.ts');
  const sampleAuthorizeUrl = 'http://127.0.0.1:3000/authorize?response_type=code&client_id=claude&redirect_uri=https%3A%2F%2Fclaude.ai%2Fapi%2Fmcp%2Fauth_callback&code_challenge=abc&code_challenge_method=S256&state=xyz&resource=http%3A%2F%2F127.0.0.1%3A3000%2Fmcp&scope=mcp%3Atools';
  const waiting = decideOAuthInterstitialNavigation({
    isLoaded: false,
    hasUser: true,
    signInUrl: SIGN_IN_URL,
    currentUrl: sampleAuthorizeUrl,
  });
  assert.deepEqual(waiting, { type: 'wait' });

  const reload = decideOAuthInterstitialNavigation({
    isLoaded: true,
    hasUser: true,
    signInUrl: SIGN_IN_URL,
    currentUrl: sampleAuthorizeUrl,
    now: 42,
  });
  assert.equal(reload.type, 'reload');
  const reloaded = new URL(reload.url);
  assert.equal(reloaded.pathname, '/authorize');
  assert.equal(reloaded.searchParams.get('client_id'), 'claude');
  assert.equal(reloaded.searchParams.get('redirect_uri'), 'https://claude.ai/api/mcp/auth_callback');
  assert.equal(reloaded.searchParams.get('state'), 'xyz');
  assert.equal(reloaded.searchParams.get('code_challenge'), 'abc');
  assert.equal(reloaded.searchParams.get('resource'), 'http://127.0.0.1:3000/mcp');
  assert.equal(reloaded.searchParams.get('_t'), '42');

  const signInTarget = 'https://sign-in.example.com/login?redirect_url=http%3A%2F%2F127.0.0.1%3A3000%2Fauthorize%3Fstate%3Dxyz';
  const redirect = decideOAuthInterstitialNavigation({
    isLoaded: true,
    hasUser: false,
    signInUrl: signInTarget,
    currentUrl: sampleAuthorizeUrl,
  });
  assert.deepEqual(redirect, { type: 'redirect', url: signInTarget });

  const openSignIn = decideOAuthInterstitialNavigation({
    isLoaded: true,
    hasUser: false,
    signInUrl: null,
    currentUrl: sampleAuthorizeUrl,
  });
  assert.deepEqual(openSignIn, { type: 'open-sign-in', forceRedirectUrl: sampleAuthorizeUrl });

  const dataDir = await mkdtemp(join(tmpdir(), 'heb-mcp-signin-'));
  const port = await reservePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['packages/heb-mcp/dist/server.js'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      MCP_MODE: 'remote',
      PORT: String(port),
      MCP_SERVER_URL: baseUrl,
      MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL: '1',
      HEB_SESSION_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      HEB_SESSION_STORE_DIR: join(dataDir, 'sessions'),
      MCP_OAUTH_CLIENTS_FILE: join(dataDir, 'clients.json'),
      MCP_OAUTH_TOKENS_FILE: join(dataDir, 'tokens.json'),
      CLERK_PUBLISHABLE_KEY: PUBLISHABLE_KEY,
      CLERK_FRONTEND_URL: FRONTEND_API,
      CLERK_JWT_TEMPLATE_NAME: JWT_TEMPLATE,
      CLERK_SIGN_IN_URL: SIGN_IN_URL,
      MCP_OAUTH_SCOPES: 'mcp:tools',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  t.after(async () => {
    child.kill('SIGTERM');
    await rm(dataDir, { recursive: true, force: true });
  });

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`MCP server did not start:\n${stderr}`)), 10_000);
    child.stderr.on('data', () => {
      if (stderr.includes('Streamable HTTP server listening')) {
        clearTimeout(timeout);
        resolve();
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`MCP server exited before startup with code ${code}:\n${stderr}`));
    });
  });

  const registered = await fetch(`${baseUrl}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Claude',
      redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });
  const registeredText = await registered.text();
  assert.equal(registered.status, 201, registeredText);
  const client = JSON.parse(registeredText);

  const authorizeUrl = new URL('/authorize', baseUrl);
  authorizeUrl.searchParams.set('response_type', 'code');
  authorizeUrl.searchParams.set('client_id', client.client_id);
  authorizeUrl.searchParams.set('redirect_uri', 'https://claude.ai/api/mcp/auth_callback');
  authorizeUrl.searchParams.set('code_challenge', CODE_CHALLENGE);
  authorizeUrl.searchParams.set('code_challenge_method', 'S256');
  authorizeUrl.searchParams.set('state', 'from-claude');
  authorizeUrl.searchParams.set('scope', 'mcp:tools');
  authorizeUrl.searchParams.set('resource', `${baseUrl}/mcp`);

  const pages = [
    ['/connect', '/connect'],
    ['/extension-auth-success', '/extension-auth-success'],
    ['/index.html', '/index.html'],
    [authorizeUrl.pathname + authorizeUrl.search, '/authorize'],
  ];

  for (const [path, pathname] of pages) {
    const response = await fetch(`${baseUrl}${path}`, { redirect: 'manual' });
    const html = await response.text();
    assert.equal(response.status, 200, `${path} -> ${response.status} ${html.slice(0, 180)}`);
    assert.match(response.headers.get('content-type') ?? '', /text\/html/);
    assertNoTemplatePlaceholders(html, path);
    assert.equal(html.includes('onClerkLoad'), false, path);
    const config = readConnectConfig(html);
    assert.equal(config.clerkPublishableKey, PUBLISHABLE_KEY, path);
    assert.equal(config.clerkFrontendApi, FRONTEND_API, path);
    assert.equal(config.clerkJwtTemplate, JWT_TEMPLATE, path);
    const signIn = new URL(config.signInUrl);
    assert.equal(signIn.origin, 'https://sign-in.example.com');
    const returnTo = new URL(signIn.searchParams.get('redirect_url'));
    assert.equal(returnTo.origin, baseUrl);
    assert.equal(returnTo.pathname, pathname);
    if (pathname === '/authorize') {
      assert.equal(returnTo.searchParams.get('client_id'), client.client_id);
      assert.equal(returnTo.searchParams.get('state'), 'from-claude');
      assert.equal(returnTo.searchParams.get('redirect_uri'), 'https://claude.ai/api/mcp/auth_callback');
    }

    const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1]);
    assert.ok(assets.length >= 2, `${path} did not reference the built SPA assets`);
    for (const asset of assets) {
      const assetResponse = await fetch(`${baseUrl}${asset}`);
      assert.equal(assetResponse.status, 200, asset);
    }
  }
});
