#!/usr/bin/env bash
# Exercise both the online bootstrap and local retry with disposable files and no real Docker daemon.
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
export CXDT_DIR="$work/install" CC_DESK_TUNNEL_COMMAND="$work/bin/cxdt-server"
export PATH="$work/bin:$PATH" MOCK="$work" CC_DESK_TUNNEL_LANG=zh
mkdir -p "$work/bin" "$work/fork/deploy" "$work/fork/apps/server/src"
cp "$root/deploy/"{install,manage}.sh "$work/fork/deploy/"
touch "$work/fork/apps/server/src/codex.ts"
tar -czf "$work/repo.tar.gz" -C "$work" fork
tar -czf "$work/cxdt-server-0.1.0.tar.gz" -C "$work/fork" .
(cd "$work" && sha256sum cxdt-server-0.1.0.tar.gz >SHA256SUMS)
cat > "$work/bin/id" <<'MOCK'
#!/bin/sh
echo 0
MOCK
cat > "$work/bin/chown" <<'MOCK'
#!/bin/sh
exit 0
MOCK
cat > "$work/bin/curl" <<'MOCK'
#!/bin/bash
case "$*" in
  *cxdt-downloads/v0.1.0/SHA256SUMS*) [[ ! -e "$MOCK/offline" ]] || exit 22; cp "$MOCK/SHA256SUMS" "${!#}" ;;
  *cxdt-downloads/v0.1.0/cxdt-server-0.1.0.tar.gz*) echo download >>"$MOCK/log"; cp "$MOCK/cxdt-server-0.1.0.tar.gz" "${!#}" ;;
  *codeload.github.com/zgFei12138/cc-desk-tunnel/tar.gz/refs/tags/v0.1.0*) cp "$MOCK/repo.tar.gz" "${!#}" ;;
  *) exit 1 ;;
esac
MOCK
cat > "$work/bin/docker" <<'MOCK'
#!/bin/bash
echo "$*" >>"$MOCK/log"
case "$*" in
  *' build --pull') [[ ! -e "$MOCK/broken" ]] || exit 17; touch "$MOCK/image" ;;
  *' up -d --no-build') [[ -f "$MOCK/image" ]] || exit 18; touch "$MOCK/running" ;;
  *' ps --status running -q proxy') if [[ -f "$MOCK/running" ]]; then echo test; fi ;;
  *' ps -q proxy') echo test ;;
  *'image inspect'*) [[ -e "$MOCK/image" ]] ;;
  *'inspect --format'*) echo healthy ;;
esac
MOCK
chmod +x "$work/bin/"*
bootstrap() { bash -s -- "$@" < "$root/deploy/install.sh"; }
touch "$work/broken"
if bootstrap --host 127.0.0.1 --data "$work/data" >"$work/first" 2>&1; then exit 1; fi
test ! -e "$work/running"
test -f "$work/data/config/service.env"
! grep -q '^  服务凭据' "$work/first"
cp "$work/data/config/service.env" "$work/identity"
cp "$work/data/tls/control.crt" "$work/tls"
echo keep > "$work/data/state/history"
rm "$work/broken"
bootstrap > "$work/second"
grep -q 'wss://127.0.0.1:8787/ws' "$work/second"
grep -Eq '服务凭据 +[0-9a-f]{64}' "$work/second"
grep -Eq '证书指纹 +[0-9A-F]{2}:' "$work/second"
bash "$CXDT_DIR/deploy/install.sh" --host changed.example > "$work/third"
"$CC_DESK_TUNNEL_COMMAND" summary > "$work/summary"
grep -q 'wss://127.0.0.1:8787/ws' "$work/summary"
cmp "$work/identity" "$work/data/config/service.env"
cmp "$work/tls" "$work/data/tls/control.crt"
grep -qx keep "$work/data/state/history"
test "$(grep -c '^download$' "$work/log")" = 1
test "$(grep -c ' build --pull' "$work/log")" = 2
test "$(grep -c ' up -d --no-build' "$work/log")" = 1
if CXDT_DIR="$work/fork" bootstrap --host bad >"$work/refused" 2>&1; then exit 1; fi
grep -q '已存在' "$work/refused"
echo 'corrupt' >> "$work/cxdt-server-0.1.0.tar.gz"
if CXDT_DIR="$work/bad" bootstrap --host localhost --data "$work/no" >"$work/badsum" 2>&1; then exit 1; fi
grep -q '校验失败' "$work/badsum"
test ! -e "$work/bad"
touch "$work/offline"
CXDT_DIR="$work/src" bootstrap --host localhost --data "$work/new" >"$work/fallback"
test -f "$work/src/.cxdt-install"
echo 'PASS: CXDT download, failed build, retry, pinned TLS, saved credentials, repeat and existing-directory guard'
