// =============================================================================
// OAuth with Auth0, using the MCP SDK's helpers
//
//   - Auth0 is the authorization server: it hosts /authorize, /oauth/token and
//     /oidc/register (Dynamic Client Registration), so Auth0 creates client IDs.
//   - This MCP server only points clients to Auth0 and verifies Auth0's tokens.
//
// Compare with auth-manual.js, which writes every endpoint by hand.
// =============================================================================
const { mcpAuthMetadataRouter, getOAuthProtectedResourceMetadataUrl } = require('@modelcontextprotocol/sdk/server/auth/router.js');
const { requireBearerAuth } = require('@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js');
const { InvalidTokenError } = require('@modelcontextprotocol/sdk/server/auth/errors.js');
const { createRemoteJWKSet, jwtVerify } = require('jose');

const AUTH0_DOMAIN = process.env.AUTH0_DOMAIN;       // e.g. dev-abc123.us.auth0.com
const AUTH0_AUDIENCE = process.env.AUTH0_AUDIENCE;   // Identifier of the API you created in Auth0
const MCP_SERVER_URL = process.env.MCP_SERVER_URL || 'http://localhost:3001/mcp';

// Auth0 publishes its endpoints (authorize, token, register, jwks...) at this well-known URL
async function fetchAuth0Metadata() {
  const res = await fetch(`https://${AUTH0_DOMAIN}/.well-known/openid-configuration`);
  if (!res.ok) throw new Error(`Could not load Auth0 metadata (HTTP ${res.status}). Check AUTH0_DOMAIN.`);
  const metadata = await res.json();
  // MCP clients require PKCE; Auth0 supports S256
  metadata.code_challenge_methods_supported = metadata.code_challenge_methods_supported || ['S256'];
  return metadata;
}

// Verifies an Auth0 access token: signature (via Auth0's public keys), issuer, audience, expiry
function createAuth0Verifier(metadata) {
  const jwks = createRemoteJWKSet(new URL(metadata.jwks_uri));
  return {
    async verifyAccessToken(token) {
      try {
        const { payload } = await jwtVerify(token, jwks, {
          issuer: metadata.issuer,
          audience: AUTH0_AUDIENCE
        });
        return {
          token,
          clientId: payload.azp || payload.client_id,
          scopes: typeof payload.scope === 'string' ? payload.scope.split(' ') : [],
          expiresAt: payload.exp,
          extra: { sub: payload.sub }
        };
      } catch (err) {
        throw new InvalidTokenError(err.message);
      }
    }
  };
}

// Adds the well-known endpoints to the app and returns the middleware that protects /mcp
async function setupAuth(app) {
  if (!AUTH0_DOMAIN || !AUTH0_AUDIENCE || AUTH0_DOMAIN.startsWith('your-tenant')) {
    throw new Error('Set AUTH0_DOMAIN and AUTH0_AUDIENCE in mcp-server/.env (see README)');
  }

  const auth0Metadata = await fetchAuth0Metadata();
  if (!auth0Metadata.registration_endpoint) {
    console.warn('Warning: Auth0 has no registration_endpoint. Enable Dynamic Client Registration in Auth0 (see README).');
  }

  // Well-known endpoints:
  //   /.well-known/oauth-protected-resource/mcp -> "I am protected by Auth0" (RFC 9728)
  //   /.well-known/oauth-authorization-server   -> copy of Auth0's metadata, incl. /register (RFC 8414)
  app.use(mcpAuthMetadataRouter({
    oauthMetadata: auth0Metadata,
    resourceServerUrl: new URL(MCP_SERVER_URL),
    resourceName: 'Posts API MCP',
    scopesSupported: ['openid', 'profile', 'email']
  }));

  console.log(`Auth mode: SDK helpers. Authorization server: ${auth0Metadata.issuer}`);

  // No/invalid token -> 401 + WWW-Authenticate header pointing clients to the metadata above
  return requireBearerAuth({
    verifier: createAuth0Verifier(auth0Metadata),
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(new URL(MCP_SERVER_URL))
  });
}

module.exports = { setupAuth };
