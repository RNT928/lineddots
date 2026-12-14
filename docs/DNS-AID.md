# DNS for AI Discovery (DNS-AID)

Agents can find Lined's agent endpoints through DNS, the way they find mail
servers. The records live under the `_agents` namespace of the domain, and the
zone must be signed with DNSSEC so a validating resolver returns authenticated
data.

Nothing in this repository can publish a DNS record: it belongs to the Cloudflare
zone for the domain, not to the containers. This page holds the exact records and
the two ways to add them.

## Records for `lineddots.win`

```dns
; The A2A agent: JSON-RPC over HTTPS at lineddots.win/a2a
_a2a._agents.lineddots.win.     3600 IN HTTPS 1 lineddots.win. alpn="a2a" port=443 mandatory=alpn,port

; The discovery entry point: the site itself
_index._agents.lineddots.win.   3600 IN HTTPS 1 lineddots.win. alpn="h2" port=443 mandatory=alpn,port

; Where the ARD capability manifest lives
_catalog._agents.lineddots.win. 3600 IN TXT "url=https://lineddots.win/.well-known/ai-catalog.json"

; The MCP server card and the MCP endpoint
_mcp._agents.lineddots.win.     3600 IN HTTPS 1 lineddots.win. alpn="h2" port=443 mandatory=alpn,port
```

- `HTTPS` is the record type for an HTTPS endpoint (RFC 9460); `SVCB` works the
  same way when the service is not HTTPS.
- `alpn` names the protocol: `a2a` for the agent endpoint, `h2` for a plain
  HTTPS service.
- `port=443` and `mandatory=alpn,port` make the parameters required rather than
  hints.
- Keep `_index` and `_a2a` pointing at the host that actually answers those
  paths. Today both are the site: `/a2a` and `/.well-known/agent-card.json` are
  served by the site container.

## DNSSEC

In the Cloudflare dashboard: **DNS → Settings → DNSSEC → Enable**. Cloudflare
publishes the DS record at the registrar when the zone is on Cloudflare's
nameservers. Without DNSSEC the records still resolve, but a validating resolver
cannot vouch for them.

## Add the records with the dashboard

**DNS → Records → Add record**, one per line above:

| Type | Name | Content |
| --- | --- | --- |
| HTTPS | `_a2a._agents` | priority `1`, target `lineddots.win`, port `443`, ALPN `a2a` |
| HTTPS | `_index._agents` | priority `1`, target `lineddots.win`, port `443`, ALPN `h2` |
| TXT | `_catalog._agents` | `url=https://lineddots.win/.well-known/ai-catalog.json` |
| HTTPS | `_mcp._agents` | priority `1`, target `lineddots.win`, port `443`, ALPN `h2` |

The dashboard's HTTPS record form takes the parameters as fields; the names above
include the `_agents` part, the zone name is added for you.

## Add the records with the Cloudflare API

A token with **Zone → DNS → Edit** on the zone is enough. Keep it out of the
repository and out of shell history:

```sh
export CF_API_TOKEN=...      # Zone:DNS:Edit
export CF_ZONE=...           # the zone id from the dashboard overview
export CF_HOST=lineddots.win

add() { # type name content
  curl -sS -X POST "https://api.cloudflare.com/client/v4/zones/$CF_ZONE/dns_records" \
    -H "Authorization: Bearer $CF_API_TOKEN" \
    -H 'Content-Type: application/json' \
    --data "$3" | grep -o '"success":[a-z]*'
}

add HTTPS "_a2a._agents.$CF_HOST" "{\"type\":\"HTTPS\",\"name\":\"_a2a._agents.$CF_HOST\",\"ttl\":3600,\"data\":{\"priority\":1,\"target\":\"$CF_HOST\",\"value\":\"alpn=a2a port=443 mandatory=alpn,port\"}}"
add HTTPS "_index._agents.$CF_HOST" "{\"type\":\"HTTPS\",\"name\":\"_index._agents.$CF_HOST\",\"ttl\":3600,\"data\":{\"priority\":1,\"target\":\"$CF_HOST\",\"value\":\"alpn=h2 port=443 mandatory=alpn,port\"}}"
add HTTPS "_mcp._agents.$CF_HOST" "{\"type\":\"HTTPS\",\"name\":\"_mcp._agents.$CF_HOST\",\"ttl\":3600,\"data\":{\"priority\":1,\"target\":\"$CF_HOST\",\"value\":\"alpn=h2 port=443 mandatory=alpn,port\"}}"
add TXT "_catalog._agents.$CF_HOST" "{\"type\":\"TXT\",\"name\":\"_catalog._agents.$CF_HOST\",\"ttl\":3600,\"content\":\"url=https://$CF_HOST/.well-known/ai-catalog.json\"}"
```

If the zone already holds a record with that name, the API answers
`81057` (“record already exists”): update it instead of adding a second one.

## Check it

```sh
# DoH, the same resolver a scanner uses
curl -sS -H 'accept: application/dns-json' \
  'https://cloudflare-dns.com/dns-query?name=_a2a._agents.lineddots.win&type=HTTPS'
```

The answer holds `"type": 65` (HTTPS) and the `alpn` and `port` parameters. Ask
for `_catalog._agents.lineddots.win` with `type=TXT` to see the manifest URL. With
DNSSEC on, the same query with `&do=1` carries the `AD` flag when the resolver
validates the answer.
