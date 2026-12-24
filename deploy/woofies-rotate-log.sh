#!/bin/sh
set -eu

LOG="/var/log/woofies.log"
MAX_BYTES=10485760
KEEP=3

[ -f "$LOG" ] || exit 0
size="$(wc -c < "$LOG")"
[ "$size" -ge "$MAX_BYTES" ] || exit 0

i="$KEEP"
while [ "$i" -gt 1 ]; do
  prev=$((i - 1))
  [ -f "$LOG.$prev" ] && mv "$LOG.$prev" "$LOG.$i"
  i="$prev"
done

cp -p "$LOG" "$LOG.1"
# Truncate in place so supervise-daemon keeps writing cleanly without a restart.
: > "$LOG"
