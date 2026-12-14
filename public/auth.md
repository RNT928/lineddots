# auth.md

Lined is a browser railgun FPS at <https://lineddots.win>. This page tells an
automated agent two things: what it can read without an account, and how a
person's account signs in.

## Who this page is for

Agents that read Lined pages for a person, quote them, or act with a person's
account. Lined has no unattended agent registration and no OAuth authorization
server. Everything below says what is true today, and where a limit comes from.

## What an agent can read with no credentials

| What | Where |
| --- | --- |
| Any page as Markdown | Send `Accept: text/markdown` to the page URL. HTML stays the default for browsers. |
| Health | `GET https://lineddots.win/api/health` |
| Live player count | `GET https://lineddots.win/api/live` |
| Leaderboard | `GET https://lineddots.win/api/leaderboard?sort=kills&window=all&limit=10` |
| A shared replay | `GET https://lineddots.win/api/replays/<id>`, page at `https://lineddots.win/r/<id>` |
| Player profile pages | `https://lineddots.win/u/<name>` |
| Site map | `https://lineddots.win/sitemap.xml` |
| Crawl rules | `https://lineddots.win/robots.txt` (includes Content Signals) |

Read requests need no cookie, no token and no `Origin` header.

## Two ways to authenticate

### 1. A browser session cookie

The cookie `igsession`.

- It is set on a successful sign-in. `COOKIE_DOMAIN` can make it valid on every
  subdomain of the domain.
- It is `HttpOnly` and `SameSite=Lax`, `Secure` when `NODE_ENV=production`, and
  lasts 30 days. An account keeps its 8 newest sessions and drops older ones.
- Send it back as `Cookie: igsession=<value>`.
- A write request (`POST`, `DELETE`) from a browser must also carry
  `Origin: https://lineddots.win`, or another page origin of the stack. Without it
  the API answers `403 {"error":"origin_forbidden"}`. A non-browser client may
  leave `Origin` out.
- `GET https://lineddots.win/api/auth/me` says which account the cookie holds,
  or `{"user":null}`.

### 2. An OAuth 2.0 bearer token (for agents)

Lined runs its own authorization server. Discovery:

| Document | URL |
| --- | --- |
| Authorization server metadata (RFC 8414) | `/.well-known/oauth-authorization-server` |
| Protected resource metadata (RFC 9728) | `/.well-known/oauth-protected-resource` |
| Signing keys | `/.well-known/jwks.json` |
| Revocation (RFC 7009) | `POST /oauth/revoke` with `token=<access_token>` |
| Personal Agent Protocol (Poppy) | `/.well-known/poppy.json` |

Only the authorization-code flow with PKCE exists. A person must approve the
request in a browser, because sign-in and account creation sit behind the robot
gate. What a token can do is **read**: it works on `GET` and `HEAD` only, as the
account that granted it. It cannot write, spend or post.

**Step 1: register a client.**

```
POST /oauth/register
Content-Type: application/json

{"client_name": "My agent", "redirect_uris": ["https://agent.example/callback"]}
```

The answer is `201` with a `client_id`. There is no client secret: this is a
public client, and PKCE protects the code.

**Step 2: send the person to the consent page.**

```
/oauth/authorize?response_type=code&client_id=<id>
  &redirect_uri=https://agent.example/callback
  &code_challenge=<BASE64URL(SHA256(verifier))>&code_challenge_method=S256
  &scope=lined.read&state=<opaque>
```

Without a session the page answers `401` and asks the person to sign in first.
With one, it shows the client name and asks to allow or deny. A denial redirects
with `error=access_denied`. An approval redirects to your `redirect_uri` with
`code` and your `state`. The code lives 60 seconds and works once.

**Step 3: trade the code for a token.**

```
POST /oauth/token
Content-Type: application/x-www-form-urlencoded

grant_type=authorization_code&code=<code>&redirect_uri=<same uri>
&client_id=<id>&code_verifier=<verifier>
```

The answer is `{access_token, token_type:"Bearer", expires_in:3600, scope}`. The
token is a signed JWT; `/.well-known/jwks.json` has the public key (`RS256`).

**Step 4: use it.**

```
GET /api/auth/me
Authorization: Bearer <access_token>
```

A wrong `code_verifier` does not spend the code, so a retry with the right one
works. There is no refresh token: ask for a new grant when the hour ends.

To end a token early, `POST /oauth/revoke` with `token=<access_token>`. The answer
is always `200`, and the token stops working at once.

## Registration

Lined does not offer unattended registration. Account creation goes through a
robot gate that a plain HTTP client cannot pass:

1. `POST https://lineddots.win/api/auth/robot/challenge` returns
   `{id, seed, bits, holdMs, expiresAt}`.
2. The caller must wait at least `holdMs` while a person presses and holds, and
   must find a nonce whose hash of `seed` has `bits` leading zero bits.
3. `POST https://lineddots.win/api/auth/robot/verify` with
   `{id, nonce, heldMs}` returns a ticket, valid 3 minutes and bound to the
   caller's address.
4. `POST https://lineddots.win/api/auth/register` with
   `{username, password, email, robot}` creates the account and sets the cookie.

`username` is 3 to 20 letters, digits or underscores (`^[a-zA-Z0-9_]{3,20}$`),
compared without regard to case. `password` is 6 to 200 characters. `email` is
optional. Errors are `bad_username`, `bad_password`, `bad_email`, `taken`,
`reserved`, `profane`, `robot_required` and `rate_limited`.

An address is optional, but a confirmed address helps: the stack can publish a
Cloudflare Zero Trust posture score of 100 only for a verified address, and 50
for an unverified one. Confirmation arrives as a link by email.

Registration and sign-in both need that robot ticket, which is why the OAuth flow
above needs a person at a browser for its consent step.

## Sign in

`POST https://lineddots.win/api/auth/login` with `{username, password, robot}`
answers `{user}` and sets the cookie. If the account uses an authenticator app,
it answers `{twoFactor:"totp", ticket}` instead, and the caller then sends
`POST /api/auth/login/totp` with `{ticket, code}`. Passkeys are supported in a
browser only. `POST /api/auth/logout` revokes the cookie's session.

A signed-in session can change its password (`POST /api/auth/password` with
`{current, password}`), mint a recovery code (`POST /api/auth/recovery/code`),
and manage the second factor. Those are person actions, not agent actions.

## Limits an agent will meet

- `/api` allows 120 requests per 10 seconds per address, then `429` with
  `Retry-After`.
- Register and sign-in add their own per-address limits, and the robot gate caps
  challenges at 20 a minute and verifications at 12 a minute.
- Game sockets (`/ws/lined`, on the match server the lobby names) are for the game client, not
  for agents.

## Contact

Support and abuse: <https://lineddots.win/support>. This file is served from the site
root at `/auth.md` and is versioned in the repository as `public/auth.md`.
