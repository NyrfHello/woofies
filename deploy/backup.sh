#!/bin/sh
set -eu
umask 077
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

DATA_DIR="/srv/bot/data"
BACKUP_DIR="${BACKUP_DIR:-/srv/bot/backups}"
KEEP_DAYS="${KEEP_DAYS:-14}"
BACKUP_SCRIPT="${BACKUP_SCRIPT:-/usr/local/lib/woofies/backup-sqlite.cjs}"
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
  chmod 600 "$TMP_DB"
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

if [ ! -x "$DATA_DIR" ]; then
  echo "backup: skipping JSON files (requires root or woofies read access to $DATA_DIR)."
else
  for name in settings.json stats.json creator-checkins.json creator-mood.json creator-sleep.json; do
    if [ -f "$DATA_DIR/$name" ] && [ ! -L "$DATA_DIR/$name" ] && [ -r "$DATA_DIR/$name" ]; then
      TMP_JSON="$BACKUP_DIR/.$name.$STAMP.$$.tmp"
      cp -P "$DATA_DIR/$name" "$TMP_JSON"
      chmod 640 "$TMP_JSON"
      mv "$TMP_JSON" "$BACKUP_DIR/${name%.json}-$STAMP.json"
      TMP_JSON=""
      echo "backup: saved $BACKUP_DIR/${name%.json}-$STAMP.json"
    fi
  done

  # These files can contain creator phone/LID JIDs; keep backup copies mode 0600 and skip symlinks or unreadable files.
  for name in creator-pending-sleep.json wa-creator-lid.json; do
    if [ -f "$DATA_DIR/$name" ] && [ ! -L "$DATA_DIR/$name" ]; then
      if [ -r "$DATA_DIR/$name" ]; then
        TMP_JSON="$BACKUP_DIR/.$name.$STAMP.$$.tmp"
        (umask 077 && cp -P "$DATA_DIR/$name" "$TMP_JSON")
        chmod 600 "$TMP_JSON"
        mv "$TMP_JSON" "$BACKUP_DIR/${name%.json}-$STAMP.json"
        TMP_JSON=""
        echo "backup: saved $BACKUP_DIR/${name%.json}-$STAMP.json"
      else
        echo "backup: skipping $name (requires root or woofies read access)."
      fi
    fi
  done
fi

find "$BACKUP_DIR" -maxdepth 1 -type f \
  \( -name 'memory-*.db' -o -name 'settings-*.json' -o -name 'stats-*.json' -o -name 'creator-checkins-*.json' -o -name 'creator-mood-*.json' -o -name 'creator-sleep-*.json' -o -name 'creator-pending-sleep-*.json' -o -name 'wa-creator-lid-*.json' \) \
  -mtime +"$KEEP_DAYS" -delete
