#!/usr/bin/env bash
set -Eeuo pipefail

ARCHIVE="${1:?release archive is required}"
APP_DIR="${2:-/opt/jiayouhui}"
PM2_APP="${3:-jiayouhui}"
BASE_URL="${BASE_URL:-http://127.0.0.1:3000}"
BACKUP_ROOT="${DEPLOY_BACKUP_ROOT:-/opt/jiayouhui-deploy-backups}"
DEPLOY_SUDO="${DEPLOY_SUDO:-}"
DEPLOY_REVISION="${DEPLOY_REVISION:-}"
RESTART_COMMAND="${DEPLOY_RESTART_COMMAND:-pm2 restart $PM2_APP --update-env}"
SMOKE_COMMAND="${DEPLOY_SMOKE_COMMAND:-BASE_URL=$BASE_URL bash deploy/smoke-test.sh}"

test -f "$ARCHIVE"
test -d "$APP_DIR"
test "$APP_DIR" != "/"
test "$APP_DIR" != "."

run_root() {
  if [ -n "$DEPLOY_SUDO" ]; then
    "$DEPLOY_SUDO" "$@"
  else
    "$@"
  fi
}

timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_DIR="$BACKUP_ROOT/$PM2_APP"
BACKUP_FILE="$BACKUP_DIR/${timestamp}-$$.tar.gz"
committed=0
restored=0

restore_previous() {
  if [ "$restored" = "1" ]; then return; fi
  restored=1
  echo "部署失败，恢复发布前文件：$BACKUP_FILE" >&2
  run_root find "$APP_DIR" -mindepth 1 -maxdepth 1 \
    ! -name config.local.json \
    ! -name tmp \
    ! -name logs \
    ! -name .git \
    ! -name node_modules \
    ! -name .env \
    -exec rm -rf -- {} +
  run_root tar -xzf "$BACKUP_FILE" -C "$APP_DIR"
  if ! bash -c "$RESTART_COMMAND"; then
    echo "恢复文件后重启失败，请人工检查 PM2" >&2
  fi
}

on_exit() {
  rc=$?
  if [ "$rc" -ne 0 ] && [ "$committed" != "1" ] && [ -f "$BACKUP_FILE" ]; then
    restore_previous || true
  fi
  exit "$rc"
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

run_root mkdir -p "$BACKUP_DIR"
run_root chmod 700 "$BACKUP_ROOT" "$BACKUP_DIR" 2>/dev/null || true
run_root tar --force-local -C "$APP_DIR" \
  --exclude='./config.local.json' \
  --exclude='./tmp' \
  --exclude='./logs' \
  --exclude='./.git' \
  --exclude='./node_modules' \
  --exclude='./.env' \
  -czf "$BACKUP_FILE" .
run_root chmod 600 "$BACKUP_FILE"

# 已退役的一次性实验页面不属于新归档，删除后避免旧文件残留。
run_root rm -f \
  "$APP_DIR/public/profile-test.html" "$APP_DIR/public/profile-test.css" "$APP_DIR/public/js/profile-test.js" \
  "$APP_DIR/public/plan-map-lab.html" "$APP_DIR/public/js/plan-map-lab.js" \
  "$APP_DIR/public/route-lab.html" "$APP_DIR/public/js/route-lab.js"
run_root tar --force-local -xzf "$ARCHIVE" -C "$APP_DIR"
# 发现页周更缓存由服务器持续采集，发布包里的旧种子不应覆盖它。
if run_root tar --force-local -tzf "$BACKUP_FILE" | grep -qx './data/discovery-news.json'; then
  run_root tar --force-local -xzf "$BACKUP_FILE" -C "$APP_DIR" ./data/discovery-news.json
fi
if [ -n "$DEPLOY_REVISION" ]; then
  printf '%s\n' "$DEPLOY_REVISION" | run_root tee "$APP_DIR/.deploy-revision" >/dev/null
fi
run_root sed -i 's/\r$//' "$APP_DIR/deploy/smoke-test.sh" "$APP_DIR/deploy/server-setup.sh" "$APP_DIR/启动.sh"

cd "$APP_DIR"
bash -c "$RESTART_COMMAND"
sleep 3
if ! bash -c "$SMOKE_COMMAND"; then
  exit 1
fi

committed=1
run_root rm -f "$BACKUP_FILE"
echo "部署与冒烟成功：$APP_DIR"
