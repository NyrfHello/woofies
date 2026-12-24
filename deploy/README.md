# Plain Alpine Linux + OpenRC + Tailscale Deploy Guide

No Docker required. Runs `node /srv/bot/repo/dist/index.js` as the unprivileged `woofies` user under OpenRC `supervise-daemon`, with working directory `/srv/bot` so secrets and live data stay outside the Git checkout (where `git clean -fd` can never touch them):

```text
/srv/bot/
├── bare.git/   # bare Git repo (shared=group botops)
├── repo/       # checked-out code, node_modules, dist (group botops)
├── .env        # server-only secrets (chmod 640, root:botops)
├── data/       # live bot data (woofies:botops, 2770)
└── backups/    # pre-deploy and daily snapshots (root:botops, 2770)
```

## 1. Check Node version & Linux users on `alpinuxnux`

On the Alpine server:

```sh
apk search -v '^nodejs'
awk -F: '$3 >= 1000 { print $1 }' /etc/passwd
```

- `woofies` requires **Node ≥ 22.13.0** for built-in `node:sqlite`. (`setup-alpine.sh` enforces this check.)
- If you and your friend share one user and want separate accounts for audit logs:
  ```sh
  sudo adduser <friend-user>
  ```
  (Add their SSH public key to `/home/<friend-user>/.ssh/authorized_keys`.)

## 2. Bootstrap `/srv/bot` and the OpenRC service

Copy `deploy/` to `alpinuxnux` and run:

```sh
scp -r deploy <user>@100.70.227.99:/tmp/woofies-deploy
ssh <user>@100.70.227.99 'sudo sh /tmp/woofies-deploy/setup-alpine.sh <user1> [user2] && rm -rf /tmp/woofies-deploy'
```

Log out and back in (or reconnect SSH) so the new `botops` group membership applies.

> If you edit `deploy/post-receive` or `deploy/woofies.initd` later, re-copy them to `/srv/bot/bare.git/hooks/post-receive` (`root:botops`, `750`) or `/etc/init.d/woofies` (`root:root`, `755`).

## 3. Seed `.env` and `data/` (one-time)

Never run two instances with the same Discord token at the same time.

1. Stop any local copy of the bot first.
2. Copy `.env` (staged with `077` umask so it is never world-readable in `/tmp`):
   ```sh
   ssh <user>@100.70.227.99 'umask 077 && cat > /tmp/woofies.env' < .env
   ssh <user>@100.70.227.99 'sudo install -o root -g botops -m 640 /tmp/woofies.env /srv/bot/.env && rm -f /tmp/woofies.env'
   ```
3. Copy `data/` owned by `woofies:botops` (`0700`/`0600` on `creator-memory/`):
   ```sh
   ssh <user>@100.70.227.99 'mkdir -m 700 /tmp/woofies-data'
   scp -r data/. <user>@100.70.227.99:/tmp/woofies-data/
   ssh <user>@100.70.227.99 '
     sudo cp -a /tmp/woofies-data/. /srv/bot/data/ &&
     sudo chown -R woofies:botops /srv/bot/data &&
     sudo chmod 2770 /srv/bot/data &&
     if [ -d /srv/bot/data/creator-memory ]; then
       sudo chmod 700 /srv/bot/data/creator-memory &&
       sudo find /srv/bot/data/creator-memory -type f -exec chmod 600 {} +
     fi &&
     sudo rm -rf /tmp/woofies-data
   '
   ```

## 4. Add the Git remote and deploy

Use the Tailscale IP (`100.70.227.99`) rather than the MagicDNS name while `systemd-resolved`/NetworkManager reports a health warning:

```sh
git remote add server ssh://<user>@100.70.227.99/srv/bot/bare.git
git push origin main && git push server main
```

Every `git push server main` backs up live data (once `deploy/` is checked out), builds `dist/`, and runs `rc-service woofies restart`.

## 5. Day-to-day commands & 24/7 checklist

- **Helper CLI (from your PC):** symlink `deploy/woofies` into `~/.local/bin/woofies`:
  ```sh
  ln -sf "$HOME/Projects/woofies/deploy/woofies" "$HOME/.local/bin/woofies"
  ```
  Then run `woofies status`, `woofies logs`, `woofies errors`, `woofies restart`, `woofies health`, `woofies backup`, or `woofies deploy`. (Set `WOOFIES_HOST=<user>@100.70.227.99` if not connecting as `root`.)
- **Service & logs (on server):**
  ```sh
  sudo rc-service woofies status
  sudo rc-service woofies restart
  sudo tail -n 50 -f /var/log/woofies.log
  ```
- **After editing `/srv/bot/.env`:** run `sudo rc-service woofies restart`.
- **Log rotation:** `setup-alpine.sh` installs `deploy/woofies-rotate-log.sh` into `/etc/periodic/daily/woofies-log` (rotates `/var/log/woofies.log` when ≥ 10 MB, keeping 3 copies).
- **BIOS/UEFI:** enable **Restore on AC Power Loss** (since the battery is removed).
- **Daily backup cron** (`sudo crontab -e`):
  ```cron
  15 3 * * * /bin/sh /srv/bot/repo/deploy/backup.sh >> /var/log/woofies-backup.log 2>&1
  ```
- **Off-site copy:** periodically encrypt `/srv/bot/backups/` with `age` or `gpg` and copy it off the laptop (same disk does not protect against SSD failure).
- **Optional uptime alert:** ping a `healthchecks.io` URL from the end of the cron job.
