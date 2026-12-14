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

## How authentication works

One method: the **session cookie** `igsession`.

- It is set by the auth service, `https://lineddots.win`, on a successful
  sign-in. `COOKIE_DOMAIN` can make it valid on every subdomain of the domain.
- It is `HttpOnly` and `SameSite=Lax`, `Secure` when `NODE_ENV=production`, and
  lasts 30 days. An account keeps its 8 newest sessions and drops older ones.
- Send it back as `Cookie: igsession=<value>`.
- A write request (`POST`, `DELETE`) from a browser must also carry
  `Origin: https://lineddots.win`, or another page origin of the stack. Without it
  the API answers `403 {"error":"origin_forbidden"}`. A non-browser client may
  leave `Origin` out.
- `GET https://lineddots.win/api/auth/me` says which account the cookie holds,
  or `{"user":null}`.

There are no API keys, no bearer tokens and no OAuth scopes. Lined therefore
publishes no OAuth Protected Resource Metadata and no Authorization Server
metadata, so there is no `agent_auth` block to advertise.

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
