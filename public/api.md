# Lined API

The public HTTP API of <https://lined.win>. The machine description is
[openapi.json](https://lined.win/openapi.json); this page is the short human
one. Agent sign-in details live in [auth.md](https://lined.win/auth.md).

## Base URLs

The stack runs each part on its own host, behind its own tunnel:

| Host | Serves |
| --- | --- |
| `https://lined.win` | Pages, health, live count, the shell |
| `https://player.lined.win` | Leaderboard, stats, profile, season, shop, ranked |
| `https://auth.lined.win` | Register, sign in, 2FA, passkeys, the session |
| `https://replays.lined.win` | Stored replays |

All routes start with `/api`. A single-container install serves every one of
them on its own host.

## Reads need no credentials

```
GET https://lined.win/api/health                 → {"ok":true,"build":true}
GET https://lined.win/api/live                   → players online now
GET https://player.lined.win/api/leaderboard     → ?sort=kills&window=all&limit=10
GET https://replays.lined.win/api/replays/<id>   → replay data
```

Pages answer as Markdown when the request sends `Accept: text/markdown`. HTML
stays the default for a browser.

## Writes need a session

The session is the `igsession` cookie, set by `auth.lined.win` on sign-in. It is
`HttpOnly`, `SameSite=Lax`, `Secure` in production, and lasts 30 days.

Send it back as `Cookie: igsession=<value>`. A write request from a browser must
also carry `Origin: https://lined.win`, or another page origin of the stack;
otherwise the API answers `403 {"error":"origin_forbidden"}`. A non-browser
client can leave `Origin` out.

```
POST https://auth.lined.win/api/auth/login      {"username","password","robot"}
POST https://auth.lined.win/api/auth/logout     {}
GET  https://auth.lined.win/api/auth/me         → {"user": …} or {"user": null}
```

Account creation (`POST /api/auth/register`) needs a robot ticket: a
press-and-hold plus a proof of work, which a plain HTTP client cannot pass. See
[auth.md](https://lined.win/auth.md).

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
| This page | `https://lined.win/api.md` |
| OpenAPI 3.1 | `https://lined.win/openapi.json` |
| API catalog (RFC 9727) | `https://lined.win/.well-known/api-catalog` |
| Agent auth | `https://lined.win/auth.md` |
| MCP server card | `https://lined.win/.well-known/mcp/server-card.json` |
| MCP endpoint | `POST https://lined.win/mcp` |
| A2A agent card | `https://lined.win/.well-known/agent-card.json` |
| A2A endpoint | `POST https://lined.win/a2a` |
| Agent skills index | `https://lined.win/.well-known/agent-skills/index.json` |
| Capability manifest (ARD) | `https://lined.win/.well-known/ai-catalog.json` |
| Crawl rules and Content Signals | `https://lined.win/robots.txt` |

Every page response carries these as `Link` headers (RFC 8288), so an agent can
find them without knowing the paths.
