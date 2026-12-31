# VPS deployment and recovery

This page describes the configuration and helper scripts in this repository, not the state of any deployed server.
Read [deployment](deploy.md) for the build, the services, the settings the owner sets up once, migrations and how
backups are taken. Review the actual host, domain, secrets and release before using these commands.

## First install

1. Install Docker and Compose, and open only SSH, 80 and 443.
2. Check out a reviewed release, not a development branch. Point the domain's DNS record at the server.
3. Write `.env` and `backup-remote.env` ([deploy](deploy.md#what-the-owner-sets-up-once)), copy `backup.pub` to the
   path in `BACKUP_PUBLIC_KEY_FILE`, and `chmod 600` the two environment files.
4. `bash scripts/vps/update.sh`. The migrations run before the app starts. The proxy starts with a certificate of its
   own making and takes Let's Encrypt's a minute or two later.
5. Check: `docker compose -f docker-compose.prod.yml ps`, `https://<domain>/ready`, the console at `/admin/`, and
   `docker logs smartspend-certbot` for the certificate.
6. Within half an hour there must be a first backup off the server:
   `cat <BACKUP_DIR>/status/offsite`. Run a drill on another machine (below) before opening to people.

## Updating and going back

Update: check out the release and run `bash scripts/vps/update.sh` (or `bash scripts/vps/update.sh --image <repo>:<tag>`
when pulling from GHCR so nothing builds on the live host). It records the active and previous image references in
`.deploy-state`, migrates while the running release goes on answering, and replaces the containers; `up -d --build` would
remove them first. Most migrations only add, so going back is `scripts/vps/rollback.sh --previous` or
`scripts/vps/rollback.sh --git-ref <ref>` (optionally with `--image-tag <tag>`). It verifies or pulls the target image
before changing git HEAD or restoring data, checks every `app_stops` migration inside the target image when `--git-ref`
is omitted, fails closed when a requested local image tag is absent without `--git-ref`, and polls `/ready` after
switching. Set `ALERT_WEBHOOK_URL` as a GitHub Actions repository secret so `.github/workflows/ci.yml`'s `notify-failure` job reports
`main` failures, and enable GitHub branch protection on `main`. `scripts/vps/preflight.sh` (accepting `--image` / `--tag` or defaulting to the running container's image)
checks, before a migration, that MySQL answers, that the copies off the server are recent, that the live database matches
the currently running release (`--strict`), and that `__drizzle_migrations` matches a valid prefix of the incoming
image's journal (`--check-journal`, listing any pending migrations).

A migration the running release cannot work beside is different ([deploy](deploy.md#database)): `update.sh` stops the app
and the jobs, prints the moment until which the data was still as before, and migrates. How long that takes grows with
the data, so run it on a restored copy first and choose a quiet hour. If it does not finish, the app stays stopped; run
`update.sh` again and it goes on from there. An earlier release does not run on the migrated data, and `rollback.sh`
refuses it. Going back then takes the data back too, and what was saved after that moment stays only in
`<database>_before_<time>`:

```bash
bash scripts/vps/restore.sh --until "<the moment update.sh printed>" --leave-stopped
bash scripts/vps/rollback.sh --git-ref <ref>
```

or, to a full backup from before the update, `scripts/vps/rollback.sh --git-ref <ref> --db-backup <name>`.

## Restore

The machine that restores needs the checkout, `.env`, `backup-remote.env`, the private key, and on the host
`rclone` (to fetch) and `mysqlbinlog` (only for `--until`; MySQL's `mysql-client` package has it, the MySQL image does
not). Then, as root:

```bash
export BACKUP_PRIVATE_KEY_FILE=/root/backup-private.pem
set -a; . ./backup-remote.env; set +a
docker compose -f docker-compose.prod.yml up -d mysql           # on an empty machine
bash scripts/vps/restore.sh --from-remote                       # the newest full
bash scripts/vps/restore.sh --from-remote --until "2026-12-30 14:05:00"   # or to a minute, in UTC
bash scripts/vps/update.sh
```

- While it loads, the app and the jobs are stopped and the phone app is told the server is being worked on.
- What was live stays in `<database>_before_<time>`; drop it once the restored data is confirmed.
- After a restore the history starts again from a new full, which `ops` takes on its own.
- Remove the private key from the machine afterwards.

**Drill, monthly, on a second machine:** `bash scripts/vps/restore.sh --from-remote --drill` (add `--until` to drill
the replay). It loads the copy into a scratch database, checks it and drops it; note how long it took.

## Investigating a failure

- `docker compose -f docker-compose.prod.yml ps` and `logs --tail=100 app`, `ops`, `backup-offsite`.
- MySQL: `docker exec smartspend-mysql mysqladmin ping --protocol=socket`; Redis:
  `docker exec smartspend-redis redis-cli info memory`. The compose file enables MySQL's slow query log; ask the
  server's `slow_query_log_file` setting for its path.
- A full disk: MySQL holds writes instead of refusing them. Delete `<BACKUP_DIR>/disk.reserve` if it is still there,
  then enlarge the disk.
- `/health` only says the process answers; `/ready` checks that the database stores a row, Redis answers, and no
  migration in `db/migrations/meta/_journal.json` is pending.
