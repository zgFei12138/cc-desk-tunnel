#!/usr/bin/env bash
# Run as the container user. Build the Web UI only if this checkout lacks a prebuilt copy.
set -euo pipefail
cd /app
# Optional build-only CA bundle for a corporate HTTPS proxy.
if [[ -r /run/secrets/build_ca ]]; then
  export CURL_CA_BUNDLE=/run/secrets/build_ca NODE_EXTRA_CA_CERTS=/run/secrets/build_ca
fi
export CC_DESK_TUNNEL_RUNTIME=/opt/runtime
bash scripts/install-linux.sh
export PATH="/opt/runtime/node/bin:$PATH"
export npm_config_nodedir=/opt/runtime/node
export npm_config_audit=false npm_config_fund=false
if [[ ! -s apps/server/web/index.html ]]; then
  ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --include=dev --workspace=@cc-desk-tunnel/desktop \
    --workspace=@cc-desk-tunnel/i18n --workspace=@cc-desk-tunnel/protocol
  node node_modules/vite/bin/vite.js build --config apps/desktop/vite.config.ts --outDir ../server/web --emptyOutDir
  node scripts/help-markdown.mjs apps/server/help
fi
test -s apps/server/web/index.html
# npm ci replaces the frontend dependencies with just the production server's dependencies.
npm ci --omit=dev --workspace=@cc-desk-tunnel/server --workspace=@cc-desk-tunnel/protocol
node -e "import('./apps/server/src/server.ts')"
codex_path=/opt/runtime/cli/bin/codex
"$codex_path" --version
