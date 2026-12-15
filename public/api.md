# Lined API

The public HTTP API of <https://lineddots.win>. The machine description is
[openapi.json](https://lineddots.win/openapi.json); this page is the short human
one. Agent sign-in details live in [auth.md](https://lineddots.win/auth.md).

## Base URL

```
https://lineddots.win
```

All routes start with `/api`. A split deployment (see the repository's
`docs/CONTAINERS.md`) serves some of them on sibling subdomains — the paths stay
the same, so `https://player.<domain>/api/leaderboard` replaces
`https://lineddots.win/api/leaderboard`. The discovery documents always name the
host that serves them.

## Reads need no credentials

```
GET /api/health                 → {"ok":true,"build":true}
GET /api/live                   → players online now
GET /api/leaderboard?sort=kills&window=all&limit=10
GET /api/replays/<id>           → replay data
```

Pages answer as Markdown when the request sends `Accept: text/markdown`. HTML
stays the default for a browser.

## Writes need a session

An OAuth bearer token is accepted on `GET` and `HEAD` only: an agent reads as the
account that approved it, and cannot write. The rest of this section is about the
browser session.

The session is the `igsession` cookie, set by `/api/auth/login` on sign-in. It is
`HttpOnly`, `SameSite=Lax`, `Secure` in production, and lasts 30 days.

Send it back as `Cookie: igsession=<value>`. A write request from a browser must
also carry `Origin: https://lineddots.win`, or another page origin of the stack;
otherwise the API answers `403 {"error":"origin_forbidden"}`. A non-browser
client can leave `Origin` out.

```
POST https://lineddots.win/api/auth/login      {"username","password","robot"}
POST https://lineddots.win/api/auth/logout     {}
GET  https://lineddots.win/api/auth/me         → {"user": …} or {"user": null}
```

Account creation (`POST /api/auth/register`) needs a robot ticket: a
press-and-hold plus a proof of work, which a plain HTTP client cannot pass. See
[auth.md](https://lineddots.win/auth.md).

## Errors

| Status | Body | Meaning |
| --- | --- | --- |
| `400` | `{"error":"bad_username"}`, `bad_password`, `bad_email`, `robot_required` | A field is wrong |
| `401` | `{"error":"login_required"}`, `invalid` | No session, or wrong password |
| `403` | `{"error":"origin_forbidden"}`, `banned` | Wrong `Origin`, or the account is banned |
| `404` | `{"error":"not_found"}` | No such route or record |
| `409` | `{"error":"taken"}` | The username is in use |
| `429` | `{"error":"rate_limited"}` | Slow down; see `Retry-After` |

## Limits

- `/api` allows 120 requests per 10 seconds per address.
- Register and sign-in have stricter per-address limits.
- Requests that change state are never cached. Reads carry a short cache header.

## Discovery documents

| Document | URL |
| --- | --- |
| This page | `https://lineddots.win/api.md` |
| OpenAPI 3.1 | `https://lineddots.win/openapi.json` |
| API catalog (RFC 9727) | `https://lineddots.win/.well-known/api-catalog` |
| Agent auth | `https://lineddots.win/auth.md` |
| OAuth server metadata (RFC 8414) | `https://lineddots.win/.well-known/oauth-authorization-server` |
| OAuth protected resource (RFC 9728) | `https://lineddots.win/.well-known/oauth-protected-resource` |
| Signing keys | `https://lineddots.win/.well-known/jwks.json` |
| Revocation (RFC 7009) | `POST https://lineddots.win/oauth/revoke` |
| Personal Agent Protocol discovery | `https://lineddots.win/.well-known/poppy.json` |
| Web Bot Auth key directory | `https://lineddots.win/.well-known/http-message-signatures-directory` |
| MCP server card | `https://lineddots.win/.well-known/mcp/server-card.json` |
| MCP endpoint | `POST https://lineddots.win/mcp` |
| A2A agent card | `https://lineddots.win/.well-known/agent-card.json` |
| A2A endpoint | `POST https://lineddots.win/a2a` |
| Agent skills index | `https://lineddots.win/.well-known/agent-skills/index.json` |
| Capability manifest (ARD) | `https://lineddots.win/.well-known/ai-catalog.json` |
| Crawl rules and Content Signals | `https://lineddots.win/robots.txt` |

Every page response carries these as `Link` headers (RFC 8288), so an agent can
find them without knowing the paths.
