![Static Badge](https://img.shields.io/badge/4.1-blue?style=flat&logo=svelte&label=svelte)
![Static Badge](https://img.shields.io/badge/2.10-blue?style=flat&label=skeletonlabs)
![Static Badge](https://img.shields.io/badge/5.4-blue?style=flat&logo=vite&label=vite)
![Static Badge](https://img.shields.io/badge/5.5-blue?style=flat&logo=typescript&label=typescript)
![Static Badge](https://img.shields.io/badge/0.5-blue?style=flat&logo=tailwindcss&label=tailwind)

# SINDIT Frontend

SINDIT (SINTEF Digital Twin) is a framework for digital twins: a knowledge graph of your assets, their properties and how they relate, with live values from the systems they come from, and sharing through a dataspace (EDC). This repository is its web interface, a SvelteKit app: sign in, choose a workspace, draw and edit the graph on a canvas with live values, and manage connections, the secrets in your vault and dataspaces. Its server passes the browser's requests on to the [SINDIT backend](https://gitlab.sintef.no/sct/sd/sindit/sindit) and keeps the sign-in. The backend's repository sets up all of SINDIT, this frontend included.

## Quick start

With Docker (Compose 2.20 or later; on Windows in WSL 2) and git, as in the [backend's quick start](https://gitlab.sintef.no/sct/sd/sindit/sindit/-/blob/develop/README.md#quick-start):

1. Clone both repositories side by side, from `develop` (`main`, the default branch, gets this setup with the next releases):
   ```bash
   git clone --branch develop https://gitlab.sintef.no/sct/sd/sindit/sindit.git sindit
   git clone --branch develop https://gitlab.sintef.no/sct/sd/sindit/sindit-frontend.git sindit-frontend
   cd sindit
   ```
2. Set up and start (the first time takes several minutes, then it asks for the first user):
   ```bash
   ./setup.sh
   ```
3. Open `http://localhost:5173`, click **Sign in** at the top right and sign in with that user.

## Install options

The quick start is D1. The backend's [docs/install.md](https://gitlab.sintef.no/sct/sd/sindit/sindit/-/blob/develop/docs/install.md) has every option's steps; the table names this repository's part of each.

| Option                                                                         | What runs where                                                                           | Sign-in            | When to choose it                                         | The frontend                |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- | ------------------ | --------------------------------------------------------- | --------------------------- |
| [D1 Everything, with Keycloak][d1]: `./setup.sh`                               | GraphDB, Vault, Keycloak, backend and frontend in Docker                                  | Keycloak in Docker | the default: trying SINDIT, or one machine for a team     | [built by the setup][setup] |
| [D2 Everything, without Keycloak][d2]: `./setup.sh --accounts`                 | GraphDB, Vault, backend and frontend in Docker                                            | accounts file      | a few users, no Keycloak to run                           | [built by the setup][setup] |
| [D3 Everything, with your own Keycloak][d3]: `./setup.sh --keycloak-url <url>` | GraphDB, Vault, backend and frontend in Docker; Keycloak elsewhere                        | your Keycloak      | your organisation already runs Keycloak                   | [built by the setup][setup] |
| [D4 Backend only][d4]: `./setup.sh --no-frontend`                              | GraphDB, Vault and backend (and Keycloak) in Docker                                       | any of the above   | API use, or a frontend run elsewhere                      | none, or [from source][src] |
| [D5 Services in Docker, code from source][d5]: `./setup.sh --services-only`    | GraphDB, Vault and Keycloak in Docker; backend (uv) and frontend (npm) from the checkouts | Keycloak in Docker | developing SINDIT                                         | [from source][src]          |
| [D6 Frontend only, in Docker][d6]                                              | the frontend in Docker, from its own checkout                                             | the backend's      | a frontend against a backend elsewhere (D4, L1, a server) | [in Docker][docker]         |
| [L1 Everything local, without Keycloak][l1]                                    | GraphDB from its distribution, backend (uv) and frontend (npm), no Docker                 | accounts file      | no Docker available                                       | [from source][src]          |
| [L2 Everything local, with your own Keycloak][l2]                              | as L1; Keycloak elsewhere                                                                 | your Keycloak      | no Docker, with Keycloak                                  | [from source][src]          |
| [Python package (PyPI)][pypi]                                                  | not supported                                                                             | –                  | never: the package on PyPI is old; install from source    | –                           |

[d1]: https://gitlab.sintef.no/sct/sd/sindit/sindit/-/blob/develop/docs/install.md#d1-everything-with-keycloak
[d2]: https://gitlab.sintef.no/sct/sd/sindit/sindit/-/blob/develop/docs/install.md#d2-everything-without-keycloak
[d3]: https://gitlab.sintef.no/sct/sd/sindit/sindit/-/blob/develop/docs/install.md#d3-everything-with-your-own-keycloak
[d4]: https://gitlab.sintef.no/sct/sd/sindit/sindit/-/blob/develop/docs/install.md#d4-backend-only
[d5]: https://gitlab.sintef.no/sct/sd/sindit/sindit/-/blob/develop/docs/install.md#d5-services-in-docker-code-from-source
[d6]: https://gitlab.sintef.no/sct/sd/sindit/sindit/-/blob/develop/docs/install.md#d6-frontend-only-in-docker
[l1]: https://gitlab.sintef.no/sct/sd/sindit/sindit/-/blob/develop/docs/install.md#l1-everything-local-without-keycloak
[l2]: https://gitlab.sintef.no/sct/sd/sindit/sindit/-/blob/develop/docs/install.md#l2-everything-local-with-your-own-keycloak
[pypi]: https://gitlab.sintef.no/sct/sd/sindit/sindit/-/blob/develop/docs/install.md#the-python-package-pypi
[setup]: #with-the-backends-setup-d1-to-d3
[src]: #run-from-source
[docker]: #run-frontend-in-docker

The backend's [add-ons](https://gitlab.sintef.no/sct/sd/sindit/sindit/-/blob/develop/docs/install.md#add-ons) apply to any option: [secrets](https://gitlab.sintef.no/sct/sd/sindit/sindit/-/blob/develop/docs/install.md#secrets-hashicorp-vault-or-the-file-vault) (HashiCorp Vault, the Docker default, or the file vault), a [dataspace](https://gitlab.sintef.no/sct/sd/sindit/sindit/-/blob/develop/docs/install.md#dataspace-edc) (set `PUBLIC_SINDIT_BACKEND_PUBLIC_URL`, see [Configuration](docs/configuration.md#environment-variables)), a server, updates, backup. Every setting of the frontend: [docs/configuration.md](docs/configuration.md).

### With the backend's setup (D1 to D3)

1. Clone this repository next to the backend's (as in the [quick start](#quick-start)), or set `SINDIT_FRONTEND_DIR` in the backend's `.env` to its folder.
2. In the backend's folder, run `./setup.sh` with the option's flags (the table above). It builds the frontend's image from this checkout and sets its variables itself.
3. After `git pull` here, run `./setup.sh` again: it rebuilds the image.

### Run frontend in docker

D6: the frontend on its own, from this checkout, against a backend that runs elsewhere. It needs Docker with Compose.

1. `cp .env.example .env` and set at least `PUBLIC_SINDIT_BACKEND_API` (every variable is explained there and in [docs/configuration.md](docs/configuration.md)). In the container `localhost` is the container itself: for a backend on this machine use `http://host.docker.internal:9017`, and let the backend listen on an address the container reaches (not only `127.0.0.1`; a backend from source, as in L1, listens on every address; the backend's Docker setup, D4, publishes its API on `127.0.0.1` only, so run the frontend [from source](#run-from-source) against that one). `.env.example` assumes Keycloak (`PUBLIC_USE_KEYCLOAK=true`): set `PUBLIC_KEYCLOAK_ACCOUNT_URL` to your Keycloak's account console, or, for a backend with an accounts file (D2, L1), `PUBLIC_USE_KEYCLOAK=false`. If people or an EDC connector reach the backend at another URL than the frontend's server does, set that URL as `PUBLIC_SINDIT_BACKEND_PUBLIC_URL` (About page link, dataspace form default; unset, the About page shows `PUBLIC_SINDIT_BACKEND_API` as text, not as a link).
2. `docker compose up -d --build`
3. Open http://localhost:5173 (`SINDIT_FRONTEND_PORT`; `SINDIT_FRONTEND_BIND` is `127.0.0.1` by default). The sign-in cookies are `Secure`: browsers accept them over plain HTTP only on `localhost`, so serve any other address through HTTPS.

`docker compose down` stops it; after `git pull`, step 2 rebuilds it. How the image works, and why one frontend container per backend: [docs/configuration.md](docs/configuration.md#docker-image).

### Run from source

D5, L1, L2 and development: `npm run dev` against a backend this machine reaches.

1. Use Node.js 22, as the Docker image and CI do (22.13 or newer; 20.19 or newer and 24 or newer also work, 23 does not): `.npmrc` sets `engine-strict`, so `npm install` stops on an older version.
2. `cp .env.example .env` and set `PUBLIC_SINDIT_BACKEND_API` (`http://localhost:9017` for a backend on this machine) and, as the backend signs in, `PUBLIC_USE_KEYCLOAK` and `PUBLIC_KEYCLOAK_ACCOUNT_URL`:
   - D5: `PUBLIC_USE_KEYCLOAK=true`, `PUBLIC_KEYCLOAK_ACCOUNT_URL=http://localhost:8081/realms/sindit/account`;
   - L1: `PUBLIC_USE_KEYCLOAK=false`;
   - L2: `PUBLIC_USE_KEYCLOAK=true`, `PUBLIC_KEYCLOAK_ACCOUNT_URL=<Keycloak URL>/realms/sindit/account`.
3. Install the dependencies and start the development server:
   ```bash
   npm install
   npm run dev
   ```
4. Open http://localhost:5173 and sign in.

A production build instead of the development server: `npm run build`, then `node --env-file=.env build` (port 3000; `PORT=5173 node --env-file=.env build` for another). The built server reads no `.env` by itself, and neither does `npm start`.

### Build and run the image by hand

Without Compose, with the `.env` of [Run frontend in docker](#run-frontend-in-docker) step 1:

1. `docker build -t sindit-frontend .`
2. `docker run --env-file .env --add-host=host.docker.internal:host-gateway -d -p 127.0.0.1:5173:3000 --name sindit-frontend sindit-frontend`
3. Open http://localhost:5173.

Or use the image CI builds for each release in the project's container registry (it needs access to the project on SINTEF's GitLab):

1. Create a [personal access token](https://docs.gitlab.com/ee/user/profile/personal_access_tokens.html) with the `read_registry` scope.
2. `docker login gitlab.sintef.no:5050 -u <your GitLab username>`, and give the token as the password when it asks.
3. `docker run --env-file .env --add-host=host.docker.internal:host-gateway -d -p 127.0.0.1:5173:3000 --name sindit-frontend gitlab.sintef.no:5050/sct/sd/sindit/sindit-frontend/sindit-frontend:latest`

## Development

The development server, as in [Run from source](#run-from-source): `npm install`, then `npm run dev` (http://localhost:5173).

Run tests:

```bash
npm run test
```

The tests need no `.env`: `vitest-setup.js` sets the two backend variables to fixed test values (a local `.env` or shell variables don't change them). They also check that every relative link and anchor in the Markdown files resolves.

Check types and lint (the CI `check` job runs both, and fails on an error in either):

```bash
npm run check
npm run lint
```

Smoke-test the built server (the CI `smoke-test` job runs it, and `docker-smoke-test` does the same against the Docker image, also before a tag's image is pushed): it builds, starts `node build` and expects `/` and `/about` to answer 200 with no error in the server's output. `npm run dev` and the unit tests don't run the built server, so they can pass while it fails.

```bash
npm run test:smoke
```

### SvelteKit on Svelte 4

The frontend is on Svelte 4. SvelteKit 2.12 and newer decide at runtime whether they run on Svelte 4; in the built server that check says Svelte 5, and every page answers 500 with `$state is not defined` (release 0.4.0). `vite-plugins/svelte4-server-state.ts` sets the check to Svelte 4 in the server build, and fails the build if SvelteKit's code no longer has it. `@sveltejs/kit` is pinned exactly (2.70.4) so that `npm audit fix` or an update can't change it unnoticed: raise it on purpose and run `npm run test:smoke`. Both go away with the Svelte 5 migration.

### Run using vscode Run & Debug launcher

This configuration can be applied to launch the application:

```bash
    "configurations": [
        {
            "command": "npm run dev",
            "name": "Run npm dev",
            "request": "launch",
            "type": "node-terminal",
            "env": {
                "NODE_ENV": "development",
                "PUBLIC_SINDIT_BACKEND_API": "http://localhost:9017",
                "PUBLIC_SINDIT_BACKEND_API_BASE_URI": "http://"
            }
        }
    ]
```

## Documentation

- [Using the frontend](docs/usage.md): sign-in, the workspace of a tab, live values on the canvas, the vault, dataspaces, data kept in the browser, prototype pages, the contact form.
- [Configuration](docs/configuration.md): every environment variable, the backend's URL, the Docker image, one frontend container per backend.
- [Refresh tokens](docs/auth-refresh-tokens.md): how the sign-in's tokens are kept and renewed.
- The backend: [README](https://gitlab.sintef.no/sct/sd/sindit/sindit/-/blob/develop/README.md), [install options](https://gitlab.sintef.no/sct/sd/sindit/sindit/-/blob/develop/docs/install.md), [configuration](https://gitlab.sintef.no/sct/sd/sindit/sindit/-/blob/develop/docs/configuration.md), [API](https://gitlab.sintef.no/sct/sd/sindit/sindit/-/blob/develop/docs/api.md), [operations](https://gitlab.sintef.no/sct/sd/sindit/sindit/-/blob/develop/docs/operations.md).
- The SINDIT 2.0 documentation on GitLab Pages: [sct.pages.sintef.no/sd/monorepo/sindit](https://sct.pages.sintef.no/sd/monorepo/sindit/overview/), with the backend at [sct.pages.sintef.no/sd/monorepo/sindit/sindit-backend](https://sct.pages.sintef.no/sd/monorepo/sindit/sindit-backend/).
