FROM ubuntu:24.04 AS base
# Build-time only: an ENV here would follow the image into the native CLI's environment.
ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl wget openssl openssh-client openssh-sftp-server git rsync \
    bash tini tar xz-utils unzip zip jq ripgrep file less vim-tiny \
    python3 python3-pip python3-venv build-essential pkg-config \
    procps lsof iproute2 dnsutils netcat-openbsd sqlite3 \
    && rm -rf /var/lib/apt/lists/*
# Ubuntu's image already supplies uid 1000; use a dedicated unprivileged identity.
RUN userdel -r ubuntu && useradd --uid 1000 --create-home --shell /bin/bash ccdesktunnel

# Use the .dockerignore allowlist and keep transient dependencies out of the image.
# One build layer also avoids copying a full filesystem per COPY on VFS Docker hosts.
RUN --mount=type=bind,target=/src --mount=type=secret,id=build_ca,uid=1000 \
    mkdir -p /app /opt/runtime /data/workspace && cp -R /src/. /app/ \
    && chown -R ccdesktunnel:ccdesktunnel /app /opt/runtime /data \
    && runuser -u ccdesktunnel -- bash /app/deploy/docker/build.sh \
    && install -m 755 /src/deploy/docker/entrypoint.sh /usr/local/bin/proxy-entrypoint \
    && install -m 644 /src/deploy/docker/healthcheck.mjs /app/healthcheck.mjs \
    && install -m 644 /src/deploy/docker/runtime-level /opt/runtime/level \
    && mv /app/apps/desktop/package.json /app/desktop.json \
    && rm -rf /app/apps/desktop /app/scripts /app/deploy /home/ccdesktunnel/.npm \
    && mkdir /app/apps/desktop && mv /app/desktop.json /app/apps/desktop/package.json \
    && chown -R root:root /app /opt/runtime && chmod -R a+rX,go-w /app /opt/runtime
ENV PATH=/opt/runtime/node/bin:/opt/runtime/cli/bin:$PATH \
    HOME=/data/home
USER ccdesktunnel
WORKDIR /data/workspace
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD ["node", "--disable-sigusr1", "--env-file=/data/config/service.env", "/app/healthcheck.mjs"]
ENTRYPOINT ["/usr/bin/tini", "-g", "--", "/usr/local/bin/proxy-entrypoint"]
CMD ["server"]
