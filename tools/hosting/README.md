# One-host deployment

Runs the whole control plane on one small virtual machine: PostgreSQL, the API, the worker and Caddy for HTTPS. It is the interim host for judging (decision-log DL-010), not the target in [ADR-001](../../docs/ADR/ADR-001-forge-plus-remote-control-plane.md): there is one machine, no failover and no off-host backup.

| File           | What it does                                                                |
| -------------- | --------------------------------------------------------------------------- |
| `compose.yaml` | The services. Only Caddy publishes ports (80 and 443)                       |
| `Caddyfile`    | HTTPS for the API; the certificate is requested and renewed automatically   |
| `setup.sh`     | Writes `secrets/` once: passwords, the database certificate, settings files |

## Requirements

- A Linux machine with 2 vCPU, 4 GB of memory, Docker, Compose and Buildx. Open ports 80 and 443 only. `setup.sh` adds 4 GB of swap, which building an image on the machine needs.
- A domain name that points to it. Certificates need the name to resolve first.
- The Forge app ID and the ID of the Forge environment it serves (`forge environments list`).

## Deploy

On the server, as root, with the repository's files in `src/`:

1. Build the image: `docker build -f src/apps/control-plane/Dockerfile --build-arg POS_BUILD_SHA=<commit> --build-arg POS_VERSION=<version> -t pos-control-plane:<commit> src`
2. Copy `compose.yaml`, `Caddyfile`, `setup.sh`, `site/` (the privacy policy, served at `/privacy`) and `apps/control-plane/db/bootstrap-roles.sql` into one folder.
3. Run `setup.sh` with the settings named at the top of the file. The Ollama key goes in on standard input.
4. Write `.env` with `POS_IMAGE` and `POS_DOMAIN`, then run `docker compose up -d`. Migrations run before the API and the worker start.
5. Check `https://<domain>/v1/health`.

To update, build the new commit, change `POS_IMAGE` in `.env` and run `docker compose up -d` again.

## Security notes

- `POS_ENV=prod` accepts calls from the Forge production environment only, and requires a verified TLS connection to the database, which `setup.sh` provides with a private certificate.
- The API and worker containers run as a non-root user with a read-only file system. The database has no route to the internet.
- Published procedure versions are signed with a key in `secrets/`. Losing it means older signatures can no longer be checked.
- `secrets/` is readable by root only. Never copy it off the server or into the repository.
- `POS_AI_DAILY_CALL_CAP` limits model calls per workspace per day. A draft uses two to five calls. Past the limit, the drafter writes a plain skeleton.
