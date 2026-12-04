# Docker development (Linux)

Runs the panel in Docker on a Linux machine: Node 24 in one image, your
checkout mounted into it.

| Service  | What it runs                                                     |
| -------- | ---------------------------------------------------------------- |
| `panel`  | `npm run dev` (Next.js and the server build) on port 3000        |
| `worker` | `npm run worker` (the queue and the scheduler), restarted on edit |

The containers use host networking, so the panel is at
http://serveros.localhost:3000 and each workspace at
`http://serveros.localhost:3000/{name}`. Browsers send every `*.localhost`
name to 127.0.0.1 themselves, so no `/etc/hosts` entries are needed.
Files the containers write belong to your own user.

## Setting up

```bash
docker/dev/dev.sh setup   # build, .env, npm install, APP_KEY, migrate
docker/dev/dev.sh up      # start the panel and the worker
```

`setup` points `APP_URL`, `APP_DOMAIN` and `SESSION_DOMAIN` in `.env` at
`serveros.localhost`. Then open http://serveros.localhost:3000: the web
installer asks for the code `docker/dev/dev.sh artisan install:code` prints,
and makes your account and first workspace. Mail goes to
`storage/logs/laravel.log`.

## Day to day

```bash
docker/dev/dev.sh logs [panel|worker]
docker/dev/dev.sh down
docker/dev/dev.sh shell
docker/dev/dev.sh artisan migrate
docker/dev/dev.sh npm install some-package
docker/dev/dev.sh test             # Vitest
docker/dev/dev.sh check            # typecheck, lint and tests
docker/dev/dev.sh build            # rebuild the image (new Node)
```

Port 3000 must be free on the machine.
