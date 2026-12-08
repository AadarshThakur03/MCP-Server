// =============================================================================
// OAuth with Auth0, every endpoint written by hand (no SDK auth helpers)
//
//   - This MCP server acts as the "authorization server" that clients talk to:
//     it serves the metadata and /register itself.
//   - /register returns a client ID we created in Auth0 in advance (AUTH0_CLIENT_ID).
//   - Login (/authorize) and tokens (/oauth/token) are still handled by Auth0.
//
// Flow (numbers match the sections below):
//   1. Client calls /mcp without a token        -> 401 + WWW-Authenticate
//   2. Client reads protected resource metadata -> "my auth server is http://localhost:3001"
//   3. Client reads auth server metadata        -> authorize/token URLs (Auth0) + /register (us)
//   4. Client calls /register                   -> gets our client ID
//   5. User logs in at Auth0, client gets a token (no code here, Auth0 does it)
//   6. Client calls /mcp with the token         -> we verify it
// =============================================================================
const { createRemoteJWKSet, jwtVerify } = require('jose');

const AUTH0_DOMAIN = process.env.AUTH0_DOMAIN;         // e.g. dev-abc123.us.auth0.com
const AUTH0_AUDIENCE = process.env.AUTH0_AUDIENCE;     // Identifier of the API you created in Auth0
const AUTH0_CLIENT_ID = process.env.AUTH0_CLIENT_ID;   // Client ID of the Auth0 application
const MCP_SERVER_URL = process.env.MCP_SERVER_URL || 'http://localhost:3001/mcp';

const SERVER_ORIGIN = new URL(MCP_SERVER_URL).origin;  // http://localhost:3001
const AUTH0_ISSUER = `https://${AUTH0_DOMAIN}/`;
const RESOURCE_METADATA_URL = `${SERVER_ORIGIN}/.well-known/oauth-protected-resource/mcp`;

function setupAuth(app) {
  if (!AUTH0_DOMAIN || !AUTH0_AUDIENCE || !AUTH0_CLIENT_ID || AUTH0_DOMAIN.startsWith('your-tenant')) {
    throw new Error('Set AUTH0_DOMAIN, AUTH0_AUDIENCE and AUTH0_CLIENT_ID in mcp-server/.env (see README)');
  }

  // --- 2. Protected Resource Metadata (RFC 9728) ---
  // Tells the client which authorization server protects /mcp.
  // We point to OURSELVES, so the client reads our metadata and uses our /register.
  const protectedResource = (req, res) => {
    res.json({
      resource: MCP_SERVER_URL,
      authorization_servers: [SERVER_ORIGIN],
      scopes_supported: ['openid', 'profile', 'email'],
      bearer_methods_supported: ['header']
    });
  };
  app.get('/.well-known/oauth-protected-resource/mcp', protectedResource);
  app.get('/.well-known/oauth-protected-resource', protectedResource); // for older clients

  // --- 3. Authorization Server Metadata (RFC 8414) ---
  // Login and token endpoints are Auth0's; the registration endpoint is ours.
  app.get('/.well-known/oauth-authorization-server', (req, res) => {
    res.json({
      issuer: SERVER_ORIGIN,
      authorization_endpoint: `https://${AUTH0_DOMAIN}/authorize`,
      token_endpoint: `https://${AUTH0_DOMAIN}/oauth/token`,
      registration_endpoint: `${SERVER_ORIGIN}/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['openid', 'profile', 'email']
    });
  });

  // --- 4. Client Registration (RFC 7591) ---
  // A real DCR endpoint would create a new client for every caller.
  // We return the same pre-created Auth0 client ID to everyone.
  // Its redirect URIs must be listed in Auth0's "Allowed Callback URLs".
  app.post('/register', (req, res) => {
    const { client_name, redirect_uris = [] } = req.body || {};
    console.log(`Client registered: ${client_name || 'unknown'} (redirect: ${redirect_uris.join(', ')})`);
    res.status(201).json({
      client_id: AUTH0_CLIENT_ID,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name,
      redirect_uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none' // public client: uses PKCE instead of a secret
    });
  });

  console.log(`Auth mode: manual. Login/tokens via ${AUTH0_ISSUER}, client ID ${AUTH0_CLIENT_ID}`);

  // --- 1 + 6. Protect /mcp: no token -> 401, otherwise verify the Auth0 token ---
  const jwks = createRemoteJWKSet(new URL(`https://${AUTH0_DOMAIN}/.well-known/jwks.json`)); // Auth0's public keys

  return async function requireAuth(req, res, next) {
    const sendUnauthorized = (message) => {
      // WWW-Authenticate tells the client where to find the protected resource metadata (step 2)
      res.set('WWW-Authenticate', `Bearer error="invalid_token", error_description="${message}", resource_metadata="${RESOURCE_METADATA_URL}"`);
      return res.status(401).json({ error: 'invalid_token', error_description: message });
    };

    const [scheme, token] = (req.headers.authorization || '').split(' ');
    if (scheme !== 'Bearer' || !token) return sendUnauthorized('Missing Authorization header');

    try {
      // Checks signature (Auth0's keys), issuer (our Auth0 tenant), audience (this MCP server) and expiry
      const { payload } = await jwtVerify(token, jwks, { issuer: AUTH0_ISSUER, audience: AUTH0_AUDIENCE });
      req.auth = {
        token,
        clientId: payload.azp,
        scopes: typeof payload.scope === 'string' ? payload.scope.split(' ') : [],
        expiresAt: payload.exp,
        extra: { sub: payload.sub }
      };
      return next();
    } catch (err) {
      return sendUnauthorized(err.message);
    }
  };
}

module.exports = { setupAuth };
