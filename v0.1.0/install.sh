#!/usr/bin/env bash
# CXDT Linux bootstrap. Run from a checkout or server archive, or pipe the raw script to sudo bash.
set -euo pipefail
umask 077
stage=''
trap 'if [[ -n "$stage" ]]; then rm -rf -- "$stage"; fi' EXIT
fail() { printf 'CXDT: %s\n' "$*" >&2; exit 1; }

dependencies() {
  local missing=() tool reply
  for tool in curl tar openssl sha256sum; do
    command -v "$tool" >/dev/null || missing+=("${tool/sha256sum/coreutils}")
  done
  command -v docker >/dev/null || missing+=(docker.io)
  docker compose version >/dev/null 2>&1 || missing+=(docker-compose-v2)
  if ((${#missing[@]})); then
    if [[ "$(id -u)" = 0 && -r /etc/os-release ]] && grep -qx 'ID=ubuntu' /etc/os-release && [[ -t 0 ]]; then
      printf '缺少组件 %s。允许通过 apt 安装并启动 Docker 吗？[y/N] ' "${missing[*]}" >&2
      read -r reply || reply=''
      [[ "$reply" =~ ^[Yy]$ ]] || fail '已取消，未安装系统组件。'
      apt-get update
      apt-get install -y "${missing[@]}"
      systemctl start docker
    else
      fail "请安装缺少的组件后重试（${missing[*]}）。Docker 安装说明 https://docs.docker.com/engine/install/"
    fi
  fi
  docker info >/dev/null 2>&1 || fail '无法连接 Docker，请检查权限或运行 sudo systemctl start docker。'
}

main() {
  local target="${CXDT_DIR:-/opt/cxdt}" self="${BASH_SOURCE[0]:-}" root=''
  case "${1:-}" in
    --help|-h)
      printf '%s\n' 'sudo bash deploy/install.sh [--host IP或域名] [--control-port 8787] [--data 新目录]' \
        '不带参数只需填写地址。域名证书或反向代理请用 sudo bash deploy/install.sh setup。'
      return ;;
  esac
  [[ "$(uname -s)" = Linux && "$(uname -m)" =~ ^(x86_64|aarch64)$ ]] || fail '需要 Linux x64 或 arm64。'
  if [[ -n "$self" && -f "$(dirname -- "$self")/manage.sh" ]]; then
    root="$(cd -- "$(dirname -- "$self")/.." && pwd)"
  else
    [[ "$(id -u)" = 0 ]] || fail '在线安装请使用 sudo bash。'
    [[ "$target" = /* && "$target" != / && ! -L "$target" ]] || fail 'CXDT_DIR 必须是专用的绝对路径。'
    root="$target"
    if [[ -e "$root" && ! -f "$root/.cxdt-install" ]]; then
      fail "$root 已存在且不是本脚本安装的目录。请进入项目运行 sudo bash deploy/install.sh。"
    fi
  fi
  # The script may itself arrive on stdin. Only read interactive answers from a terminal in that case.
  if [[ ! -t 0 && -z "$self" ]] && (exec </dev/tty) 2>/dev/null; then exec </dev/tty; fi
  dependencies
  if [[ ! -e "$root" ]]; then
    stage="$(mktemp -d -- "$(dirname -- "$root")/.cxdt-XXXXXXXX")"
    mkdir "$stage/source"
    local repo=zgFei12138/cc-desk-tunnel version=0.1.0
    local release="https://raw.githubusercontent.com/$repo/cxdt-downloads/v$version" name="cxdt-server-$version.tar.gz"
    local download=(curl -fSsL --retry 2 --connect-timeout 20 --max-time 300)
    echo "正在下载 CXDT $version 服务端…"
    if "${download[@]}" "$release/SHA256SUMS" -o "$stage/SHA256SUMS"; then
      "${download[@]}" "$release/$name" -o "$stage/$name"
      (cd "$stage" && awk -v file="$name" '$2 == file {print $1 "  " file}' SHA256SUMS | sha256sum --status -c -) \
        || fail '服务端压缩包校验失败，已停止安装。'
      tar -xzf "$stage/$name" --no-same-owner -C "$stage/source"
    else
      echo '暂时无法获取预编译包，改用同版本源代码在本机构建。'
      "${download[@]}" "https://codeload.github.com/$repo/tar.gz/refs/tags/v$version" -o "$stage/source.tar.gz"
      tar -xzf "$stage/source.tar.gz" --strip-components=1 --no-same-owner -C "$stage/source"
    fi
    [[ -f "$stage/source/apps/server/src/codex.ts" && -f "$stage/source/deploy/manage.sh" ]] || fail '下载内容不完整。'
    touch "$stage/source/.cxdt-install"
    mv -T -- "$stage/source" "$root"
  fi
  case "${1:-}" in
    setup|init) bash "$root/deploy/manage.sh" "$@" ;;
    *) bash "$root/deploy/manage.sh" quick "$@" ;;
  esac
}
main "$@"
