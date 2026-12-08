# MCP Server (Streamable HTTP)

MCP server that exposes the **Posts & Comments API** as tools over **Streamable HTTP**. `/mcp` is protected with **OAuth 2.1**, using **Auth0** as the authorization server.

**Requires Node 18+** (the MCP SDK depends on it).

## Quick start: which version should I run?

The same OAuth login is implemented twice. Pick one:

| If you want to… | Run | File to read |
|---|---|---|
| **Just get it working** / build something real | `npm start` | [auth-sdk.js](auth-sdk.js) |
| **Learn how MCP OAuth works under the hood** (every endpoint visible) | `npm run start:manual` | [auth-manual.js](auth-manual.js) |
| Your Auth0 tenant **can't enable Dynamic Client Registration** | `npm run start:manual` | [auth-manual.js](auth-manual.js) |
| Many different MCP clients will connect (Claude, Inspector, Cursor…) | `npm start` | [auth-sdk.js](auth-sdk.js) |

**Rule of thumb:**
- **SDK version (default):** less code, and Auth0 does more of the work. Each client registers itself, so you never maintain a list of callback URLs. Use it for anything beyond a demo.
- **Manual version:** for learning and demos. You can read every OAuth endpoint in one file, but you must add each client's callback URL to Auth0 yourself.

Both versions protect the same tools, check tokens the same way and call the backend the same way. Only *who handles client registration* changes. You can also choose the mode with an environment variable: `AUTH_MODE=manual npm start`.

## How auth works

```
MCP client ──(Auth0 token)──▶ MCP server :3001 ──(backend JWT)──▶ Posts API :3002
     │                              │
     └──── login via browser ──▶ Auth0 (authorization server)
```

