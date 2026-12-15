# syntax=docker/dockerfile:1
#
# Lined — the database image.
#
# PostgreSQL plus its own Cloudflare Tunnel connector, so the store answers on
# its own hostname (for example db.lineddots.win) with no open inbound port. The
# other containers reach it on the compose network as `db:5432`; the tunnel is
# for a human with `psql`, a backup job, or a migration from a laptop.
#
# That hostname is a TCP hostname, not a web one: Cloudflare Tunnel carries raw
# TCP when the public hostname's service is TCP. A client reaches it through
# `cloudflared access tcp` (section “Reaching the database” in docs/CONTAINERS.md).
# The password still guards the door — PostgreSQL asks for it from every client
# that does not come from the container's own loopback.

FROM postgres:17

# Cloudflare Tunnel connector, from Cloudflare's signed apt repository (apt
# verifies the package). Only this image gets the connector; the store is not on
# the compose network's edge.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && mkdir -p --mode=0755 /usr/share/keyrings \
    && curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg \
         -o /usr/share/keyrings/cloudflare-main.gpg \
    && echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' \
         > /etc/apt/sources.list.d/cloudflared.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends cloudflared \
    && rm -rf /var/lib/apt/lists/* \
    && cloudflared --version

# The stock entrypoint still runs PostgreSQL: this wrapper starts the tunnel in
# the background (only with TUNNEL_TOKEN set) and then hands over to it.
COPY scripts/db-entrypoint.sh /usr/local/bin/lined-db-entrypoint
RUN chmod 755 /usr/local/bin/lined-db-entrypoint

ENTRYPOINT ["lined-db-entrypoint"]
CMD ["postgres"]
EXPOSE 5432
