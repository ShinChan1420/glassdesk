// Installed-app sign-in (OAuth with PKCE): the provider's page opens in the browser, which redirects back to a server on
// this computer that waits for exactly one answer.
const http = require('http');
const crypto = require('crypto');

class OAuth {
  static base64Url(bytes) { return bytes.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  static withQuery(base, parameters) { const url = new URL(base); Object.entries(parameters).forEach(([name, value]) => value && url.searchParams.set(name, value)); return url.toString(); }

  // a token endpoint call; the provider's own error code is kept (e.g. invalid_grant: the sign-in was revoked)
  static async tokenPost(url, form, what) {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
    const tokens = await response.json().catch(() => ({}));
    if (!response.ok) { const error = new Error(`${what}: ${tokens.error_description || tokens.error || response.status}`); error.code = tokens.error; throw error; }
    return tokens;
  }

  // authorizationUrl(redirectUri, state, challenge) -> the provider's page; resolves { code, verifier, redirectUri }
  static signIn({ open, name, authorizationUrl, redirectHost = '127.0.0.1', port = 0, path = '/' }) {
    return new Promise((resolve, reject) => {
      const verifier = OAuth.base64Url(crypto.randomBytes(48));
      const challenge = OAuth.base64Url(crypto.createHash('sha256').update(verifier).digest());
      const state = OAuth.base64Url(crypto.randomBytes(16));
      let redirectUri;
      const server = http.createServer((request, response) => {
        const url = new URL(request.url, 'http://127.0.0.1');
        if (url.pathname !== path) { response.writeHead(404).end(); return; }
        const ok = url.searchParams.get('state') === state && url.searchParams.get('code');
        response.writeHead(200, { 'Content-Type': 'text/html' }).end(
          `<body style="font:16px system-ui;display:grid;place-items:center;height:90vh">${ok ? 'Signed in. You can close this tab and return to Workmate Desk.' : 'Sign-in failed. Return to Workmate Desk and try again.'}</body>`);
        server.close(); clearTimeout(timer);
        if (!ok) return reject(new Error(url.searchParams.get('error_description') || url.searchParams.get('error') || `${name} sign-in was cancelled`));
        resolve({ code: url.searchParams.get('code'), verifier, redirectUri });
      });
      const timer = setTimeout(() => { server.close(); reject(new Error(`${name} sign-in timed out`)); }, 5 * 60 * 1000);
      server.once('error', (error) => { clearTimeout(timer); reject(error.code === 'EADDRINUSE' ? new Error(`Port ${port} is busy; close whatever uses it and try again`) : error); });
      server.listen(port, '127.0.0.1', () => {
        redirectUri = `http://${redirectHost}:${server.address().port}${path === '/' ? '' : path}`;
        open(authorizationUrl(redirectUri, state, challenge));
      });
    });
  }
}

module.exports = OAuth;
