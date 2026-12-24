#!/bin/sh
set -eu
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

REPO_DIR="${REPO_DIR:-/srv/bot/repo}"
DATA_DIR="/srv/bot/data"
BACKUP_DIR="${BACKUP_DIR:-/srv/bot/backups}"
KEEP_DAYS="${KEEP_DAYS:-14}"
BACKUP_SCRIPT="$REPO_DIR/deploy/backup-sqlite.cjs"
NODE_BIN="$(command -v node)"

if [ ! -f "$BACKUP_SCRIPT" ]; then
  echo "backup: $BACKUP_SCRIPT not found; skipping."
  exit 0
fi

mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TMP_DB=""
TMP_JSON=""
trap 'rm -f "$TMP_DB" "$TMP_JSON"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# Run SQLite snapshot as the woofies service user so 0700/0600 permissions stay intact.
TMP_DB="$BACKUP_DIR/.memory-$STAMP.$$.db.tmp"
rc=0
sudo -n -u woofies "$NODE_BIN" "$BACKUP_SCRIPT" > "$TMP_DB" || rc=$?
if [ "$rc" -eq 0 ]; then
  chmod 640 "$TMP_DB"
  mv "$TMP_DB" "$BACKUP_DIR/memory-$STAMP.db"
  TMP_DB=""
  echo "backup: saved $BACKUP_DIR/memory-$STAMP.db"
elif [ "$rc" -eq 3 ]; then
  rm -f "$TMP_DB"
  TMP_DB=""
  echo "backup: no memory.db present yet; skipping SQLite snapshot."
else
  exit "$rc"
fi

for name in settings.json stats.json creator-checkins.json; do
  if [ -f "$DATA_DIR/$name" ]; then
    TMP_JSON="$BACKUP_DIR/.$name.$STAMP.$$.tmp"
    cp "$DATA_DIR/$name" "$TMP_JSON"
    chmod 640 "$TMP_JSON"
    mv "$TMP_JSON" "$BACKUP_DIR/${name%.json}-$STAMP.json"
    TMP_JSON=""
    echo "backup: saved $BACKUP_DIR/${name%.json}-$STAMP.json"
  fi
done

find "$BACKUP_DIR" -maxdepth 1 -type f \
  \( -name 'memory-*.db' -o -name 'settings-*.json' -o -name 'stats-*.json' -o -name 'creator-checkins-*.json' \) \
  -mtime +"$KEEP_DAYS" -delete
