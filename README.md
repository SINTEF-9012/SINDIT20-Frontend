![Static Badge](https://img.shields.io/badge/4.1-blue?style=flat&logo=svelte&label=svelte)
![Static Badge](https://img.shields.io/badge/2.10-blue?style=flat&label=skeletonlabs)
![Static Badge](https://img.shields.io/badge/5.4-blue?style=flat&logo=vite&label=vite)
![Static Badge](https://img.shields.io/badge/5.5-blue?style=flat&logo=typescript&label=typescript)
![Static Badge](https://img.shields.io/badge/0.5-blue?style=flat&logo=tailwindcss&label=tailwind)

# SINDIT Frontend

This is the frontend of SINDIT (Work in progress!)

## Documentation

The SINDIT 2.0 documentation is hosted on GitLab Pages: [sct.pages.sintef.no/sd/monorepo/sindit](https://sct.pages.sintef.no/sd/monorepo/sindit/overview/)

## Environment

There are environment variables you need for the frontend to run -- the URL to the backend API and the base URI of the backend. The simplest way is to create a `.env` file in the present directory.

```sh
$ cat .env
PUBLIC_SINDIT_BACKEND_API=http://192.168.1.222:9017
PUBLIC_SINDIT_BACKEND_API_BASE_URI=http://
```

Where `192.168.1.222` is the IP address of the machine running the backend. If the backend runs on the same machine as the frontend, that's fine. If the backend runs in a Docker container, you must specificy the IP address of the host. **You cannot use `0.0.0.0` or `127.0.0.1`!** When people or an EDC connector reach the backend at another URL, set it as `PUBLIC_SINDIT_BACKEND_PUBLIC_URL` (see `.env.example` and [Run frontend in docker](#run-frontend-in-docker)).

### Prototype pages

`/dashboards` and `/3d` are unfinished prototypes. They are off by default: the routes answer `404`. Set `PUBLIC_ENABLE_PROTOTYPES=true` to serve them (see `.env.example`); they are reached by URL only, the navigation doesn't link them.

### Contact form

The contact form on the About page (`POST /api/contact`) sends mail through Gmail SMTP. It needs three server-side variables (see `.env.example`):

- `GMAIL_USER` and `GMAIL_APP_PASSWORD`: the sending account.
- `CONTACT_RECIPIENTS`: comma-separated addresses that receive the messages. There is no built-in recipient: while this or the account is not set, the endpoint answers `503` and sends nothing.

Limits (constants in `src/lib/contact-form.ts` and `src/lib/server/contact.ts`): name 100, email 254 and message 5000 characters (`400` above that), request body 64 KiB (`413`), and 5 messages per client address per 10 minutes (`429` with `Retry-After`). The rate limit is kept in memory: each server process counts on its own and a restart resets it. The client address is what SvelteKit's `getClientAddress()` reports. Behind a reverse proxy, set adapter-node's `ADDRESS_HEADER` (for example `X-Forwarded-For`, with `XFF_DEPTH` equal to the number of trusted proxies in front of the frontend), or every client shares the proxy's address and one limit. Only do so when the frontend is reachable through those proxies alone and the outermost one sets or cleans the forwarded-address header; otherwise a caller can choose the address it is counted under.

## Sign-in

Signed out, the header shows a **Sign in** button at the top right; it opens the sign-in dialog. Signed in, the avatar there opens the account dialog with **Log Out**.

The frontend's proxy (`/api/proxy`) sends the password to the backend's `/token` once, at sign-in, and keeps only the access token and the refresh token, in `httpOnly`, `secure`, `sameSite=strict` cookies of that sign-in (`api_token_<id>`, `refresh_token_<id>`, with `session_id` holding the sign-in's random id). The cookies last as long as the refresh token (`refresh_expires_in`; `expires_in` for a sign-in without one), so the proxy can tell whose requests they are when the access token has expired. When the backend refuses the access token, the proxy gets a new pair from `/token/refresh` and sends the request once more; a refused refresh token signs the user out, while a sign-in service that is down, slow or failing answers 503, 502 or 504 and keeps the sign-in. Sign-out ends the sign-in at the backend (`/token/logout`) and removes the token cookies, also when that call fails. Tokens go in JSON bodies and cookies only, never in URLs or logs. Design and details: [docs/auth-refresh-tokens.md](docs/auth-refresh-tokens.md).

- **Backend:** needs a backend with `/token/refresh` and `/token/logout` (sindit `develop` from 6ece5f2); deploy the backend first. A backend that answers `/token` without a refresh token still works, but its users are signed out when their access token expires.
- **Other tabs:** when another tab of the browser signs in (also as another user) or signs out, a tab left open loads the page again for the browser's current sign-in, starting at the account's default workspace, or (signed out) loads the start page `/`, as it does when the backend refuses its workspace after such a change; answers to its earlier requests still on their way (a 401 too) sign nobody out. It watches the stored profile (`sindit_auth_user`, written once per successful sign-in together with the proxy's sign-in id and the sign-in marker, removed on sign-out; a profile stored without them counts as none, see _Upgrading_) through the browser's `storage` event, which other tabs' writes raise; a tab that loads and rewrites the same sign-in's profile changes nothing. A sign-in that fails or is overtaken changes only the sign-in marker (see [Data kept in the browser](#data-kept-in-the-browser)) and reloads no tab. A tab's own sign-in or sign-out reloads nothing, and a tab whose own sign-in is on its way checks once it has ended. Code: `watchOtherTabs` in `src/lib/components/states/auth.svelte.ts`.
- **A session no tab shows** (owner decision D1, 2026-12-14): when a sign-in overtaken by another tab's still sets the browser's cookies last (its profile lookup answers with its own id), or a tab restored on page load finds that the session (the proxy names it in the `ws/get` answer, `x-sindit-sign-in`) is another sign-in than its stored profile's, the browser is signed out: that sign-in ends (the logout names it, and the proxy ends only that one, never a newer sign-in that holds the session by then: `{ ended: false }`), the profile and pins are removed unless another tab has stored a profile or started a sign-in while the logout was on its way, and every tab, the one that found it too, loads the start page; the user signs in again. The restored tab checks only while the sign-in marker is the one stored with the profile (`marker` in `sindit_auth_user`), so a sign-in that another tab has started since, maybe still on its way, is left to finish (the tab shows no sign-in until that one stores its profile: a profile the proxy contradicts is never taken as signed in). A profile stored without `marker` or the sign-in id counts as signed out (see _Upgrading_), so every restored tab is checked.
- **Requests bound to the tab's sign-in** (F11.1): every request a page sends through the proxy names the proxy's id of the tab's sign-in (`x-sindit-sign-in`, kept with the profile, see _Vault_). The proxy forwards every write (any method but GET: `kg`, `dataspace`, `connection`, `connections`, `ws`, `vault`) and every vault read (`vault/…`, the list of paths and a save's lookup) only when that id is the browser's session (`session_id`); a missing or different one (another tab signed in or out since) gets 409 with `x-sindit-sign-in-changed` before any token is used or renewed, and nothing reaches the backend. Which answer comes when (F11.8): the browser's sign-in is live (its token cookies are there): its own id is forwarded, none or another gets 409; the browser is signed out (no `session_id`, or a `session_id` without token cookies of its own, as a sign-out leaves it): a tab that names none (a signed-out tab) gets 401 and is asked to sign in, as before F11.1 (the tab only goes to the start page: it removes no stored profile or pins and sends no logout, as the browser may hold another tab's new sign-in by then), a tab that names the ended sign-in itself also gets 401, and one that names another sign-in gets 409 (its sign-in was replaced before; a 401 would make it remove the browser's profile and send a logout, which could end a sign-in another tab has just made). Vault reads are answered with `Cache-Control: no-store`, so no cache gives them to another sign-in. The page shows "This tab's sign-in could not be confirmed (another tab may have signed in). Reload the page and try again." and doesn't send the request again; the tab reloads by itself for the other tab's sign-in (_Other tabs_). Not bound: other reads (until the tab has reloaded, they read the browser's current account, as before), sign-in, sign-out and token renewal (the proxy's own), the public `health/live`, `health/ready` and `openapi.json`, and the session's own checks (`users/me` during sign-in, `ws/get` on restore). Code: `isBoundRequest` in `src/routes/api/proxy/+server.ts`, `src/lib/tab-sign-in.ts`, `authenticatedFetch` in `src/lib/api-client.ts`.
- **Upgrading:** sessions from before (the password cookie) are signed out once, and their old cookies removed. A profile stored by a version before the sign-in ids and markers (`sindit_auth_user` without `signIn` or `marker`) counts as signed out (F11.5, owner decision 2026-12-14): a tab that loads it removes it, ends its proxy session (owner decision 2026-12-14: a logout that names the profile's `signIn` if it has one, so the proxy ends only that sign-in; otherwise one by the cookies alone, not sent once another tab has stored a current profile), goes to the start page (the page it was loaded at doesn't open on the way) and opens the sign-in dialog, which says that the browser needs a new sign-in after the update. The logout is sent once, when the profile is removed; if it fails, the dialog opens anyway and the session ends at its expiry or the next sign-in. Accepted cost: a logout by the cookies can end a sign-in another tab makes at that very moment; the user signs in again. Every user signs in once after the deploy; the stored pins stay. A sign-in that can't store its marker fails (a profile without one would not restore): no login is sent when the first marker can't be written, and the new sign-in is ended by a logout naming it when the one written after the login can't (best effort: if that request doesn't reach the proxy, the session lasts until its expiry or the next sign-in). If the navigation to the start page fails, the start page is loaded instead (without the notice). Other tabs take the removal for no change (they show no sign-in either), and a signed-in tab that sees such a profile written by a tab of the earlier version loads the start page.
- **One refresh at a time:** the backend ends the whole sign-in when a spent refresh token is sent again, so the proxy sends one refresh at a time per sign-in, and requests that still carry the token it has just spent get the new pair instead. It keeps this in its own process (for each sign-in: its user, the newest pair until its refresh token expires, and a hash of each token it spent), so run one frontend container per backend (see [Run frontend in docker](#run-frontend-in-docker)); with several, a sign-in whose requests reach two of them can be ended by the backend.

## Workspace of a tab

Each browser tab works in its own workspace (decision 12 as changed 2026-12-08; backend B5.5): the page holds the workspace's URI and sends it with every backend request as the `X-Workspace` header, percent-encoded (`encodeURIComponent`) if it is not printable ASCII. To survive a reload, the URI is put in the tab's `sessionStorage` (`sindit_tab_workspace`) when the page is left and taken out when it loads, so a tab copied from an open one (duplicated, or opened by a script) starts at the default. A new tab starts at the account's default workspace (`GET /ws/get` without the header), which becomes the tab's; answers to requests it sent before that are dropped. Switching on the Workspaces page changes the tab's workspace and sets the default for new tabs (`POST /ws/switch`, sent without the header); other open tabs keep reading and writing their own. Create Workspace checks the name against a fresh `GET /ws/list` and then sends the switch with `create_only=true` (backend B8.2): a name the account already uses answers 409, which the page shows as "A workspace named … already exists" while the tab keeps its workspace; a backend before B8.2 ignores the option, so the list check is all there is. A 403 to `/ws/switch` (the account refused, e.g. a username collision) shows the backend's reason and changes nothing; it carries no `x-sindit-workspace-refused` marker, as the switch names no workspace in its header. When the backend refuses the tab's workspace (403 with its _unknown workspace_ text: deleted, or another account signed in), the tab says so, clears what it showed and falls back to the default; if the browser's sign-in changed meanwhile (another tab signed in or out), the page is loaded again instead. Signing in or out forgets the tab's workspace. The proxy forwards `X-Workspace` (printable ASCII, at most 2048 characters, else 400) and no other header of the page, and marks the backend's refusal with `x-sindit-workspace-refused`; other 403s pass unmarked. Code: `src/lib/tab-workspace.ts`.

## Live values on the canvas

While the canvas is open and the browser tab visible, it reads the streaming properties' values again every 5 s (decision 25): one request through the proxy with the tab's workspace (`GET /kg/nodes_by_type` for `StreamingProperty`, depth 0, 1000 per page; a further page only while a property on the canvas is still missing and the last page was not empty). The values go into the canvas's tooltip, the open node panel (a value field the user has edited keeps the edit) and the Data Inspector in place; nothing is reloaded and no node moves. Reading stops when the canvas closes or the tab is hidden (and reads at once when it is visible again); answers of an earlier workspace, load or sign-in (also one replaced in another tab) are dropped. A failed read shows a quiet notice with the reason (that the service is unavailable, the backend's reason, or the status) and is tried again; a 401 signs out as any request's does. Code: `src/lib/utils/live-values.ts`.

## Vault

The Vault page lists the secret paths of the signed-in user's own vault (never the values), stores a secret (`POST /vault/secret`, asking before it replaces a stored path) and deletes one (`DELETE /vault/secret`, backend B6.13). Both send the path in the JSON body, never in the URL; the proxy allows DELETE for exactly `vault/secret` and logs only the path. A delete asks first, naming the path: the backend deletes a secret even while connections, AI deployments or dataspaces use it, and those stop working on their next restart (shown as not connected) until a secret is stored at the path again. One save or delete runs at a time, and neither is sent once the browser's sign-in is no longer the tab's (another tab signed in or out; a save checks it before it looks the path up, before it saves or asks to replace, and when a replace is confirmed; a delete when it is confirmed): the page says so and asks to reload. A tab that signs in writes a new sign-in id before it sends the login request, so the session cookie never changes before the id does, and another one when the sign-in has succeeded and its profile is stored, so a tab loaded meanwhile (with the earlier profile) doesn't hold the new session's id. The proxy checks each save and delete as well: the login answer names the proxy's id of the new sign-in, the tab stores it with the profile (so a tab restored later takes the profile and the id of one sign-in), and every vault write sends it in the `x-sindit-sign-in` header; the proxy forwards the write only when it is the id of the request's own session cookie, otherwise it answers 409 (`x-sindit-sign-in-changed`) without calling the backend and the page shows the same message. The same holds for the vault's reads (the list, and a save's lookup, which then neither asks nor saves) and for every other write (see [Sign-in](#sign-in), _Requests bound to the tab's sign-in_). A sign-in overtaken by another tab (its profile lookup answers for another sign-in, or another tab has started a sign-in or signed out since this one wrote its marker) fails with "Another sign-in in this browser replaced this one" and stores nothing, so the newer sign-in keeps its marker and profile; a login answer without a valid id fails too; a tab without a sign-in id (a profile stored before sign-in ids no longer restores, see [Sign-in](#sign-in), _Upgrading_) sends no vault write and asks to sign out and in again. Which check covers what: the proxy's id check is what keeps a write from reaching another account's vault, also while another tab's sign-in is still on its way; the sign-in marker (`sindit_canvas_pins_signin`) stops the page before a lookup or a dialog, and also guards the stored pins. Saving (F13.1): the page reads the list of paths again; a path it shows as stored, or a save whose list can't be read, asks "Replace secret?" first and is sent as a replace. A path the list shows as free is sent create-only (`"create_only": true` in the body, backend B8.1): if a secret was stored there since (another tab or client), the backend keeps it and answers 409, and the page asks "Replace secret?" naming the path; only an accepted replace is sent, without the option, and a declined one sends nothing. The proxy's own 409s (a workspace switch in progress, the sign-in checks) are not taken for a stored secret. A backend before B8.1 (2.2.0) ignores the option and replaces, so the list check stays the guard there. Code: `storeSecret` in `src/apis/sindit-backend/vault.ts`, `SecretExistsError` in `src/apis/sindit-backend/create-only.ts`. A secret path is one or more segments separated by `/` (for example `mqtt/broker`), as the backend's `check_secret_path` requires: the page sends no save (and no lookup) for a path with an empty segment (a leading, trailing or double slash), a `.` or `..` segment or a backslash, says why, and leaves the path as typed (paths are matched exactly, for example a connection's password path); the backend checks the rest. After a delete, also when no secret was stored there (404), the list is read again; any other failure shows the backend's reason (for example a path it refuses, 400, or the vault being unreachable, 503). When the dialogs for connections and dataspaces cannot list the vault's paths, their path fields say so quietly, with the reason, and take a typed path; so do the canvas panel's data type and unit fields when the data types, the units or a unit search cannot be read. A connection refresh or test whose status cannot be read says why in its "status unknown" message.

## Dataspaces

Publish, unpublish and Push (the backend's `sync`) report each node they did not do with the backend's reason (its `failed`, a fixed text per node). Known reasons are explained: `agreements kept` (a consumer has an agreement on the asset: the offer is withdrawn, the asset and the agreement stay), `not published` (the connector held no offer of it), `dataspace not running` (an unpublished node's offer is withdrawn at the dataspace's next sync; a publish offered nothing), `owned by another dataspace or workspace` (the asset on the connector is another's and is left as it is), `old offer not withdrawn` (Push: the node's offer under its old asset id is still there) and, on a Push, `not publishable` (only assets and properties are offered: a node of another class listed before stays on the published list until it is unpublished). Other reasons (`not found`, `invalid URI`, `not publishable` on a publish, `EDC publish failed`, `EDC unpublish failed`) are shown as they are, and a node without one as "no reason given". An unpublish whose nodes are all `agreements kept` or `not published` is reported as information; otherwise it warns that partners may still see the others, which stay in the list until it is loaded again. A Push with reasons is incomplete. A backend without `failed` (2.2.0) is reported as before: an unpublish not confirmed names the nodes without a reason, a failed one (502) shows the error.

## Data kept in the browser

Canvas pins (a node fixed by Shift-drag or double-click) are kept in the browser's `localStorage`, so they survive a reload; nothing is sent to the backend. One entry per user and workspace (node ids repeat across workspaces):

- key: `sindit_canvas_pins:<username>:<workspace>` (the name of the tab's workspace), both parts URI-encoded;
- value: `{"version":1,"pins":{"<node id>":{"fx":<number>,"fy":<number>}}}`, the canvas coordinates of each pinned node.

The entry is rewritten when the user pins, unpins or moves a pinned node, and when the workspace's graph loads (pins of nodes that no longer exist are dropped, once the graph loaded in full); a workspace without pins has no entry. A fixed layout (tree, grid, ...) applied again after a load or a change leaves pinned nodes where they were pinned; choosing a layout places every node. Signing out (also a forced sign-out, or a session found expired when the page loads, but not a profile from before an update that counts as signed out, see [Sign-in](#sign-in), _Upgrading_) removes every user's entries; `sindit_canvas_pins_signin` holds a random id for the browser's current sign-in. Each sign-in sets a new one before its login request is sent and again when it has succeeded (the first also when the sign-in then fails: other tabs still signed in then store no pins and send no vault writes until they are reloaded; they reload by themselves only for a sign-in that succeeds or a sign-out, see [Sign-in](#sign-in)), and a sign-out removes it with the pins. A tab stores pins only while the id is the one its session started with, so a tab left open across a sign-out and a new sign-in in another tab (even as the same user) stores nothing more. A session check that ends in a 401 after another tab has signed in again leaves that sign-in's profile and pins alone. Storage that is disabled, full or holds another shape counts as no stored pins. Code: `src/lib/utils/canvas-pins.ts`.

The canvas's help (lower right, behind the "?" button) opens by itself only on the browser's first canvas visit, and closes after about 10 s or at the first drag, zoom or click in the graph. `sindit_canvas_help_seen` (one entry for the browser, not per user) records that it has been shown; storage that can't be used counts as seen, so the help starts closed. Code: `src/routes/canvas/CanvasHelp.svelte`.

## Developing

Use Node.js 22, as the Docker image and CI do (22.13 or newer; 20.19 or newer and 24 or newer also work, 23 does not): `.npmrc` sets `engine-strict`, so `npm install` stops on an older version.

Install dependencies with `npm install`, and start a development server:

```bash
npm install
npm run dev
```

Run tests:

```bash
npm run test
```

The tests need no `.env`: `vitest-setup.js` sets the two backend variables to fixed test values (a local `.env` or shell variables don't change them).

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
                "PUBLIC_SINDIT_BACKEND_API": "http://0.0.0.0:9017",
                "PUBLIC_SINDIT_BACKEND_API_BASE_URI": "http://"
            }
        }
    ]
```

In development mode, the frontend is available at http://localhost:5173.

## Run frontend in docker

All of SINDIT (GraphDB, Keycloak, backend and this frontend) runs with one command from the [backend repository](https://gitlab.sintef.no/sct/sd/sindit/sindit), which builds the frontend from this checkout. To run the frontend on its own, against a backend that runs elsewhere:

1. `cp .env.example .env` and set at least `PUBLIC_SINDIT_BACKEND_API` (every variable is explained there). In the container `localhost` is the container itself: for a backend on this machine use `http://host.docker.internal:9017`, and let the backend listen on an address the container reaches (not only `127.0.0.1`). If people or an EDC connector reach the backend at another URL than the frontend's server does, set that URL as `PUBLIC_SINDIT_BACKEND_PUBLIC_URL` (About page link, dataspace form default; unset, the About page shows `PUBLIC_SINDIT_BACKEND_API` as text, not as a link).
2. `docker compose up -d --build`
3. Open http://localhost:5173 (`SINDIT_FRONTEND_PORT`; `SINDIT_FRONTEND_BIND` is `127.0.0.1` by default). The sign-in cookies are `Secure`: browsers accept them over plain HTTP only on `localhost`, so serve any other address through HTTPS.

Without Compose: `docker build -t sindit-frontend .`, then `docker run --env-file .env --add-host=host.docker.internal:host-gateway -d -p 127.0.0.1:5173:3000 --name sindit-frontend sindit-frontend`.

The image reads its settings when the container starts (`.dockerignore` keeps `.env` out of the build), so one image serves any backend. It runs as the unprivileged `node` user and listens on port 3000. Its health check requests `/` inside the container (no backend call), so it reports unhealthy when pages don't render. `ORIGIN` need not be set: the frontend sends JSON only, and SvelteKit checks the origin only for form submissions.

Run one frontend container per backend (also for token refreshes, see [Sign-in](#sign-in)): for requests without `X-Workspace` (see [Workspace of a tab](#workspace-of-a-tab); requests that name their workspace are not affected by a switch), the frontend's proxy (`/api/proxy`) holds a user's workspace switch until that user's writes it is still handling have finished; while the switch runs, that user's reads wait for it and new writes are refused (409). This covers only requests that overlap the switch in the proxy: a tab that still shows the previous workspace after the switch has finished is not protected by it (the page in which the switch ran clears its data, and a page loaded afterwards looks up the active workspace before it writes). It keeps track of this in its own process, so the guarantee does not hold across several frontend replicas serving the same user.

## Run docker image from Container registry

1. Create a [Private Access Token](https://docs.gitlab.com/ee/user/profile/personal_access_tokens.html) with `read_registry` scope.
   - Docker login username: your gitlab username (email address) `$DOCKER_USERNAME`
   - Docker login password: your Personal Access Token `$CONTAINER_REGITRY_READ`
2. Login to gitlab container registry `docker login gitlab.sintef.no:5050 -u $DOCKER_USERNAME -p $CONTAINER_REGISTRY_READ`

```BASH
docker run -p 5173:3000 --name sindit-frontend gitlab.sintef.no:5050/sct/sd/sindit/sindit-frontend:latest
```

## Run the backend

Details about how to run the SINDIT backend is found in the [sindit backend repository](https://gitlab.sintef.no/sct/sd/sindit/sindit/-/blob/main/README.md).

Or in the documentation: [sct.pages.sintef.no/sd/monorepo/sindit/sindit-backend](https://sct.pages.sintef.no/sd/monorepo/sindit/sindit-backend/)

The URL and the URI-prefix of the backend are defined as environment variables (`PUBLIC_SINDIT_BACKEND_API` and `PUBLIC_SINDIT_BACKEND_API_BASE_URI`), see also the subsection _Environment_ above.
