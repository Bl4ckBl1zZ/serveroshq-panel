# syntax=docker/dockerfile:1
#
# The ServerOS panel, for running on your own server (self-hosted). One
# image runs every part: the web server (Caddy in front of Next.js, so
# HTTPS certificates come on their own), the queue worker, the scheduler
# and the gateway the daemons connect to. Which one a container is comes
# from its command (see entrypoint.sh); compose.yaml runs one of each,
# with PostgreSQL 16 and Redis.
#
# Built from the repository's root:
#
#   docker build -f docker/self-hosted/Dockerfile -t serveros/panel .
#
# From the public repository (serveroshq/panel) this is the community
# edition: AGPL-3.0 only, no paid code. The official image
# (ghcr.io/serveroshq/panel) is built by ServerOS from a checkout that also
# depends on the commercial panel-ee package (package.json, and its entries
# in src/server/packages.ts and src/ui/packages.ts), which needs an .npmrc
# that can read it: --secret id=npmrc,src=$HOME/.npmrc. See
# docs/self-hosting.md and docs/extensions.md.
#
# Every image below is pinned to the digest its tag pointed to, so a tag
# that's moved upstream can't change what gets built. Dependabot raises a
# pull request when a tag moves (.github/dependabot.yml).

FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS node
FROM caddy:2@sha256:4851e54a46b206517c574821bb5cc67f170d2156041e9fbc4c9193b45e84a75b AS caddy

# The gateway (serveros-gateway) from the daemon's public repository, at
# the release tag the panel is tested with, which must still be the commit
# in DAEMON_COMMIT (a tag can be moved; bump both together).
FROM rust:1-bookworm@sha256:ade39a710ef85f3506cffcfec3e8a24ba090badef1dff2fb798f71d878833fea AS gateway
ARG DAEMON_REF=v0.1.1-pre.36
ARG DAEMON_COMMIT=18704df09a536fe1094be7f83f3e75a940eb0109
RUN git clone --depth 1 --branch "${DAEMON_REF}" https://github.com/serveroshq/daemon.git /src \
    && { [ -z "${DAEMON_COMMIT}" ] || [ "$(git -C /src rev-parse HEAD)" = "${DAEMON_COMMIT}" ]; }
WORKDIR /src
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --release --locked -p serveros-gateway \
    && cp target/release/serveros-gateway /usr/local/bin/serveros-gateway

# Node with what the panel shells out to: git (git http-backend serves
# deploy sources), ssh-keygen (backup receiver keys), openssl (the
# gateway certificate check in entrypoint.sh) and curl (health checks).
FROM node AS base
RUN apt-get update \
    && apt-get install -y --no-install-recommends git openssh-client openssl ca-certificates curl libcap2-bin \
    && rm -rf /var/lib/apt/lists/*

# npm builds the app: .server/ (the server code) and .next/.
FROM base AS build
WORKDIR /app

# The packages first, so code changes don't install them again.
COPY package.json package-lock.json .npmrc ./
RUN --mount=type=secret,id=npmrc,target=/root/.npmrc \
    --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund

COPY . .
# Never a developer's .env, build or caches from the context. The route
# helpers are written for serveros.com's domain, so links to the docs go
# to docs.serveros.com; workspace links are paths, whatever the domain.
# Types are CI's check (npm run typecheck), and the tests it reads aren't
# in the image, so the build skips it.
RUN rm -rf .env .next .server public/storage public/releases \
    && mkdir -p storage/app/private storage/app/public storage/framework/cache/data \
        storage/framework/sessions storage/framework/views storage/logs \
    && APP_URL=https://serveros.com APP_DOMAIN=serveros.com NEXT_TELEMETRY_DISABLED=1 NEXT_SKIP_TYPECHECK=1 npm run build \
    && npm prune --omit=dev --no-audit --no-fund \
    && rm -rf .next/cache storage/logs/* storage/framework/views/*

# What runs.
FROM base AS panel
ARG SERVEROS_VERSION=dev
COPY --from=gateway /usr/local/bin/serveros-gateway /usr/local/bin/serveros-gateway
COPY --from=caddy /usr/bin/caddy /usr/local/bin/caddy
COPY --from=build /app /app
COPY docker/self-hosted/Caddyfile /etc/caddy/Caddyfile
COPY docker/self-hosted/entrypoint.sh /usr/local/bin/serveros-entrypoint
COPY docker/self-hosted/artisan /usr/local/bin/artisan
COPY docker/self-hosted/php /usr/local/bin/php

# Everything runs as one unprivileged user; Caddy may still bind ports 80
# and 443. The app's .env points into storage (a volume), where the web
# installer saves what it's given (email, for one); compose.yaml's own
# settings still come first.
# public/storage (uploaded icons) is made here too: the app can't write to
# public/, and a link made inside a container is gone after an update.
# The user is uid 1000, as it always was, so the files an install already
# has in its volumes stay its own; the Node image calls that user node.
RUN groupmod --new-name serveros node \
    && usermod --login serveros --home /app node \
    && setcap CAP_NET_BIND_SERVICE=+eip /usr/local/bin/caddy \
    && mkdir -p /app/storage/app/private /app/storage/app/public /app/storage/framework/cache \
        /app/storage/framework/sessions /app/storage/framework/views /app/storage/logs \
        /data/caddy /config/caddy /gateway \
    && chown -R serveros:serveros /app/storage /app/database /data /config /gateway \
    && chmod +x /usr/local/bin/serveros-entrypoint /usr/local/bin/artisan /usr/local/bin/php \
    && echo "${SERVEROS_VERSION}" > /app/VERSION \
    && ln -s storage/app/private/settings.env /app/.env \
    && ln -s /app/storage/app/public /app/public/storage

USER serveros
WORKDIR /app
ENV SERVEROS_EDITION=self-hosted \
    SERVEROS_DOCKER=true \
    APP_ENV=production \
    APP_DEBUG=false \
    LOG_CHANNEL=stderr \
    NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    XDG_CONFIG_HOME=/config \
    XDG_DATA_HOME=/data

EXPOSE 80 443 443/udp 8443
# Caddy answers the check, which only the web container runs:
# compose.yaml checks that one itself.
HEALTHCHECK NONE
ENTRYPOINT ["serveros-entrypoint"]
CMD ["web"]