1. The client calls `POST /mcp` without a token → **401** with a `WWW-Authenticate` header pointing to the metadata URL.
2. The client reads `/.well-known/oauth-protected-resource/mcp`, which names the authorization server (SDK version: Auth0; manual version: this MCP server).
3. The client reads the authorization server metadata, **registers itself** at `/register` (Auth0's in the SDK version, ours in the manual version) and opens the Auth0 login page (Authorization Code + PKCE).
4. The client calls `/mcp` again with the Auth0 access token. The MCP server verifies it (signature, issuer, audience, expiry).
5. For each tool call, the MCP server creates a **short-lived backend JWT** for that user. The Auth0 token is never forwarded to the backend.

## Two versions of the same flow

| | SDK version (`npm start`) | Manual version (`npm run start:manual`) |
|---|---|---|
| File | [auth-sdk.js](auth-sdk.js) | [auth-manual.js](auth-manual.js) |
| 401 + `WWW-Authenticate` | SDK's `requireBearerAuth` | Written by hand |
| Well-known endpoints | SDK's `mcpAuthMetadataRouter` | Written by hand |
| `authorization_servers` points to | Auth0 | This MCP server (`http://localhost:3001`) |
| `/register` | Auth0's own (DCR), creates a new client ID per client | Ours, returns one pre-created client ID (`AUTH0_CLIENT_ID`) |
| Login + tokens | Auth0 | Auth0 |
| Token check | Auth0's public keys (`jose`) | Auth0's public keys (`jose`) |

## Auth0 setup (free tier)

**For both versions:**

1. **Create a tenant** at [auth0.com](https://auth0.com). Your domain looks like `dev-abc123.us.auth0.com`.
2. **Create an API**: *Applications → APIs → Create API*
   - Identifier: `http://localhost:3001/mcp`
   - Signing algorithm: `RS256`
3. **Set the default audience**: *Settings → General → API Authorization Settings → Default Audience* = `http://localhost:3001/mcp`.
   MCP clients send the standard `resource` parameter, not Auth0's `audience` parameter. The default audience makes Auth0 issue a JWT for your API anyway.
4. **Create a test user**: *User Management → Users → Create User*.
5. **Fill in `.env`** (copy from `.env.example`):
   ```
   AUTH0_DOMAIN=dev-abc123.us.auth0.com
   AUTH0_AUDIENCE=http://localhost:3001/mcp
   ```

**Extra steps for the SDK version** (Auth0 creates client IDs):

6. **Enable Dynamic Client Registration**: *Settings → Advanced → Dynamic Client Registration (DCR)* → on.
   MCP clients aren't registered with Auth0 in advance, so they register themselves.
7. **Let self-registered clients use your login connection**: *Authentication → Database → Username-Password-Authentication*. Promote it to a **domain-level connection** so third-party apps can use it (dashboard toggle, or Management API: `PATCH /api/v2/connections/{id}` with `{ "is_domain_connection": true }`).

No client ID is needed: each MCP client registers its own client with Auth0.

**Extra steps for the manual version** (we hand out one client ID):

6. **Create an application**: *Applications → Applications → Create Application → Single Page Application* (a public client: PKCE, no secret).
7. **Allowed Callback URLs**: every MCP client's redirect URL, e.g.
   ```
   http://localhost:6274/oauth/callback, http://localhost:6274/oauth/callback/debug
   ```
   (MCP Inspector). **Allowed Web Origins**: `http://localhost:6274`.
8. **Enable the connection**: in the application's *Connections* tab, make sure *Username-Password-Authentication* is on.
9. **Put its Client ID in `.env`**: `AUTH0_CLIENT_ID=...`

Trade-off to point out: every client shares one client ID, and every client's callback URL must be added in Auth0 in advance. A client with a new callback URL (e.g. one using a random localhost port) fails until you add it.

## Setup

1. **Start the main API** (Posts server) first, on port 3002:
   ```bash
   cd .. && npm start
   ```

2. **Install and start the MCP server** (default port 3001):
   ```bash
   npm install
   npm start              # SDK version
   npm run start:manual   # manual version
   ```

3. **Connect a client**, e.g. the MCP Inspector:
   ```bash
   npx @modelcontextprotocol/inspector
   ```
   Choose *Streamable HTTP*, URL `http://localhost:3001/mcp`, and connect. The Auth0 login opens in the browser.

## Configuration (`.env`)

- **`AUTH0_DOMAIN`** – Your Auth0 tenant domain, without `https://`.
- **`AUTH0_AUDIENCE`** – Identifier of the Auth0 API (use the MCP server URL).
- **`AUTH0_CLIENT_ID`** – Manual version only: Client ID of the Auth0 application that `/register` returns.
- **`MCP_SERVER_URL`** – Public URL of `/mcp` (default: `http://localhost:3001/mcp`).
- **`JWT_SECRET`** – Must match the backend's secret (default: `mcp-demo-secret`).
- **`API_BASE_URL`** – Base URL of the Posts API (default: `http://localhost:3002`).
- **`MCP_PORT`** – Port for this MCP server (default: `3001`).

## Endpoints

- **`POST /mcp`** – MCP Streamable HTTP endpoint. Requires `Authorization: Bearer <Auth0 access token>`.
- **`GET /mcp`** – Returns `405 Method Not Allowed` (stateless server, no SSE session).
- **`GET /.well-known/oauth-protected-resource/mcp`** – Protected Resource Metadata: which authorization server protects `/mcp`.
- **`GET /.well-known/oauth-authorization-server`** – SDK version: a copy of Auth0's metadata. Manual version: our own metadata (Auth0's authorize/token URLs + our `/register`).
- **`POST /register`** – Manual version only: returns `AUTH0_CLIENT_ID` to any client that registers.

## Tools (with validation)

All tools call the main API and apply the same validation rules.

| Tool | Description | Validation |
|------|-------------|------------|
| `create_post` | Create a post | title ≥5, author ≥3, category ∈ tech/finance/lifestyle, body ≥50 |
| `list_posts` | List all posts | — |
| `get_post` | Get one post by ID | — |
| `update_post` | Update a post | Same as create_post |
| `delete_post` | Delete a post (and its comments) | — |
| `add_comment` | Add comment to a post | text ≥10, commenter required |
| `list_comments` | List comments for a post | — |

Validation errors (e.g. invalid category, body too short) are returned as tool errors with clear messages. If the API returns 404 (e.g. post not found), the tool returns that as an error.

## Flow

1. MCP client sends `POST /mcp` with JSON-RPC (e.g. `initialize`, then `tools/call`) and an Auth0 access token.
2. The auth middleware (`requireBearerAuth` in the SDK version, `requireAuth` in the manual version) verifies the token. A missing or invalid token gets a 401.
3. Server uses **Streamable HTTP** transport (stateless, new server + transport per request).
4. Tool handlers validate arguments (Zod + custom rules), then `fetch()` the Posts API with a backend JWT.
5. API response is returned as the tool result (or an error).
