#!/bin/sh
set -eu
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root: sudo sh deploy/setup-alpine.sh <user1> [user2 ...]" >&2
  exit 1
fi

if [ "$#" -lt 1 ]; then
  echo "Usage: sudo sh deploy/setup-alpine.sh <user1> [user2 ...]" >&2
  exit 1
fi

for user in "$@"; do
  if ! id "$user" >/dev/null 2>&1; then
    echo "Error: Linux user '$user' does not exist." >&2
    exit 1
  fi
done

apk add --no-cache git nodejs npm sudo

NODE_BIN="$(command -v node)"
RC_SERVICE="/sbin/rc-service"
if [ ! -x "$RC_SERVICE" ]; then
  echo "Error: $RC_SERVICE not found." >&2
  exit 1
fi

"$NODE_BIN" -e '
const [maj, min] = process.versions.node.split(".").map(Number);
if (maj < 22 || (maj === 22 && min < 13)) {
  console.error(`Error: Node >= 22.13.0 is required for node:sqlite (found ${process.version}).`);
  console.error("Upgrade Alpine or install a Node >= 22.13.0 package (e.g. nodejs-current) before continuing.");
  process.exit(1);
}
'

grep -q '^botops:' /etc/group || addgroup -S botops
grep -q '^woofies:' /etc/group || addgroup -S woofies
id woofies >/dev/null 2>&1 || adduser -S -D -H -s /sbin/nologin -G woofies woofies
# Keep woofies strictly isolated from botops so bot RCE cannot alter repo/hooks/backups.
delgroup woofies botops 2>/dev/null || true

for user in "$@"; do
  addgroup "$user" botops 2>/dev/null || true
done

mkdir -p /srv/bot/bare.git /srv/bot/repo /srv/bot/data /srv/bot/backups /usr/local/lib/woofies

chown root:botops /srv/bot /srv/bot/bare.git /srv/bot/repo /srv/bot/backups
chmod 751 /srv/bot
chmod 2775 /srv/bot/bare.git /srv/bot/repo
chmod 2770 /srv/bot/backups

chown woofies:woofies /srv/bot/data
chmod 700 /srv/bot/data

# Migrate existing .env ownership so woofies keeps read access without botops membership.
if [ -f /srv/bot/.env ]; then
  chown root:woofies /srv/bot/.env
  chmod 640 /srv/bot/.env
fi

if [ ! -f /srv/bot/bare.git/HEAD ]; then
  git init --bare --shared=group /srv/bot/bare.git
fi
git config --file /srv/bot/bare.git/config core.sharedRepository group
git -C /srv/bot/bare.git symbolic-ref HEAD refs/heads/main
chown -R root:botops /srv/bot/bare.git
find /srv/bot/bare.git -type d -exec chmod 2775 {} +
# Sticky bit on top-level bare dir prevents botops from renaming root-owned hooks/ or unlinking config.
chmod 3775 /srv/bot/bare.git
# Prevent botops from replacing hooks or injecting core.hooksPath/core.fsmonitor.
chown root:root /srv/bot/bare.git/hooks /srv/bot/bare.git/config
chmod 755 /srv/bot/bare.git/hooks
chmod 644 /srv/bot/bare.git/config

for user in "$@"; do
  for dir in /srv/bot/bare.git /srv/bot/repo; do
    if ! sudo -u "$user" git config --global --get-all safe.directory 2>/dev/null | grep -Fxq "$dir"; then
      sudo -u "$user" git config --global --add safe.directory "$dir"
    fi
  done
done

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"

if [ -f "$SCRIPT_DIR/backup.sh" ] && [ -f "$SCRIPT_DIR/backup-sqlite.cjs" ]; then
  install -o root -g root -m 755 "$SCRIPT_DIR/backup.sh" /usr/local/lib/woofies/backup.sh
  install -o root -g root -m 644 "$SCRIPT_DIR/backup-sqlite.cjs" /usr/local/lib/woofies/backup-sqlite.cjs
else
  echo "Warning: backup.sh or backup-sqlite.cjs missing; install them to /usr/local/lib/woofies/ manually." >&2
fi

if [ -f "$SCRIPT_DIR/post-receive" ]; then
  cp "$SCRIPT_DIR/post-receive" /srv/bot/bare.git/hooks/post-receive
  chown root:botops /srv/bot/bare.git/hooks/post-receive
  chmod 750 /srv/bot/bare.git/hooks/post-receive
else
  echo "Warning: $SCRIPT_DIR/post-receive not found; install it manually." >&2
fi

if [ -f "$SCRIPT_DIR/woofies.initd" ]; then
  sed "s|^command=.*|command=\"$NODE_BIN\"|" "$SCRIPT_DIR/woofies.initd" > /etc/init.d/woofies
  chown root:root /etc/init.d/woofies
  chmod 755 /etc/init.d/woofies
  if command -v rc-update >/dev/null 2>&1; then
    rc-update add woofies default
  fi
else
  echo "Warning: $SCRIPT_DIR/woofies.initd not found; install it manually." >&2
fi

if [ -f "$SCRIPT_DIR/woofies-rotate-log.sh" ]; then
  cp "$SCRIPT_DIR/woofies-rotate-log.sh" /etc/periodic/daily/woofies-log
  chown root:root /etc/periodic/daily/woofies-log
  chmod 755 /etc/periodic/daily/woofies-log
fi

TMP_SUDOERS="$(mktemp /tmp/woofies-sudoers.XXXXXX)"
trap 'rm -f "$TMP_SUDOERS"' EXIT
cat > "$TMP_SUDOERS" <<EOF
%botops ALL=(root) NOPASSWD: $RC_SERVICE woofies restart, $RC_SERVICE woofies start, $RC_SERVICE woofies stop, $RC_SERVICE woofies status
%botops ALL=(woofies) NOPASSWD: $NODE_BIN /usr/local/lib/woofies/backup-sqlite.cjs
EOF
chown root:root "$TMP_SUDOERS"
chmod 440 "$TMP_SUDOERS"
visudo -cf "$TMP_SUDOERS"
mkdir -p /etc/sudoers.d
mv "$TMP_SUDOERS" /etc/sudoers.d/woofies
trap - EXIT

echo "Setup complete for: $* (Node $("$NODE_BIN" -v))"
if [ "$#" -eq 1 ]; then
  echo "Note: only 1 user was added. Re-run later with a second user if you separate Linux accounts."
fi
echo "Log out and back in so the botops group membership takes effect."
