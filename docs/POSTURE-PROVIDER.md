# Lined as a Cloudflare One service provider

Cloudflare Zero Trust can ask a third-party API for a **device posture score**
between 0 and 100, and then gate an Access application on that score. Lined
answers that poll: the score says how much Lined knows about the account behind
a device.

In the Cloudflare dashboard this is **Zero Trust → Integrations → Service
providers → Add new → Custom service provider**. The form asks for the five
values below.

| Field | Value |
| --- | --- |
| Name | `Lined` (any name) |
| Access client ID | the Client ID of a Cloudflare Access service token |
| Access client secret | the Client Secret of the same token |
| REST API URL | `https://posture.lineddots.win/` |
| Polling frequency | `1h` (or any interval you like) |

## 1. What the score means

| Score | Meaning |
| --- | --- |
| `100` | The address Cloudflare sends belongs to a **verified** Lined account. |
| `50` | The address belongs to a Lined account that has not confirmed its address yet. |
| `0` | No Lined account uses that address (or the poll sent no address). |

A verified address is one whose owner clicked the confirmation link that
**Settings → Account** sends. That is the strongest fact Lined holds about a
person, so it is the full score.

The score describes the account, not the machine: Lined does not inspect the
device's disk, patch level or firewall. Name the posture check for what it
proves, for example `Lined account verified`, and use `Score` `>= 100`.

## 2. Before you start

- `posture.lineddots.win` must answer through its tunnel (`provider` container,
  `PROVIDER_TUNNEL_TOKEN`). See [CONTAINERS.md](CONTAINERS.md).
- The `provider` container needs two values from Cloudflare:

```
CF_ACCESS_TEAM_DOMAIN=yourteam.cloudflareaccess.com
CF_ACCESS_AUD=<the Access application's audience tag>
```

Without both, the endpoint answers `503 provider_not_configured` and never
scores anything. That is deliberate: it cannot tell a real Cloudflare poll from
a stranger's POST without them.

## 3. Create the service token and the Access application

1. Zero Trust → **Access → Service credentials → Service Tokens → Create**. Copy
   the Client ID and Client Secret once; Cloudflare never shows the secret again.
2. Zero Trust → **Access → Applications → Add an application → Self-hosted**.
   - Application domain: `posture.lineddots.win`.
   - Policy: action **Service Auth**, rule **Include → Service Token →** the token
     you just made. (Not `Allow`: an `Allow` policy lets a browser session in.)
3. On the application's **Overview**, copy the **Application Audience (AUD)
   Tag** and the team domain. Put both in `.env` and restart the container.

## 4. Add the provider

Fill the form as in the table at the top, then select **Test and save**.
Cloudflare checks that it can authenticate to the URL through Access with that
service token.

Then add the posture check: Zero Trust → **Reusable components → Posture checks
→ Service provider checks → Add a check → Lined**, and set `Score` `>= 100`.
Use the check in a device posture policy, and watch **Insight → Logs → Posture
logs** for the results of each poll.

## 5. Why the origin checks the token again

Cloudflare validates the service token at the edge and forwards the caller's
Access JWT in `Cf-Access-Jwt-Assertion`. The container verifies that JWT itself:
signature against the team's published keys, audience, issuer and expiry. If the
tunnel is misconfigured, or a request reaches the container directly, it fails
closed with `403 forbidden`. Cloudflare's own guide asks a custom provider to do
this.

## 6. The contract

Cloudflare sends up to 1,000 devices per poll:

```json
{ "devices": [ { "device_id": "9ece5fab-…", "email": "jdoe@example.com", "hostname": "…" } ] }
```

Lined answers one entry per `device_id`:

```json
{ "result": { "9ece5fab-…": { "s2s_id": "", "score": 100 } } }
```

`s2s_id` is always empty: Lined has no third-party device id to hand back.

## 7. Check it

- `curl https://posture.lineddots.win/` → the score table and the expected endpoint.
- From a terminal with the service token:

```
curl -sS https://posture.lineddots.win/ \
  -H "CF-Access-Client-Id: <client id>" \
  -H "CF-Access-Client-Secret: <client secret>" \
  -H "content-type: application/json" \
  -d '{"devices":[{"device_id":"test","email":"<a verified Lined account>"}]}'
```

The answer is `{"result":{"test":{"s2s_id":"","score":100}}}`. A made-up address
gives `0`.

- The container logs one line per poll: how many devices were verified,
  unverified and unknown. No address is ever logged.

## Limits

- 12 polls a minute per address; Cloudflare's slowest sensible interval is well
  inside that.
- Up to 1,000 devices per request, Cloudflare's own cap.
- A login is not required by the endpoint, but the answer depends on Lined
  accounts: an address that never signed up scores `0`.
