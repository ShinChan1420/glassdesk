// Installed-app sign-in (OAuth with PKCE): the provider's page opens in the browser, which redirects back to a server on
// this computer that waits for exactly one answer.
const http = require('http');
const crypto = require('crypto');
const Http = require('./Http');

const pending = new Set(); // cancel functions of the sign-ins still waiting for the browser

class OAuth {
  static base64Url(bytes) { return bytes.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  static withQuery(base, parameters) { const url = new URL(base); Object.entries(parameters).forEach(([name, value]) => value && url.searchParams.set(name, value)); return url.toString(); }

  // a token endpoint call; the provider's own error code is kept (e.g. invalid_grant: the sign-in was revoked)
  static async tokenPost(url, form, what) {
    const response = await Http.send(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) }, { name: what || 'The sign-in service' });
    const tokens = await response.json().catch(() => ({}));
    if (!response.ok) { const error = new Error(`${what}: ${tokens.error_description || tokens.error || response.status}`); error.code = tokens.error; throw error; }
    return tokens;
  }

  // authorizationUrl(redirectUri, state, challenge) -> the provider's page; resolves { code, verifier, redirectUri }
  static signIn({ open, name, authorizationUrl, redirectHost = '127.0.0.1', port = 0, path = '/' }) {
    OAuth.cancelAll(); // one browser sign-in at a time: starting again replaces one still waiting, and frees its port
    return new Promise((resolve, reject) => {
      const verifier = OAuth.base64Url(crypto.randomBytes(48));
      const challenge = OAuth.base64Url(crypto.createHash('sha256').update(verifier).digest());
      const state = OAuth.base64Url(crypto.randomBytes(16));
      let redirectUri, settled = false;
      const finish = (error, result) => {
        if (settled) return;
        settled = true; clearTimeout(timer); stopWaiting(); server.close();
        if (error) reject(error); else resolve(result);
      };
      const server = http.createServer((request, response) => {
        const url = new URL(request.url, 'http://127.0.0.1');
        if (url.pathname !== path) { response.writeHead(404).end(); return; }
        const ok = url.searchParams.get('state') === state && url.searchParams.get('code');
        response.writeHead(200, { 'Content-Type': 'text/html' }).end(
          `<body style="font:16px system-ui;display:grid;place-items:center;height:90vh">${ok ? 'Signed in. You can close this tab and return to Workmate Desk.' : 'Sign-in failed. Return to Workmate Desk and try again.'}</body>`);
        if (!ok) return finish(new Error(url.searchParams.get('error_description') || url.searchParams.get('error') || `${name} sign-in was cancelled`));
        finish(null, { code: url.searchParams.get('code'), verifier, redirectUri });
      });
      const stopWaiting = OAuth.waiting(() => finish(OAuth.cancelled()));
      const timer = setTimeout(() => finish(new Error(`${name} sign-in timed out`)), 5 * 60 * 1000);
      server.once('error', (error) => finish(error.code === 'EADDRINUSE' ? new Error(`Port ${port} is busy; close whatever uses it and try again`) : error));
      server.listen(port, '127.0.0.1', () => {
        redirectUri = `http://${redirectHost}:${server.address().port}${path === '/' ? '' : path}`;
        open(authorizationUrl(redirectUri, state, challenge));
      });
    });
  }

  // Sign-ins still waiting for the browser. The window's Cancel and Try again stop them (cancelAll), so an old wait
  // never holds a port or a login process. waiting(cancel) registers one and returns what unregisters it.
  static CANCELLED = 'Sign-in cancelled';
  static cancelled() { const error = new Error(OAuth.CANCELLED); error.code = 'CANCELLED'; return error; }
  static waiting(cancel) { pending.add(cancel); return () => pending.delete(cancel); }
  static cancelAll() { for (const cancel of [...pending]) cancel(); pending.clear(); }
}

module.exports = OAuth;
