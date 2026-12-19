# Self-hosting doctor

A read-only check for a Keenpix install that runs from the root `docker-compose.yml`. It
looks for settings that stop a service from starting, known operator mistakes, and,
when you ask, whether the running services and the prewarm queue are healthy.

It never writes files, never runs `docker` or any container command, never prints a
variable's value, and makes no network request unless you give it a probe URL.

Run it from the directory that holds your `.env` and `docker-compose.yml`, with Node.js
22.18 or later. It has no dependencies, so `pnpm install` is not needed.

```bash
node tooling/doctor/cli.mjs
node tooling/doctor/cli.mjs --env /srv/keenpix/.env --compose /srv/keenpix/docker-compose.yml
```

## What it checks

**Env file (offline).** It reads `./.env` by default, or `--env <file>`, and checks it
against the same rules the stack enforces at start-up:

- The five values Compose requires: `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET`,
  `KEENPIX_WORKER_SECRET`, `KEENPIX_SUPER_ADMIN_EMAIL`, and `KEENPIX_SUPER_ADMIN_PASSWORD`.
- Secrets that are too short, still the `.env.example` placeholder, or shared between
  auth and the worker.
- `KEENPIX_RUN_MIGRATIONS` and `KEENPIX_RUN_SEED`. The entrypoint turns a step off only
  for exactly `false`, `0`, or `no`, so `False` or `off` still runs it. With
  migrations off, each upgrade needs `docker compose run --rm app migrate`.
- `KEENPIX_MODE=cloud` in a self-host file, an `EMAIL_PROVIDER` without its credentials,
  and settings that must be set together (SMTP user and password, Google sign-in,
  Workbench credentials, Cloudflare for SaaS).
- An external `KEENPIX_CACHE_S3_ENDPOINT` without its own keys, invalid URLs, ports,
  and worker concurrency.
- Images left on `latest`, or set to different tags.

The doctor reports references such as `$NAME` and `${NAME}` as unknown. Single
quotes and escaped dollars keep text literal. With `--shell-env`, exported values
override settings interpolated by the bundled Compose file, such as
`BETTER_AUTH_SECRET`. The app reads migration, seed and email settings from
`env_file`. Shell exports cannot override those settings here. The doctor does
not evaluate custom Compose overrides or read Coolify or secret manager settings.

**Compose file (offline).** It reads `./docker-compose.yml` by default, or
`--compose <file>`, and reports a missing `worker`, `transform`, `app`, or `dragonfly`
service and a Dragonfly command without `--dbfilename` (snapshots pile up). It looks
for these markers in the text and does not parse YAML.

## Checking running services

Probes are off by default. Each one is a single `GET` to a fixed health path, with a
timeout (default 3000 ms, `--timeout`), no redirects, no proxy, and a 64 KB response
limit. Only loopback IP origins are accepted: `http://127.0.0.1:<port>` or
`http://[::1]:<port>`. Host names, including `localhost`, and paths are refused.

| Option | Request |
| --- | --- |
| `--app-url` | `GET /api/health` |
| `--transform-url` | `GET /health/ready` |
| `--worker-url` | `GET /health/details` |
| `--docs-url` | `GET /health` |

```bash
node tooling/doctor/cli.mjs --app-url http://127.0.0.1:3000 --docs-url http://127.0.0.1:3003
```

The bundled Compose file publishes only the app (3000) and docs (3003). Transform (3002)
and worker (3001) stay on the private network, so probe them through an SSH tunnel or a
temporary port mapping, or run the `docker compose exec` commands in
`apps/docs/content/self-hosting/health-and-operations.mdx`.

## Queue progress

With `--app-url`, `--observe <count>` samples the app's prewarm queue counts 2 to 10
times, `--interval` seconds apart (5 to 60, default 15). Add `--worker-url` when you can,
because the worker's own detector knows whether the queue is paused or rate-limited and
waits two minutes before it calls a stall.

```bash
node tooling/doctor/cli.mjs --app-url http://127.0.0.1:3000 \
  --worker-url http://127.0.0.1:3001 --observe 4 --interval 15
```

| Result | Meaning |
| --- | --- |
| `ok` | No jobs waiting, or jobs started, finished, or failed during the window. |
| `warn` | Jobs failed during the window. |
| `error` | The worker is refusing jobs or reports jobs waiting with no consumer for two minutes. |
| `info` | Jobs did not move, but the worker reports no stall: likely paused or rate-limited. |
| `unknown` | Jobs did not move and the worker was not probed, so a stall and a paused queue look the same. |

Only the worker can confirm a stall. Its latest readiness verdict takes precedence
over earlier samples of an idle queue. An unsuccessful HTTP response, including
the app's shutdown response, is an error even without `--strict`.

## Output and exit codes

`--format json` prints `{ version, summary, inspected, findings }`. Each finding has a
stable `id`, a `level` (`error`, `warn`, `unknown`, `info`, `ok`), a `message`, and
usually a `fix`. Messages name variables but never include their values.

| Exit code | Meaning |
| --- | --- |
| `0` | No errors. Warnings may remain unless you pass `--strict`. |
| `1` | At least one error, or a warning with `--strict`. |
| `2` | Invalid arguments, a probe URL that is not a loopback origin, or an unreadable file. |

## Tests

```bash
node --test tooling/doctor/doctor.test.mjs
```

The tests use synthetic env and Compose fixtures and a local HTTP server on
`127.0.0.1`. They do not need Docker or a running stack.
