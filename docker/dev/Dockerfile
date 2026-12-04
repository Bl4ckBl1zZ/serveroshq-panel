# The ServerOS panel's development image: Node 24 with what the app shells
# out to (git, ssh-keygen, openssl) and sqlite3. The project itself is
# mounted at /app, so edits on the host show up straight away.
FROM node:24-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends git openssh-client sqlite3 openssl ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

# Run as your own user, so files the container writes (node_modules, the
# database, logs) belong to you on the host. The image's own `node` user
# has uid 1000, so it goes first.
ARG UID=1000
ARG GID=1000
RUN userdel --remove node 2>/dev/null || true \
    && groupadd --gid "$GID" dev 2>/dev/null || true \
    && useradd --uid "$UID" --gid "$GID" --create-home --shell /bin/bash dev \
    && mkdir -p /home/dev/.npm \
    && chown -R "$UID:$GID" /home/dev

USER dev
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
