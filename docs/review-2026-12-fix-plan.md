# Fix plan: 2026-12 code review, frontend (`sindit-frontend`)

Written 2026-12-04 against `main` at `09136d7`. Source: a two-model review (Claude and GPT, each verifying the other's findings against the code) of both SINDIT repositories. Issue ids (BE-nn backend, FE-nn frontend, X-nn both) are shared between the two repositories' plans. Execution lists for `/run-plan` are kept locally in `.claude/plans/` and refer to the steps here.

This document describes weaknesses that are not fixed yet. `main` is mirrored publicly: see decision 18 before merging it into `main`.

## Principles

- Security first, then workspace isolation, then broken features, then hygiene.
- Workspace isolation (BE-01) is the foundation: BE-12, BE-14, BE-21, BE-24, BE-57 and X-06 build on it.
- Every step leaves the system working; interface changes (endpoints and models, stored formats, graph and EDC ids, environment variables) are decisions for a maintainer.
- Every fix comes with a regression test that reproduces the failure described for its issue.

## Decisions

| #   | Topic                                                                                                                                                                                                                                                                                    | Options                                                                                                                                                                                                           | Recommendation                                                                   | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Workspace isolation design (BE-01)                                                                                                                                                                                                                                                       | (a) workspace graph passed explicitly per request and per background worker; (b) one KG connector instance per workspace; (c) keep the global and lock it (serialises everything; background threads still wrong) | (a)                                                                              | decided (owner, 2026-12-04): (a) workspace passed explicitly per request and per background worker                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 2   | Metamodel endpoints require login (X-07)                                                                                                                                                                                                                                                 | require auth; stay public but escaped                                                                                                                                                                             | require auth, after the frontend routes them through its proxy                   | decided (owner, 2026-12-04): require login on /metamodel (after frontend F1.3)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 3   | Create semantics (X-01)                                                                                                                                                                                                                                                                  | create endpoints reject an existing URI with 409; frontend checks first; both                                                                                                                                     | backend 409 plus a frontend message                                              | decided (owner, 2026-12-04): backend 409 on an existing URI plus a frontend message                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 4   | EDC asset/contract id scheme (BE-15)                                                                                                                                                                                                                                                     | ids include the dataspace, with a one-off migration of existing offers; keep ids and add a lookup table                                                                                                           | ids include the dataspace; migrate                                               | decided (owner, 2026-12-04): ids include the dataspace, with a one-off migration                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 5   | Username to workspace graph naming (BE-13)                                                                                                                                                                                                                                               | collision-free encoding plus migration of existing graphs; reject colliding usernames at provisioning                                                                                                             | reject collisions now                                                            | decided (owner, 2026-12-04): reject colliding usernames (no migration)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 6   | Credentials in git history (BE-08, BE-09, BE-80)                                                                                                                                                                                                                                         | rotate and remove going forward; additionally rewrite history (irreversible; the public mirror already has them)                                                                                                  | rotate and remove going forward                                                  | decided (owner, 2026-12-04): rotate and remove going forward, no history rewrite                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 7   | Outbound request policy (BE-69)                                                                                                                                                                                                                                                          | allowlist; block private/link-local/metadata ranges; admin-only destinations                                                                                                                                      | block private, link-local and metadata ranges by default, configurable allowlist | open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 8   | CORS and trusted proxy headers (BE-70)                                                                                                                                                                                                                                                   | configure origins and trusted proxies via environment; keep as is                                                                                                                                                 | environment-configured, safe defaults                                            | open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 9   | Deprecated vault query-parameter endpoint (BE-71)                                                                                                                                                                                                                                        | remove; keep with a deprecation date                                                                                                                                                                              | remove                                                                           | open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 10  | Property ownership on asset/collection delete (BE-72)                                                                                                                                                                                                                                    | cascade unshared properties; leave and show orphans; block the delete                                                                                                                                             | cascade unshared properties                                                      | open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 11  | Agreement deletion on unpublish (BE-73)                                                                                                                                                                                                                                                  | confirm against the deployed MVD build first                                                                                                                                                                      | -                                                                                | open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 12  | Active workspace per session or per user (X-06)                                                                                                                                                                                                                                          | per session/tab; per user (today)                                                                                                                                                                                 | per session, after BE-01                                                         | changed (owner, 2026-12-08, in the backend run: backend decision 12, B5.5): per session/tab, sent with each request; each tab keeps its workspace and sends it as `X-Workspace`, a switch sets the default for new tabs, a refused workspace falls back to the default; built in F7.2 (not chosen: per user, as today, the owner's answer of 2026-12-07, which this replaces)                                                                                                                                                                                                    |
| 13  | Password cookie replacement (X-03)                                                                                                                                                                                                                                                       | refresh tokens as in sindit-frontend docs/auth-refresh-tokens.md; keep for now                                                                                                                                    | refresh tokens                                                                   | changed (owner, 2026-12-08, in the backend run: backend decision 13, B5.6): refresh tokens as docs/auth-refresh-tokens.md; the proxy keeps only the tokens, one refresh at a time per sign-in, and sessions with the password cookie sign in once again; built in F7.1 (not chosen: keep the password cookie, the owner's answer of 2026-12-07, which this replaces)                                                                                                                                                                                                             |
| 14  | Legacy components and /dashboards, /3d prototypes (FE-44)                                                                                                                                                                                                                                | delete; finish; hide behind a flag                                                                                                                                                                                | delete what is unreachable; decide on the prototypes                             | decided (owner, 2026-12-07): delete what is unreachable, hide /dashboards and /3d behind `PUBLIC_ENABLE_PROTOTYPES`, off by default (F5.5) (not chosen: finish the prototypes; delete them)                                                                                                                                                                                                                                                                                                                                                                                      |
| 15  | Dependency upgrades (BE-67, npm audit)                                                                                                                                                                                                                                                   | one upgrade item per repository; per package                                                                                                                                                                      | one item per repository                                                          | decided (owner, 2026-12-04): one upgrade item per repository                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 16  | Integration branch                                                                                                                                                                                                                                                                       | develop created from main for this plan                                                                                                                                                                           | done (this plan is on develop)                                                   | decided                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 17  | Where the plan lives                                                                                                                                                                                                                                                                     | committed on develop in docs/; local only                                                                                                                                                                         | committed on develop (this file)                                                 | decided                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 18  | This plan on main (public mirror)                                                                                                                                                                                                                                                        | merge docs/ into main as is; remove or shorten the plan before the first develop-to-main merge; merge only after all must-fix items are deployed                                                                  | merge only after the must-fix steps are deployed                                 | open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 19  | F3.1 (!17): Must fixes 2 and 24 still open after review round 6                                                                                                                                                                                                                          | allow verify rounds 7 and 8 to fix 2, 24 and Should fixes 26, 27; merge as is and move them into a follow-up item after F3.1b; split the switch/write coordination of rounds 2–5 into a new item                  | -                                                                                | decided (owner, 2026-12-07): allow rounds 7 and 8, round 8 the last (not chosen: merge as is with a follow-up item; split)                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 20  | F4.5 (!24): the vault overwrite check (FE-33) spans two requests, so two tabs can both see a path as free (review finding 5)                                                                                                                                                             | best-effort page check only; merge as built and add a backend create-only option (409) with a frontend follow-up; as the second but hold !24 until the backend has it                                             | -                                                                                | decided (owner, 2026-12-07): merge !24 as built, backend create-only follow-up, frontend asks on 409 afterwards (not chosen: page check only; hold !24)                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 21  | F5.1 (!27): review round 1 found already-present bugs behind the type fixes (node drawer throws without `assetProperties`; connection fields from the backend unchecked; S3 Upload enabled without a file; canvas `wasRunning` precedence)                                               | keep F5.1 types-only, the bugs as follow-ups; fix them all in !27; fix only where a cast hid them                                                                                                                 | -                                                                                | decided (owner, 2026-12-07): fix all four in !27, an unknown connection type keeps the node (not chosen: types-only with follow-ups; fix only the hidden ones)                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 22  | F5.4 (!30): the unused direct `npm` dependency bundles `tar` with high advisories no npm release fixes; `list`, `resend`, `dotenv` and `@types/nodemailer` are unused too                                                                                                                | accept the two high findings, removal as a follow-up; remove `npm` in !30; remove all five unused packages in !30                                                                                                 | -                                                                                | decided (owner, 2026-12-07): remove all five in !30 (not chosen: accept the high findings with a follow-up; remove only `npm`)                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 23  | F7.1 (!38): round-4 Must fixes 2, 12, 13 (refresh-then-write when the proxy cannot tell a request's user, e.g. after a restart with the access cookie gone) and 5 (two-minute grace for a token whose expiry the proxy never saw)                                                        | simplify, then verify round 5; keep the refresh-then-write path and fix 2, 5, 12, 13 as the reviewer asks; owner reviews !38; park F7.1 and do F7.2 first                                                         | -                                                                                | decided (owner, 2026-12-09): simplify, then round 5 (the last): such a request is not sent, the proxy only refreshes, sets the new cookies once the refresh has answered and while the sign-in is active, and answers 503 with `x-sindit-tokens-renewed`; the page sends it once more. No grace: a spent token without a known expiry keeps only its digest (no replay) and gets no newer pair (not chosen: keep the refresh-then-write path and fix 2, 5, 12, 13 as the reviewer asks; owner reviews !38; park F7.1 and do F7.2 first)                                          |
| 24  | F7.1 (!38): round-5 Must fixes 2 and 14 (the page's automatic resend after the proxy's token renewal can reach another workspace or account), 13 (a 401 to a token the proxy has just issued rotates again) and 15 (sign-out after a lost renewal answer presents the spent predecessor) | no automatic resend, fix 13 and 15, verify round 6; owner reviews !38 themselves; park F7.1 and do F7.2 first                                                                                                     | -                                                                                | decided (owner, 2026-12-09): no auto-resend, fix 13 and 15, round 6. The renewal's 503 (`x-sindit-tokens-renewed`) is a plain failure of that request, shown as "Session renewed, please try again"; nothing is resent. The first answer to a pair the proxy has just issued without sending the request: a 401 is an upstream failure (502, the pair is kept), not a second rotation. Sign-out with a spent predecessor revokes the recorded successor at the backend, without giving it to the browser (not chosen: owner reviews !38 themselves; park F7.1 and do F7.2 first) |
| 25  | F8.2: live property values on the canvas (local test 2026-12-10: values change only on Refresh)                                                                                                                                                                                          | poll: while the canvas is open and the tab visible, re-read the streaming properties’ values every 5 s through the proxy (per-tab workspace); the `/kg/stream` stream through the proxy; Refresh button only      | -                                                                                | decided (owner, 2026-12-10): poll every 5 s while the canvas is open and the tab visible, through the proxy with the tab’s workspace (not chosen: the `/kg/stream` stream through the proxy; Refresh button only)                                                                                                                                                                                                                                                                                                                                                                |

Checkpoints that only concern deployed systems (credential rotation, deploy order) are done by the owner before deploying main; the run does not wait for them (owner, 2026-12-04).

Answers given during a run are added here as the next numbers, with the options not chosen.

## Steps

### Phase F1 – Security

#### F1.1 – Escape canvas tooltip content

**Do:** In `routes/canvas/+page.svelte` build tooltips with `.text()`/DOM nodes instead of `.html()` for every field that comes from the graph or a data source.

**Tests:** a node label or property value with HTML renders as text (component test).

- **FE-01 – Stored XSS: canvas tooltips render node and relationship fields with d3 .html()** (must-fix, confirmed)
  - Problem: Link and node tooltips build HTML template strings from d.name, label, relationship description/value/unit/semantic id and pass them to d3 .html() without escaping; the backend stores these as plain strings.
  - Fails when: A node description containing markup is saved via the API; any user hovering the node in the canvas runs the injected script.
  - Where: `src/routes/canvas/+page.svelte:1215`; `src/routes/canvas/+page.svelte:1218`
  - Fix direction: Build tooltips with .text()/DOM nodes or escape every interpolated value with one helper; add a lint rule against .html() with dynamic input.

#### F1.2 – Access token not readable by page scripts

**Do:** Stop returning the access token from the proxy login to the page and stop storing it in localStorage (`states/auth.svelte.ts`); the HTTP-only cookie is the only copy.

**Tests:** login response has no token field; nothing is written to localStorage on login.

- **FE-07 – Access token is returned to page scripts and stored in localStorage** (should-fix, confirmed)
  - Problem: The login handler returns access_token in JSON and auth.svelte.ts stores {username, token} in localStorage, although nothing in the browser uses the token.
  - Fails when: An XSS reads sindit_auth_user from localStorage and uses the token from elsewhere.
  - Where: `src/routes/api/proxy/+server.ts:148`; `src/lib/components/states/auth.svelte.ts:51`
  - Fix direction: Stop returning the token to the browser and store only non-secret profile data client-side.

#### F1.3 – Metamodel calls through the proxy

**Do:** `apis/sindit-backend/metamodel.ts` calls `/api/proxy?endpoint=metamodel/...` with encoded parameters, like the other clients.

**Not in this step:** Backend auth on /metamodel (backend B1.3, which waits for this step to be deployed).

**Tests:** search term with spaces and `&` reaches the proxy encoded; no direct backend URL is used.

- **FE-13 – Metamodel client bypasses the proxy and calls the backend URL from the browser, without encoding the search term** (should-fix, confirmed)
  - Problem: metamodel.ts fetches PUBLIC_SINDIT_BACKEND_API/metamodel directly (the proxy's server-side upstream) and interpolates search_term into the URL unencoded.
  - Fails when: In a deployment with the backend on an internal host, unit search in the canvas is empty.
  - Where: `src/apis/sindit-backend/metamodel.ts:9`; `src/apis/sindit-backend/metamodel.ts:36`
  - Fix direction: Route metamodel calls through /api/proxy like all other clients and build query strings with URLSearchParams.

#### F1.4a – Proxy forwards only known paths; no re-splitting

**Do:** In `routes/api/proxy/+server.ts` normalise the endpoint path and allow only known backend prefixes and methods; the public health exception covers `health/live` and `health/ready` only; pass the endpoint query through without decoding and re-splitting it.

**Tests:** `health/../kg/nodes` and unknown prefixes are rejected; a node URI containing `?` and `&` reaches the backend unchanged.

- **FE-08 – Proxy health exception and endpoint handling let callers reach other backend paths** (should-fix, partly)
  - Problem: The proxy checks endpoint.startsWith("health/") before fetch normalises the path and forwards the request; any other endpoint path is forwarded for GET/POST/PUT/DELETE.
  - Fails when: An anonymous caller uses the health exception to reach the unauthenticated unit lookup through the frontend even when the backend is not exposed.
  - Where: `src/routes/api/proxy/+server.ts:83`; `src/routes/api/proxy/+server.ts:82`
  - Fix direction: Normalise and allowlist endpoint paths (exact match for health) before forwarding; reject ".." and absolute URLs.
- **FE-12 – Proxy re-splits the decoded endpoint on "?" and "&", corrupting URIs that contain them** (should-fix, confirmed)
  - Problem: Clients embed the first query argument in the endpoint value; the proxy decodes it and splits on "?" (keeping two parts) and "&".
  - Fails when: A node imported with a URI containing "&" cannot be opened or deleted from the UI.
  - Where: `src/routes/api/proxy/+server.ts:27`; `src/routes/api/proxy/+server.ts:26`
  - Fix direction: Pass backend query parameters as separate proxy parameters (or pass the endpoint path and query separately encoded) and forward them with URLSearchParams.

#### F1.4b – Proxy failures and sign-out on transient errors

**Do:** Upstream timeout; non-JSON and network errors return 502/504 instead of throwing; token renewal and session validation failures that are not 401 do not sign the user out; log the path only.

**Tests:** backend down returns 502; non-JSON body returns 502; a 500 during renewal keeps the session; log line has no query.

- **FE-09 – Proxy throws on backend outages or non-JSON responses and has no upstream timeout** (should-fix, confirmed)
  - Problem: The first upstream fetch and backendRes.json() are outside the try; 204, HTML error pages or transport errors throw; fetches have no timeout.
  - Fails when: The backend restarts; every page shows a generic SvelteKit error instead of a "backend unavailable" message.
  - Where: `src/routes/api/proxy/+server.ts:118`
  - Fix direction: Wrap upstream calls, map transport errors to 502/504, pass through non-JSON bodies/204, and add an AbortSignal timeout.
- **FE-10 – Transient errors sign users out (token renewal failures in the proxy, validateSession failures)** (should-fix, confirmed)
  - Problem: The proxy maps any failure during token renewal (including 5xx/network) to 401; auth state validateSession signs out on any non-OK or rejected GET ws/get.
  - Fails when: Keycloak is slow for a second; the user is logged out mid-edit.
  - Where: `src/routes/api/proxy/+server.ts:120`; `src/lib/components/states/auth.svelte.ts:77`
  - Fix direction: Sign out only on an authoritative 401/403; surface other failures as errors with retry.
- **FE-45 – Proxy GET handler logs the full URL including query values** (nit, confirmed)
  - Problem: The GET handler logs the URL object before the path-only forwarding log.
  - Fails when: Frontend logs collect usernames and node URIs.
  - Where: `src/routes/api/proxy/+server.ts:165`; `src/routes/api/proxy/+server.ts:164`
  - Fix direction: Log the path only, as the code comment already requires.

#### F1.5 – Contact form hardening

**Do:** Escape user input in the HTML mail body; limit field sizes and add simple rate limiting; the recipient comes only from configuration (remove the hard-coded personal address; fail closed when unset).

**Not in this step:** The nodemailer upgrade (CHECKPOINT DEC-15).

**Tests:** HTML in the message is escaped; oversized fields return 413/400; missing recipient configuration returns 503.

- **FE-41 – Hard-coded fallback contact recipient is a named person's address** (should-fix, confirmed)
  - Problem: contact/+server.ts replaces an unset CONTACT_RECIPIENTS with one hard-coded individual work address.
  - Fails when: A deployment without the variable sends all contact mail to that person.
  - Where: `src/routes/api/contact/+server.ts:21`
  - Fix direction: Remove the fallback and fail (or disable the form) when no recipient is configured.
- **FE-42 – Public contact endpoint has no rate limit, size limit or authentication** (should-fix, partly)
  - Problem: POST /api/contact accepts any request with name and message and sends via Gmail SMTP. The installed nodemailer version also has a known header-injection advisory (baseline npm audit).
  - Fails when: A script floods the endpoint and exhausts the mail quota or gets the account blocked.
  - Where: `src/routes/api/contact/+server.ts:6`
  - Fix direction: Add rate limiting, field length/type validation and a CAPTCHA or auth; upgrade nodemailer.
- **FE-43 – Contact form inserts unescaped user input into the HTML mail body** (should-fix, confirmed)
  - Problem: type, name, email and message are interpolated raw into HTML (email also inside an href) and replyTo.
  - Fails when: A submitter injects links/markup that look like official project mail.
  - Where: `src/routes/api/contact/+server.ts:44`
  - Fix direction: Escape all fields (or send text/plain) and validate the email address.

### Phase F2 – Broken features

#### F2.1 – Canvas redraws when links change

**Do:** Redraw the D3 graph when the set of links (not only the counts) changes, and clear it when the graph becomes empty.

**Tests:** relationships loaded after nodes are drawn; an emptied graph shows no nodes.

- **FE-02 – D3 canvas is redrawn only when node or explicit-link counts change, so relationships loaded later are not drawn and deleted nodes linger** (must-fix, confirmed)
  - Problem: updateGraph reads allLinks but is triggered only by visualizableNodes count changes when nodes.length > 0 and by explicitLinks count changes; relationships are fetched after nodes and arrive after the 100 ms debounced redraw, and a transition to zero nodes is ignored.
  - Fails when: A user opens the canvas; nodes appear without their relationship edges until they switch layout or remount.
  - Where: `src/routes/canvas/+page.svelte:2072`
  - Fix direction: Subscribe the redraw to the derived link set (relationships/implicit links) and to node-set identity rather than counts, including the empty case.

#### F2.2 – Database and timeseries properties load and survive reload

**Do:** Include database and timeseries properties in the drawable types and validators; properties without `propertyConnection` load.

**Not in this step:** Backend payload acceptance (backend B3.7a); both are needed for database properties to work end to end.

**Tests:** after reload, database and timeseries property nodes are present; a property without connection loads.

- **FE-03 – Database and timeseries properties disappear from the canvas after reload** (must-fix, confirmed)
  - Problem: processPropertyNode calls propertiesState.addPropertyNode, which has no branch for TimeseriesProperty or DatabaseProperty and throws; processNode only logs it. DatabaseProperty is also missing from isVisualizablePropertyType, the D3 name mapping and RightPanel link allowlists although the panel offers both types.
  - Fails when: A user creates a database property; the following kgRefreshTrigger refresh drops it from the canvas.
  - Where: `src/lib/utils/validators.ts:62`; `src/lib/components/states/properties.svelte.ts:280`; `src/lib/utils/node-processor.ts:100`
  - Fix direction: Add both types to addPropertyNode, the visualizable-type validator, D3 mapping and link allowlists, driven from one list of supported property types; add a hydration test per type.
- **FE-23 – Properties without propertyConnection fail to load on the canvas** (should-fix, confirmed)
  - Problem: addPropertyNode dereferences node.propertyConnection.uri for Streaming and S3; the field is omitted when unset.
  - Fails when: A user creates an S3 property with "None" as connection; it disappears on reload.
  - Where: `src/lib/components/states/properties.svelte.ts:265`; `src/lib/components/states/properties.svelte.ts:257`
  - Fix direction: Guard optional connection references in hydration.
- **X-02 – PostgreSQL DatabaseProperty created from the canvas crashes: backend needs propertyIdentifiers, frontend sends only a query** (must-fix, confirmed)
  - Problem: The canvas sends a query and no propertyIdentifiers; the backend model defaults propertyIdentifiers to None, the save returns success, and the PostgreSQL builder tests membership on None in the background worker (error logged at DEBUG); the query field is ignored.
  - Fails when: A user creates a database property with a SQL query; it appears saved but never produces values.
  - Where: `src/sindit/connectors/property_postgresql.py:96`
  - Fix direction: Agree on one contract: either support the query field in the builder (with BE-37 parameterisation rules) or have the form send table/field/conditions identifiers; validate required fields synchronously and return 422.

#### CHECKPOINT BE-B3.6 – Backend create semantics merged

Backend B3.6 (409 on an existing URI) is merged into backend develop before F2.3.

#### F2.3 – Create forms handle "already exists"

**Do:** Node, connection and dataspace create forms show the 409 from backend B3.6 as an error and keep the form open.

**Needs:** CHECKPOINT BE-B3.6.

**Tests:** 409 shows an error and keeps the dialog open.

- **X-01 – Create forms derive the URI from the name and silently overwrite an existing node, connection or dataspace** (must-fix, confirmed)
  - Problem: The canvas create form and the create-connection/create-dataspace modals build the URI from slugify(label) under the workspace prefix and never check for an existing node; the backend create endpoints are upserts (save_node deletes all triples of the subject before inserting).
  - Fails when: A user creates an asset named like an existing one; the existing asset is replaced by a new one with empty assetProperties and a success toast is shown.
  - Where: `src/routes/canvas/RightPanel.svelte:182`; `src/routes/canvas/RightPanel.svelte:414`; `src/lib/modals/create-new-connection.svelte:47`; `src/lib/modals/create-new-connection.svelte:127`
  - Fix direction: Make backend create endpoints create-only (409 when the URI exists, explicit replace flag otherwise) and in the frontend add a unique suffix or ask the user on collision.

#### F2.4 – Edit forms: cleared fields, types, fixed type and URI

**Do:** Send `null` for cleared optional fields; keep numbers, booleans and objects as their types; type and URI are read-only in edit mode; store a VisualizableNode after save.

**Tests:** clearing a field sends null; an untouched number stays a number; type and URI fields are disabled in edit mode.

- **FE-18 – Edit form resubmits untouched values coerced to strings (numbers become strings, objects become "[object Object]")** (should-fix, confirmed)
  - Problem: prefillFormFromNode uses toInputString(propertyValue) and String(relationshipValue); handleUpdateNode always sends propertyValue, and relationship updates recreate with the string.
  - Fails when: A user edits the description of a property holding a JSON object; the value is replaced by "[object Object]".
  - Where: `src/routes/canvas/RightPanel.svelte:713`; `src/routes/canvas/RightPanel.svelte:248`
  - Fix direction: Send only changed fields, and keep typed values (number/boolean/JSON) through the form.
- **FE-19 – Clearing an optional field in edit forms is silently ignored (undefined is dropped; PATCH needs null)** (should-fix, confirmed)
  - Problem: Canvas edit and update-connection map blank inputs to undefined, which JSON.stringify drops; update_node only touches present keys and clears on explicit null.
  - Fails when: A user removes a connection's password path; the old secret reference keeps being used.
  - Where: `src/routes/canvas/RightPanel.svelte:698`; `src/routes/canvas/RightPanel.svelte:699`; `src/lib/modals/update-connection.svelte:104`; `src/lib/modals/update-connection.svelte:109`; `src/lib/modals/update-connection.svelte:105`; `src/lib/modals/update-connection.svelte:113`
  - Fix direction: Send null for fields the user cleared (and only for changed fields).
- **FE-24 – Edit Node lets users change type and URI that the save path cannot apply** (should-fix, confirmed)
  - Problem: Type select and URI input are editable in update mode (MQTT selection switches type), but save always uses the original URI/class and PATCH keeps the stored class.
  - Fails when: A user changes a node's URI in the edit panel; nothing changes after reload.
  - Where: `src/routes/canvas/RightPanel.svelte:998`; `src/routes/canvas/RightPanel.svelte:225`
  - Fix direction: Make type and URI read-only in edit mode (or implement a proper rename/retype operation).
- **FE-48 – Edit save puts the backend payload object into the nodes store instead of a VisualizableNode** (nit, partly)
  - Problem: The save handler passes the payload-shaped object to the store, restoring only the id.
  - Fails when: After editing, a node briefly loses display-only fields.
  - Where: `src/routes/canvas/RightPanel.svelte:750`
  - Fix direction: Map the response through the same processor used at load.

#### F2.5 – Relationship and property writes without data loss

**Do:** Relationship edit creates the new link before deleting the old one; attaching a property sends only the link, not a stale asset; create keeps asset type and connection; failed link writes are reported.

**Tests:** failed create leaves the old relationship; attach does not overwrite concurrent asset edits; asset type is sent on create; a failed link write shows an error.

- **FE-17 – Relationship edit deletes the original before creating the replacement** (should-fix, confirmed)
  - Problem: handleUpdateRelationship awaits deleteRelationship then createRelationship with a new UUID; the catch only toasts.
  - Fails when: The backend drops the connection between the two calls; the relationship is gone and the store still shows it.
  - Where: `src/routes/canvas/RightPanel.svelte:785`; `src/routes/canvas/RightPanel.svelte:787`
  - Fix direction: Update relationships in place via the PATCH endpoint, or create first and delete the old one only after success.
- **FE-20 – Attaching a property re-posts the whole asset from a possibly stale snapshot** (should-fix, confirmed)
  - Problem: addPropertyToAssetNode GETs the asset, appends to assetProperties and POSTs it to /kg/asset, whose save_node replaces the node.
  - Fails when: Two properties are attached in parallel (asset creation loop) or a background save intervenes; one link is lost.
  - Where: `src/apis/sindit-backend/kg.ts:158`
  - Fix direction: Use the PATCH endpoint (POST /kg/node) to add the link, or a dedicated attach endpoint.
- **FE-21 – Create form drops asset type and generic-property connection** (should-fix, partly)
  - Problem: createAbstractNode sends only uri, label, description and empty assetProperties; assetType is used only for the optimistic node; the generic property connection is not sent.
  - Fails when: A user creates an asset with a type; after reload the type is gone.
  - Where: `src/routes/canvas/RightPanel.svelte:425`; `src/routes/canvas/RightPanel.svelte:427`; `src/apis/sindit-backend/kg.ts:136`
  - Fix direction: Pass assetType and propertyConnection through the create helpers.
- **FE-22 – Asset creation swallows failed property-link writes** (should-fix, confirmed)
  - Problem: handleCreateNode calls addPropertyToAssetNode inside try {} catch (\_) {} per property and then shows success with all properties in the optimistic node.
  - Fails when: One link fails; the canvas shows it until reload, then it is gone.
  - Where: `src/routes/canvas/RightPanel.svelte:426`
  - Fix direction: Collect failures, report them and reflect only successful links.

### Phase F3 – Session and state

#### F3.1 – Clean state on sign-out and workspace switch

**Do:** Reset all stores on sign-out and workspace switch; ignore responses that belong to an older workspace or a destroyed canvas; serialise canvas refreshes.

**Tests:** after forced sign-out no previous data is shown; a late response from the old workspace is dropped; two refreshes in quick succession end in the latest state.

- **FE-04 – Workspace switch and forced sign-out leave the previous workspace/user's state live and actionable** (should-fix, confirmed)
  - Problem: The sindit:unauthorized handler only calls authState.signOut(), unlike handleLogout, so nodes, connections, properties, backendNodesData, selectedWorkspace and the load markers survive; workspace switches clear graph stores but not rightPanelState or the layout-scoped DataspacesState, so stale edit panels and dataspace cards act on the newly active workspace.
  - Fails when: A session expires, another person signs in in the same tab and sees the previous user's graph; or a user switches workspace and a re-opened edit panel deletes a same-URI node in the new workspace.
  - Where: `src/routes/+layout.svelte:125`; `src/routes/canvas/RightPanel.svelte:896`; `src/routes/workspaces/+page.svelte:66`; `src/routes/workspaces/+page.svelte:63`
  - Fix direction: Centralise a resetSessionState() used by logout, forced sign-out and workspace switch that clears every store (graph, panel, dataspace, load markers).
- **FE-05 – Late responses from an old workspace or destroyed canvas repopulate shared stores** (should-fix, confirmed)
  - Problem: addNodesToStates, loadCanvasData, refreshData and getCurrentWorkspace write layout-level stores after awaits without a generation/abort check, and onDestroy does not cancel them.
  - Fails when: A user switches workspace while the canvas is loading; nodes from the old workspace are appended after the switch cleared the stores.
  - Where: `src/lib/utils.ts:48`; `src/routes/canvas/+page.svelte:613`
  - Fix direction: Use an AbortController or a load-generation token checked after every await; cancel on destroy and on workspace change.
- **FE-06 – Concurrent canvas refreshes are dropped and the two loaders race** (should-fix, confirmed)
  - Problem: refreshData returns while isRefreshing is true without queuing, and loadCanvasData has its own guard; both clear and repopulate the same stores.
  - Fails when: Two quick edits: the second refresh is skipped and the canvas misses the second change.
  - Where: `src/routes/canvas/+page.svelte:363`
  - Fix direction: Coalesce refresh requests (queue one follow-up run) behind a single loader.

#### F3.2 – Token renewal cannot overwrite a newer login

**Do:** Tie renewal results to the session they started in and drop them if the user signed in again.

**Tests:** renewal finishing after a new login does not replace the new token.

- **FE-11 – An in-flight token renewal can set the previous account's token after a new login** (should-fix, confirmed)
  - Problem: handleProxy reads username/password at request start and on 401 sets api_token from that account in the response; nothing binds api_token to session_username.
  - Fails when: A logs out and B logs in while A's request is renewing; B's browser now holds A's token.
  - Where: `src/routes/api/proxy/+server.ts:120`
  - Fix direction: Bind the token cookie to the session (e.g. store username with it and verify before setting), or drop the re-login flow (X-03).

#### F3.3 – Subscriptions, load errors, inspector

**Do:** Unsubscribe canvas store subscriptions on destroy; show load failures as errors, not "create your first ..."; clear the JSON inspector on an empty refresh.

**Tests:** subscriptions are released on destroy; a failed load shows an error state; empty refresh clears the inspector.

- **FE-25 – Canvas store subscriptions are never unsubscribed (and one runs before its state is declared)** (should-fix, confirmed)
  - Problem: Canvas and ToolboxSidebar subscribe to module stores at init and discard the unsubscribers; kgRefreshTrigger's synchronous initial callback reads isRefreshing before its let declaration (TDZ).
  - Fails when: After navigating to the canvas a few times, each mutation triggers several full KG reloads.
  - Where: `src/routes/canvas/+page.svelte:104`; `src/routes/canvas/+page.svelte:120`; `src/routes/canvas/+page.svelte:119`
  - Fix direction: Use $store auto-subscriptions or collect unsubscribers in onDestroy; declare state before subscribing.
- **FE-26 – Load failures are rendered as empty data ("create your first ...")** (should-fix, partly)
  - Problem: Connections and other list pages show the empty state when the initial load rejects; canvas loaders clear stores before fetching and only log errors.
  - Fails when: The backend is down; the canvas and lists look empty with no error.
  - Where: `src/routes/canvas/+page.svelte:371`; `src/routes/connections/+page.svelte:28`; `src/routes/connections/+page.svelte:27`
  - Fix direction: Track a load error state, keep previous data until the new fetch succeeds, and show an error banner.
- **FE-27 – Refreshing an empty graph leaves the old graph in the JSON inspector** (should-fix, confirmed)
  - Problem: addNodesToStates returns early for no valid nodes without setting backendNodesData; refreshData clears visual stores only.
  - Fails when: A user deletes the last node; the inspector still shows it.
  - Where: `src/lib/utils.ts:36`; `src/routes/canvas/+page.svelte:372`
  - Fix direction: Always set backendNodesData (empty array included).

### Phase F4 – UI correctness

#### F4.1 – Dialogs report backend failures

**Do:** Dataspace test/publish/unpublish read the result bodies; create modals check write results; Create Workspace with an existing name says so and requires a label; connection delete asks for confirmation and handles errors.

**Tests:** healthy:false shows a failure; a failed create keeps the modal open; duplicate workspace name shows an error; delete error shows a message.

- **FE-16 – Dataspace UI reports success while ignoring the result bodies (test healthy:false, publish/unpublish results)** (should-fix, partly)
  - Problem: Test returns 200 {healthy:false}; publish returns the persisted list even when nothing reached the EDC; unpublish returns {requested, unpublished}; the state classes discard these and toasts count the request.
  - Fails when: A user unpublishes an asset while the EDC is down; the UI says it was removed but partners still see it.
  - Where: `src/apis/sindit-backend/dataspace.ts:80`; `src/lib/modals/publish-to-dataspace.svelte:75`; `src/routes/dataspaces/+page.svelte:52`; `src/lib/components/states/dataspace-state.svelte.ts:78`; `src/routes/dataspaces/+page.svelte:49`; `src/lib/components/states/dataspace-state.svelte.ts:97`
  - Fix direction: Read healthy/published/unpublished from the responses, show partial results, and keep items whose remote operation failed.
- **FE-31 – Create modals close and report success after the state method swallowed a write failure** (should-fix, confirmed)
  - Problem: connections.svelte.ts and similar state methods catch, toast and never rethrow; modals then toast success and close.
  - Fails when: The backend rejects a connection; the user sees both an error and a success toast and the modal closes.
  - Where: `src/lib/modals/create-new-connection.svelte:134`; `src/lib/modals/create-new-connection.svelte:135`
  - Fix direction: Rethrow (or return a result) from state methods and close modals only on success.
- **FE-36 – Create Workspace with an existing name switches to it and announces creation; label can go blank** (should-fix, confirmed)
  - Problem: createWorkspace sends the name to switchWorkspace without a collision check and discards the returned workspace, then reads the active name.
  - Fails when: A user "creates" a workspace with an existing (or sanitised-equal) name and lands in the old one, with a blank success message.
  - Where: `src/routes/workspaces/+page.svelte:90`
  - Fix direction: Check names against the list first and use the switch response to update state.
- **FE-37 – Connection delete has no error handling; deletes run without confirmation** (should-fix, partly)
  - Problem: Connection delete calls the rejecting client without catch or confirm; dataspace delete/unpublish are single-click (those catch errors).
  - Fails when: A misclick deletes a connection and stops all its properties.
  - Where: `src/routes/connections/+page.svelte:75`
  - Fix direction: Add confirmation dialogs and error handling.

#### F4.2 – Reversible URI and node-id conversion

**Do:** Make `lib/utils/uri.ts` conversion reversible for https:, urn: and foreign http URIs; use one id scheme for connections in all loaders.

**Tests:** round-trip for http, https, urn and foreign-prefix URIs; edit panel preselects the current connection.

- **FE-15 – URI to node-id conversion is not reversible: https:/urn: URIs throw and other http URIs are mangled** (should-fix, partly)
  - Problem: getBackendUri passes http/https/urn through, but getNodeIdFromBackendUri strips "http://" from foreign http URIs and throws ConfigError for https/urn; the throw is unguarded in nodes-state and RightPanel. Scope per verifier: exact failures depend on the configured base URI.
  - Fails when: An ontology node with an https IRI breaks the canvas reactive update and the edit panel.
  - Where: `src/lib/utils/uri.ts:37`; `src/lib/components/states/nodes-state.svelte.ts:382`; `src/routes/canvas/RightPanel.svelte:414`; `src/lib/utils/uri.ts:36`
  - Fix direction: Use the full URI as the canvas id (or a reversible encoding) and remove the lossy conversion.
- **FE-29 – Connection ids differ by loader, so the edit panel cannot preselect the current connection** (should-fix, confirmed)
  - Problem: updateConnectionsFromBackend stores full URIs while processNode uses converted ids in the same store.
  - Fails when: After visiting Connections, editing a property shows no selected connection.
  - Where: `src/lib/components/states/connections.svelte.ts:89`
  - Fix direction: Use one id scheme (full URI) everywhere.

#### F4.3 – Labels optional

**Do:** Nodes without a label are kept and shown by URI; connection search handles missing labels.

**Tests:** an unlabelled node is rendered; connection search does not throw.

- **FE-14 – Frontend assumes every node has a label; unlabelled nodes are dropped and connection search throws** (should-fix, confirmed)
  - Problem: isBackendNode requires typeof label === "string" while the backend omits None fields; the connections page calls label.toLowerCase().
  - Fails when: An asset created via the API without a label never appears on the canvas; searching connections crashes if one has no label.
  - Where: `src/lib/utils/validators.ts:86`; `src/lib/utils/validators.ts:285`; `src/lib/utils/validators.ts:74`; `src/routes/connections/+page.svelte:19`
  - Fix direction: Treat label as optional in validators and UI, falling back to the URI fragment for display.

#### CHECKPOINT BE-B3.10 – Backend paging and refresh status merged

Backend B3.10 (full pages) and B2.5 (refresh status) are merged into backend develop before F4.4.

#### F4.4 – Paging to the end; refresh status polling

**Do:** `fetchAllPages` stops only on an empty page or a total; connection refresh/test polls the status endpoint from backend B2.5 instead of waiting a fixed delay.

**Needs:** CHECKPOINT BE-B3.10.

**Tests:** a short non-final page does not stop paging; refresh waits for the reported status.

- **X-04 – Frontend pagination stops at the first short page, which the backend returns while more items exist** (should-fix, confirmed)
  - Problem: fetchAllPages stops when items.length < pageSize and advances skip by the hydrated count, while the backend pages raw URIs and drops unhydratable ones (BE-60).
  - Fails when: A page of 100 URIs yields 98 nodes; the frontend stops and never loads the rest.
  - Where: `src/lib/pagination.ts:37`; `src/lib/pagination.ts:33`
  - Fix direction: Fix BE-60 or have the backend return has_more/next_offset, and in the frontend advance by the requested page size and stop only on an empty page or explicit end.
- **X-05 – Connection refresh/test is asynchronous but the frontend waits a fixed delay; unknown URIs return 200** (should-fix, confirmed)
  - Problem: The refresh endpoints only queue BackgroundTasks (single-item routes document 404 but look up the node after returning 200); the connections page and modals sleep 1-1.5 s, reload and report success, ignore /connections/refresh/status and show 409 as a generic failure.
  - Fails when: A user tests a connection with a wrong host; after 1.5 s the page says it was refreshed while the background task fails.
  - Where: `src/sindit/api/connection_endpoints.py:141`; `src/sindit/api/connection_endpoints.py:182`; `src/routes/connections/+page.svelte:37`; `src/routes/connections/+page.svelte:83`; `src/routes/connections/+page.svelte:41`
  - Fix direction: Validate the target synchronously (404), return a job/status the frontend polls until done, and show 409 as "refresh already running".

#### F4.5 – Vault page

**Do:** Keep whitespace in secret values; confirm before overwriting an existing path; re-mask after saving; ignore an older list refresh.

**Tests:** value with leading space is saved unchanged; existing path asks for confirmation; next secret is masked; stale list response is dropped.

- **FE-32 – Vault UI trims leading/trailing whitespace from secret values** (should-fix, confirmed)
  - Problem: handleStore calls storeSecret(newPath.trim(), newValue.trim()).
  - Fails when: A secret ending in a space is stored without it and authentication fails.
  - Where: `src/routes/vault/+page.svelte:46`; `src/routes/vault/+page.svelte:42`
  - Fix direction: Trim the path only, never the value.
- **FE-33 – Vault "Add Secret" silently overwrites an existing path** (should-fix, partly)
  - Problem: The add form submits without checking existing paths and shows the same success toast for replacement. HashiCorp KV v2 keeps versions.
  - Fails when: A user adds a secret with an existing path; the previous value is gone.
  - Where: `src/routes/vault/+page.svelte:42`
  - Fix direction: Warn and require confirmation when the path exists.
- **FE-49 – Vault leaves the next secret unmasked after saving a revealed one** (nit, confirmed)
  - Problem: handleStore success does not reset showValue.
  - Fails when: The next secret is typed in clear text.
  - Where: `src/routes/vault/+page.svelte:49`
  - Fix direction: Reset showValue on success and on open.
- **FE-50 – An earlier vault list refresh can overwrite the post-save list** (nit, confirmed)
  - Problem: loadPaths assigns every response unconditionally.
  - Fails when: A newly stored path briefly disappears from the list.
  - Where: `src/routes/vault/+page.svelte:24`
  - Fix direction: Ignore stale responses (generation counter).

#### F4.6 – Dataspace dialogs

**Do:** Callback key path required on update; publish dialog offers no Connection nodes; filtered select-all only touches visible items; Sync labelled as push; read the create response shape the backend returns.

**Tests:** update without callback key is blocked; Connection nodes are not offered; select-all keeps hidden selections; create shows the new dataspace.

- **FE-34 – Update Dataspace lets users clear the callback key path that create requires** (should-fix, confirmed)
  - Problem: Update offers a blank choice for the callback key path and does not validate it; the backend rebuilds the connector without a key.
  - Fails when: A user edits the endpoint and leaves the key blank; partners can no longer pull data.
  - Where: `src/lib/modals/update-dataspace.svelte:63`
  - Fix direction: Apply the create validation in update and remove the blank option.
- **FE-35 – Publish dialog offers every node, including Connection nodes, for publication** (should-fix, confirmed)
  - Problem: The picker excludes only already published URIs; bulk selection selects all visible results.
  - Fails when: A user selects all and publishes; connection nodes are offered on the dataspace.
  - Where: `src/lib/modals/publish-to-dataspace.svelte:118`
  - Fix direction: Restrict publishable classes (assets/properties), ideally enforced by the backend publish endpoint too.
- **FE-40 – Filtered bulk selection in the publish dialog clears unrelated selections and mislabels the action** (should-fix, confirmed)
  - Problem: The toggle compares selected.size with filtered.length and replaces the whole set.
  - Fails when: A user selects nodes, filters, clicks Select all; earlier selections vanish.
  - Where: `src/lib/modals/publish-to-dataspace.svelte:66`
  - Fix direction: Compute membership for the filtered items and add/remove only those.
- **FE-51 – Dataspace Sync is labelled as a pull but pushes local changes** (nit, confirmed)
  - Problem: The button title says pull/sync data assets from the dataspace; the backend reconciles local publications to the EDC (including deletions).
  - Fails when: Users expect an import and trigger remote deletions instead.
  - Where: `src/routes/dataspaces/+page.svelte:330`
  - Fix direction: Rename the action and describe what it does.
- **FE-52 – Create-dataspace response shape differs from what the UI reads** (nit, confirmed)
  - Problem: POST /dataspace/management returns {"result": ...} but the state reads it as a DataspaceManagement.
  - Fails when: Server-side defaults (e.g. health) are not shown after create.
  - Where: `src/apis/sindit-backend/dataspace.ts:25`
  - Fix direction: Return the saved node (or reload the list) and type the response.

#### F4.7 – Forms, combobox and pins

**Do:** UriCombobox shows its initial value; pins compare against undefined and are restored; hidden connection fields are neither validated nor sent; erased optional JSON clears its error; stale unit suggestions are dropped; remove the dead NOT_AUTHENTICATED checks.

**Tests:** saved unit shows on open; pinned node restored after reload; switching connection type drops hidden fields; erasing JSON re-enables save.

- **FE-28 – UriCombobox does not display a value it was mounted with** (should-fix, confirmed)
  - Problem: query starts empty and prevValue = value, so the first beforeUpdate sees no change and never fills the query.
  - Fails when: A user opens Edit on a property with a unit; the unit field is empty.
  - Where: `src/lib/components/uri-combobox.svelte:30`
  - Fix direction: Initialise query from value on mount.
- **FE-30 – Pin/unpin compares fx/fy to null while D3 leaves them undefined; saved pins are never restored** (should-fix, partly)
  - Problem: Fresh layout objects omit fx/fy, so the first double-click takes the unpin branch and bypasses bounds; stored pins are not reapplied.
  - Fails when: A user double-clicks to pin a node; it stays free.
  - Where: `src/routes/canvas/+page.svelte:1263`
  - Fix direction: Test with == null and restore saved positions on load.
- **FE-38 – Hidden connection fields are still validated and submitted after switching type** (should-fix, confirmed)
  - Problem: Token path/configuration fields are hidden by type, but validation, submit gate and payload include them.
  - Fails when: A user switches from InfluxDB to MQTT; the hidden token path is still sent.
  - Where: `src/lib/modals/create-new-connection.svelte:316`
  - Fix direction: Scope validation and payload to the fields of the selected type.
- **FE-39 – Optional configuration field stays invalid after its text is erased** (should-fix, confirmed)
  - Problem: validateConfigJson returns true early for blank input without resetting configJsonError.
  - Fails when: A user types invalid JSON, then clears it; Save stays disabled.
  - Where: `src/lib/modals/create-new-connection.svelte:91`
  - Fix direction: Reset the error on blank input.
- **FE-46 – Async unit suggestions can show stale results and reopen the list after selection** (nit, confirmed)
  - Problem: uri-combobox assigns resolved suggestions and opens the list without checking the current query or selection.
  - Fails when: A slow search for "deg" reopens the list after the user picked a unit.
  - Where: `src/lib/components/uri-combobox.svelte:77`; `src/lib/components/uri-combobox.svelte:83`; `src/lib/components/uri-combobox.svelte:74`
  - Fix direction: Track a request generation and ignore stale responses; close on selection.
- **FE-47 – "NOT_AUTHENTICATED" checks never match the AuthError thrown on 401** (nit, confirmed)
  - Problem: authenticatedFetch throws AuthError with a human-readable message; callers compare err.message to NOT_AUTHENTICATED.
  - Fails when: A 401 on the vault page shows a generic failure toast.
  - Where: `src/routes/vault/+page.svelte:30`; `src/lib/api-client.ts:32`
  - Fix direction: Check instanceof AuthError (or a code property).

### Phase F5 – Hygiene

#### F5.1 – svelte-check errors

**Do:** Fix the 88 svelte-check errors (split by folder if past the size rule).

**Tests:** `npm run check` reports 0 errors.

#### F5.2 – Lint and formatting

**Do:** Fix the 251 eslint errors; run Prettier as its own commit (formatting only).

**Tests:** `npm run lint` passes.

#### F5.3 – Tests without a local .env

**Do:** The two utils tests get their environment from the test setup instead of a local `.env`.

**Tests:** `npm test` passes on a fresh clone.

#### CHECKPOINT DEC-15 – Dependency upgrades

Decision 15 is answered (owner, 2026-12-04: one upgrade item per repository). Still to do: add the upgrade item for the npm audit results (2 critical, 20 high in production dependencies, incl. nodemailer and svelte) to this list.

#### CHECKPOINT DECISIONS – Remaining decisions

Decisions 12–14 (X-06, X-03, FE-44) gate the remaining frontend issues. Answer them; their items are added then.

## Cross-repository order

| First                                                                                                                       | Then                                                  | Why                                                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| frontend F1.3 deployed                                                                                                      | backend B1.3                                          | otherwise the unit search breaks                                                                                    |
| backend B3.6                                                                                                                | frontend F2.3                                         | the frontend needs the 409 response                                                                                 |
| backend B3.7a and frontend F2.2                                                                                             | –                                                     | database properties work only with both                                                                             |
| backend B3.10, B2.5                                                                                                         | frontend F4.4                                         | paging and refresh status                                                                                           |
| backend B2.1                                                                                                                | X-06 (decision 12)                                    | per-session workspace builds on it                                                                                  |
| backend follow-up: POST /vault/secret create-only option, 409 if the path exists (KV v2 cas=0; own check in the file vault) | frontend follow-up: ask on 409 from vault create-only | FE-33 (decision 20): until then the Vault page's check is best effort                                               |
| backend follow-up: create-only workspace operation, 409 if the name exists                                                  | frontend follow-up: Create Workspace refuses on 409   | F4.1's name check has the same race (two tabs creating the same name); needs the same kind of create-only operation |

## Results

One line per merged step: step, what was built, deviations, merge request.

- **F1.1** (FE-01): canvas node and link tooltips are built from DOM nodes in `src/lib/utils/canvas-tooltip.ts`, every value set as text; same rows, order and styling as before. An ESLint rule rejects `.html()` calls with an argument. Deviation: the regression tests test the tooltip builder and the page source rather than rendering the whole canvas page. !7
- **F1.2** (FE-07): the proxy login returns only `{ success: true }`; the auth state keeps only the profile (username, email, full name) and rewrites an entry saved by an earlier version without its token on page load, so the HTTP-only `api_token` cookie is the only copy. No page code read the token. Deviation: the profile still goes to localStorage on login (the fix direction's "non-secret profile data"); the tests check that no token is stored rather than that nothing is. !8
- **F1.3** (FE-13): `getAllDataTypes`, `getAllUnits` and `searchUnits` call `/api/proxy?endpoint=metamodel/...` through `authenticatedFetch`; the search term is a separate proxy parameter built with `URLSearchParams`, so it reaches the backend encoded once. The proxy is unchanged (it already forwards GET on `metamodel/`); F1.4a's allowlist must include that prefix. No deviations. !9
- **F1.4a** (FE-08, FE-12): the proxy resolves the endpoint in `src/lib/server/proxy-endpoint.ts`: the path is decoded once and must be plain segments (no `..`, `.`, empty segments, `%`, `:` or `\`, else 400); only the prefixes and methods the frontend calls are forwarded (GET `kg`, `dataspace`, `vault`, `ws`, `metamodel`, `users/me`; POST `kg`, `dataspace`, `vault`, `ws`, `connection`, `connections`; DELETE `kg`, `dataspace`; else 403); without a session only GET `health/live`, `health/ready` and `openapi.json`. The endpoint's own query and the other proxy parameters are forwarded as the page encoded them, so node URIs with `?` and `&` arrive unchanged. Deviations: `openapi.json` stays public (exact match, GET only), as before; a test runs every API client function through the proxy to check none is blocked. !10
- **F1.4b** (FE-09, FE-10, FE-45): the proxy reads each backend answer within a time limit (60 s; token endpoint 15 s; health 5 s); network errors give 502, timeouts 504, answers that are not JSON 502, each with a generic message; a 204 passes through without a body. During token renewal only a 401/403 from the token endpoint ends the session (401 to the page, decided from the status alone); a 5xx, an unreachable or slow token endpoint gives 502/504 and leaves the cookies as they were, and a backend that rejects the freshly renewed token gives 502 without another retry (the new token cookie is kept). The auth state's session check on page load signs out only on a 401 and otherwise keeps the user signed in; a check that started before a sign-in or sign-out is ignored. The GET handler's full-URL log is gone; proxy logs name the backend path only. Deviations: the `openapi.json` failure status is now 502/504 instead of 503 (health checks keep their status-only answer: the backend's status, or 503 when it is unreachable or slow); `docs/auth-refresh-tokens.md` now says a refresh-token flow must also keep the session when the token service is down; the login's error mapping is unchanged (any token failure still reads as wrong credentials); time limits are constants, not configuration. !11
- **F1.5** (FE-41, FE-42, FE-43): `POST /api/contact` sends only to the addresses in `CONTACT_RECIPIENTS`; the built-in fallback recipient (a person's address) is gone, and the endpoint answers 503 without sending when the recipients or the mail account are not set (the account check was 500). The address's domain is checked in its IDNA (ASCII) form (labels of at most 63 octets). Every field in the HTML mail body is escaped (the address link is percent-encoded), the reply address is passed as a structured address, and the name, address and message type must be single-line (no CR/LF or other control characters; the type must be one of the form's five). Limits are constants: body 64 KiB (413 as soon as the declared length or the bytes received pass it; the rest is read and dropped in the background, not cancelled, so the 413 reaches the client), name 100, email 254 and message 5000 characters (400), 5 messages per client address per 10 minutes (429 with `Retry-After`), counted in memory per server process (monotonic clock; expired entries dropped on every request and by one unreferenced timer, at most 10 000 clients). The About form shares the limits (`maxlength`) and types (`src/lib/contact-form.ts`); README and `.env.example` document the variables (the example leaves `CONTACT_RECIPIENTS` and `GMAIL_USER` empty instead of naming a person and the project mailbox). Deviations: no CAPTCHA or sign-in requirement (the fix direction's "CAPTCHA or auth"); no process-wide send limit; nodemailer not upgraded (DEC-15). !12
- **F2.1** (FE-02): the canvas page redraws its D3 graph when what it shows changes instead of when counts change: the set of nodes (by id), a node's data (name, description and the other fields of its label and tooltip; positions and pins left out; each node object is serialised once and compared per id, so a position update serialises only the moved node) or the set of links whose two ends are drawn (id, ends, label, weight), including when the graph becomes empty. The decision is in `src/lib/utils/canvas-redraw.ts` (snapshot, comparison, and a 100 ms scheduler that frequent position updates can't postpone). Nothing is redrawn while a load or refresh is filling the stores, so a refresh no longer clears and rebuilds the graph on the way; a redraw for a data change keeps the drawn position and pin of the nodes already on screen; when the set of nodes changed it applies the selected fixed layout or, in the force layout, fits the view, and otherwise leaves layout and zoom alone. A saved fixed layout is applied to the nodes present when the page mounts, and to later ones by the redraw, instead of on timers (mount + 500 ms, refresh + 500 ms). A refresh puts the drawn positions and the user's pins, including those made while it loaded, back into the refilled node store; a layout chosen while data is loading is applied once it has loaded (by the node-set redraw when one is due), a redraw keeps the nodes the user pinned (`fx`/`fy` in the store, zero included) fixed, and an ordinary drag of a pinned node keeps it pinned at its new place (a click leaves the stored pin as it is). `addPropertyToAbstractAssetNode` now replaces the stored node instead of changing it in place. Explicit links whose nodes are gone are not drawn; a redraw hides the tooltip; no fit, zoom transition or layout runs after the page is destroyed. Deviations: a switch back to the force layout still lays out from the stored positions, as before; merged by the owner's decision after review round 6 with two findings left for a follow-up item after F3.1 (drag movement tracked per gesture for overlapping touch drags; the deferred-layout fallback must not apply a layout after a newer choice). !13
- **F2.2** (FE-03, FE-23; frontend part of X-02): database and timeseries properties loaded from the backend reach the canvas and stay there after a refresh. The property types the canvas draws are one list (`VISUALIZABLE_PROPERTY_TYPES` in `src/lib/utils/validators.ts`, now with `DatabaseProperty`), used by the loader, the asset and collection links, the D3 node name and the right panel's property choices; the properties state adds database and timeseries properties, and a property saved without a connection (S3, streaming, database) loads without one instead of being dropped; a failure in the properties state no longer keeps a property off the canvas. Database properties get their own colour, tooltip rows (query, identifiers) and toolbox name; identifier and tag records show as JSON text. The properties state's lookup by reference (`getProperties`) compares ids in the same form, so loaded properties are found by their asset's references. `propertyConnection` is optional in the types of database, streaming and S3 properties, as in the backend; the streaming and timeseries create calls still require one. Deviations: what the canvas sends for a database property (a `query`, no `propertyIdentifiers`) is unchanged; whether the backend accepts it is backend B3.7a, and database properties produce values only with both. !14
- **F2.3** (X-01; needs backend B3.6): the kg and dataspace clients turn a create route's 409 (a node is stored under the URI) into a `NodeExistsError` (`src/apis/sindit-backend/create-only.ts`) whose message names the URI and asks for another name or URI; the canvas, connection and dataspace create forms show it and stay open with what was entered. New nodes send no `overwrite`; the dataspace edit, the one form that saves an existing node through a create route, sends `overwrite=true`. Deviations: the error is the forms' existing error toast, not a message inside the form; a 409 without the backend's `detail` (the proxy's own) stays a plain failure. Deploy with backend B3.6 or before it (an older backend ignores `overwrite`; a newer one refuses the dataspace edit without it). !36
- **F2.4** (FE-18, FE-19, FE-24, FE-48): the canvas edit form sends only the fields the user changed: a cleared optional field as `null` (the backend's update clears a key sent as null and leaves a missing one as stored), an edited value in the stored value's type (number, boolean, or a JSON record/list of the same shape, else rejected before anything is sent; text that doesn't parse as a number or boolean is sent as text; a JSON-LD literal keeps its other keys), and nothing for untouched fields, so they keep their type; records show as JSON instead of `[object Object]`. Linked assets, asset properties and collection members are sent only when their members changed. Helpers in `src/lib/utils/edit-form.ts`; property values are typed as the backend stores them (`StoredValue`). The relationship edit keeps an untouched value as stored and sends an edited one in its type. Node type and URI are disabled in edit mode; choosing a connection no longer switches the type, and a streaming, timeseries, S3 or database property is offered only connections of its kind; a connection is required only on create, so it can be removed in edit mode. After a save the nodes store holds the node as the loader builds it (`toVisualizableNode` in `node-processor.ts`, also used by the loader) from the backend's answer, keeping its position and pin; if that fetch fails the stored node is left until the refresh that follows. Deviations: the update-connection modal (named in FE-19) also sends only changed fields (`null` when cleared) and no longer sends type and connection status. !15
- **F2.5** (FE-17, FE-20, FE-21, FE-22; F2.2 follow-up): the relationship edit creates the replacement (new URI) before it deletes the old relationship: a failed create changes nothing and keeps the form open; a failed delete afterwards is reported as not confirmed, and the canvas shows both until the refresh; saving the same relationship again reuses the replacement's URI, so a create whose answer was lost leaves no second replacement. Attaching a property to an asset (`addPropertyToAssetNode`, also used by the properties state) sends only the link, `{ uri, assetProperties: [{ uri }] }`, to the backend's partial update with `overwrite=false` (`POST /kg/node`, which adds list members and leaves other fields as stored) instead of reading the asset and re-posting all of it to `POST /kg/asset`, so parallel attaches and edits made meanwhile are kept. Creating an asset sends its type; creating a generic property sends its connection, and choosing a connection no longer switches a generic property to another type. Asset creation writes the form as submitted (a panel opened meanwhile for another node is left open), links the chosen properties one by one to the URI the asset was created under, reports by name those it could not link (the asset is created) and shows only the links written; write errors of the kg client name the status code. The properties state keeps `propertySemanticID` of loaded generic, streaming and S3 properties. No backend change needed (endpoints checked on backend develop). Deviations: the relationship edit still replaces the relationship (new URI) instead of updating it in place. !16
- **F3.1** (FE-04, FE-05, FE-06; F2.1 follow-up): sign-out (also the forced one after a 401; transient failures still keep the session) and a workspace switch end the session scope: one reset (`src/lib/session-state.ts`, used by the root layout and the workspaces page) clears the graph, properties, connections, links, dataspaces, inspector data, the canvas load marker, selections, create modes, the right panel, drawers and modals; sign-out also forgets the active workspace, the messages shown and the sign-in form, and the next sign-in loads its own workspace. Answers that belong to an earlier scope are dropped: a scope counter (a generation token, chosen over an AbortController because the API clients take no signal and the scope covers several stores) is noted by `authenticatedFetch` for every API call, whose answer from an earlier scope rejects with `StaleResponseError` (callers show nothing and send no follow-up), and by the writers that read the answer later (canvas loader, `addNodesToStates`, `getCurrentWorkspace`, connection and dataspace lists and writes, the right panel); a 401 to an earlier sign-in no longer signs the current user out. A workspace switch starts a new scope before its request is sent, runs one at a time for the whole app, sends no write while it runs (`WorkspaceSwitchRunningError`) and waits for the writes of the current sign-in already sent; the proxy also holds a user's switch until the writes it is still handling for that user (with a retry after a token renewal) have finished (`src/lib/server/proxy-writes.ts`); while it runs, that user's reads wait and new writes get 409, and a request body that doesn't arrive within 15 s gets 400 and is not read further. The data shown is cleared once the backend has switched; after a failed switch the page asks which workspace is active and keeps the data only if it is still the previous one, and if that can't be read, writes stay refused until the active workspace is known again; a new sign-in or a session restored on page load also starts with writes refused until a lookup names the active workspace, and only the latest lookup writes the stores; a created workspace is selected once the backend names it; the Workspaces, Connections and Dataspaces pages reload after a switch that settles while they are open. The canvas has one loader for the first load and refreshes; a request while it runs queues one more run (keyed by scope and workspace; none without a workspace), so two quick refreshes end in the latest state; its load marker is cleared while a load fills the stores, a refresh asked for while no canvas was open runs when it opens, and the old drawing goes at once at a scope change. The refresh trigger is unsubscribed on destroy, and its value when the page opens is not a request (no ReferenceError). Deviations: guards reach beyond FE-05's list (right panel, dataspace and connection writes, their modals and pages) after review round 1; the change is about 1250 changed source lines (over the ~800 guide) because of the review rounds (sign-out, switch and write coordination in the API client and the proxy); rounds 7–8 allowed by the owner (decision 19). !17
- **F3.1b** (F2.1 follow-ups, !13 findings 15 and 16): a drag remembers whether it moved per gesture (`event.identifier`, nonzero moves only), so overlapping touch drags each store their pinned node's new place; any layout choice cancels a choice still waiting for a redraw and its 150 ms fallback, so that can't redraw after a newer one. Switching from a fixed layout back to force starts the nodes not pinned where the force layout last had them (remembered when it was left, forgotten at a scope change), or at a random place as on a first load, instead of the fixed layout's places; the user's pin is kept apart from a fixed layout's places (`pin` on the drawn node), so a refresh stores the pin, not the grid cell. !18
- **F3.2** (FE-11): each proxy sign-in gets a random id (`session_id` cookie) and keeps its token in its own cookie (`api_token_<id>`; sessions from before keep `api_token`), so a renewal of an earlier sign-in (also one in transit, by another process or by the previous version) can't replace the current token; token cookies of other sign-ins are removed. A renewal whose sign-in ended while it ran (sign-out or a new sign-in, tracked per proxy process in `src/lib/server/proxy-sessions.ts` for sign-ins with requests in progress) stores nothing and answers 409 with `x-sindit-sign-in-ended`, which `authenticatedFetch` drops without signing out (also in a tab that didn't see the new sign-in). !19
- **F3.3** (FE-25, FE-26, FE-27): the canvas page releases its subscriptions to the link mode, the create metadata and the selection when it is destroyed, and so does the toolbox sidebar (the refresh trigger was already released by F3.1). A canvas load replaces the stored graph only once the nodes and their referenced properties are ready, and the relationships only once theirs have arrived; a load that fails keeps the graph of the same workspace and says so above the canvas, with Retry (another workspace's graph, found without a reset, is dropped at once); a referenced property that can't be fetched is reported and the workspace isn't marked loaded. "No nodes yet" is shown only after a load of the selected workspace succeeded; without a known workspace (e.g. its lookup failed) the canvas says so, with a Retry that looks it up again. The Connections, Dataspaces, Workspaces and Vault pages show a failed load as an error with Retry (shared `src/lib/components/load-error.svelte`) instead of "create your first ...", keep the list loaded before and show "Loading ..." until a first load succeeded; the Connections page's Refresh and Test read the list through the same load. A load that finds no nodes sets the inspector's data to an empty list. Deviations: the fix also covers the Dataspaces, Workspaces and Vault pages (FE-26's "other list pages") and the unused `node.svelte` component's selection subscription; a graph whose properties partly failed is shown (with the error) rather than kept from before. !20
- **F4.1** (FE-16, FE-31, FE-36, FE-37): the dataspace Test reads the answer's `healthy` (false, with the backend's reason, is shown as a failed test); Publish adds to the dataspace's list only the nodes the connector confirmed (`published`), and if it didn't confirm them all the dialog stays open with those still selected; Unpublish removes an asset from the list only when the connector confirmed it (`unpublished`), otherwise it stays listed (until the list is loaded again) with a message that partners may still see it. A failed create keeps its dialog open without a success message (the connection create already did since F3.1; the node create's state method now rethrows). Create Workspace refuses a name the backend would store as one in use (letters, digits and `-` kept, the rest `-`; last part of an http(s) URI), in the dialog and again against a fresh list before switching (the dialog stays open until the outcome, and when nothing was created), selects the workspace the switch answer names and reports it as active (the switch creates or opens, so a name another tab took meanwhile can't be told apart). Deleting a connection or a dataspace asks for confirmation first (`src/lib/utils/confirm.ts`, text escaped because Skeleton renders the dialog as HTML); a failed connection delete says so and keeps the entry. Deviations: the dataspace delete confirmation is beyond the Do line (FE-37 names it); the publish result of the current backend still lists unconfirmed nodes in the stored list, and counts a connector built during the request as published, until backend B3.4a. !21
- **F4.2** (FE-15, FE-29): `getNodeIdFromBackendUri` keeps the short id (the part after `PUBLIC_SINDIT_BACKEND_API_BASE_URI`) only when `getBackendUri` gives the same URI back, and otherwise uses the full URI as the id (https, urn, other schemes, http of other namespaces); `getBackendUri` passes any absolute URI through, and nothing throws for these URIs any more. Connections are known by their full URI in both loaders (the canvas loader as the connections page), so the edit panel preselects the current connection after either. Deviation: canvas nodes keep the short id where it is reversible (the fix direction's reversible encoding) rather than full URIs everywhere; ids live in memory only, so no stored format changes. Merge request !22.
- **F4.3** (FE-14): `isBackendNode` no longer requires a label, so nodes the backend returns without one (it leaves out None fields) are kept; `getNodeDisplayName` in `src/lib/utils/uri.ts` names them by their node id (the short id in the base namespace, otherwise the full URI), used for assets, knowledge graphs, properties and connections, and the connections search tolerates a missing name. Deviation: a property without name or label is shown by its whole node id rather than its last path segment. Merge request !23.
- **F4.4** (X-04, X-05; needs backend B3.10 and B2.5): `fetchAllPages` (and `PaginationController`) stop only on an empty page and move on by the page size, so a short page before the end no longer stops paging (the list routes give no total). The connections page's Refresh and Test, and the refresh after creating or updating a connection, read `GET /connections/refresh/status` every second until it is idle (at most 60 s) instead of waiting 1–1.5 s, then read the list; Test reports whether the connection is connected, the backend's 409 is shown as "refresh already running" (info, not an error; the proxy's own 409s keep their message), a 404 as a connection no longer in the workspace; the time limit also ends a status read under way. After a save the dialogs read the list again even when the test was refused. The proxy forwards GET `connections/refresh/status`. Merge request: !37.
- **F4.5** (FE-32, FE-33, FE-49, FE-50): the Vault page trims only the path, never the value; before saving it checks a fresh list of paths and asks (escaped `confirmDialog`) before replacing a stored one, also when the list can't be read; the value field is masked again after a save and on opening the form. Deviation: FE-50 was already fixed by F3.3's load counter, so only its regression test is added here. Until the backend has a create-only option (decision 20, cross-repository follow-up), the overwrite check is best effort: two tabs saving the same new path at once are not asked. Merge request !24.
- **F4.6** (FE-34, FE-35, FE-40, FE-51, FE-52): Update Dataspace requires the callback key path as create does (no blank choice; a saved path the vault doesn't list stays selectable); the publish dialog offers only assets and properties (allow-list of SINDIT classes), so no Connection, dataspace, graph root or relationship nodes; Select all with a filter adds or removes only the nodes shown; Sync is called Push and says it re-offers published nodes and removes unlisted offers, reporting the backend's counts; create (and update) read the backend's `{result}` answer, treat anything but true as a failure and read the list again to show the stored node. Deviation: the publish restriction is in the frontend only until the backend's publish endpoint enforces it too. Merge request !25.
- **F4.7** (FE-28, FE-30, FE-38, FE-39, FE-46, FE-47): the URI combobox shows the value it opens with, drops search answers older than the latest query or arriving after a pick, and takes items without a label; a double-click toggles the user's pin (`isPinned`, not fx/fy, which d3 leaves undefined and fixed layouts set on every node), and pins stay in the in-memory nodes store, restored on a graph reload and when the canvas opens again (no new stored format); the new-connection dialog checks and sends only the fields the chosen type shows and clears the error of erased configuration; the dead `NOT_AUTHENTICATED` branches are gone: a 401 signs out with the layout's "Signed out" toast, the vault and current-workspace loads return quietly on a 401 or an ended sign-in, and `fetchWithRetry` doesn't retry either. Deviation: pins don't survive a browser reload (that would need a stored format). Merge request !26.
- **F5.1**: `npm run check` reports 0 errors (78 on `develop` before; 88 when the plan was written). Type fixes: typed D3 selections and forces on the canvas page, the stored pin (`fx`, `fy`) typed in the nodes state, narrowed property kinds in the node drawer, and `tsconfig.json` no longer overrides SvelteKit's `include` (which left out the generated `$env` types). Small changes that look and act the same: `'success'` toasts use `'info'` (styled alike), the contact mail transport loses a `lookup` option nodemailer never read, the property fetcher's warning puts the error into its context, the toast test asserts each text. Deviation (decision 21): behaviour fixes for bugs the review found behind the type errors: the node drawer opens with no properties for an asset without `assetProperties` (it threw); both connection loaders read the connection fields through `readConnectionFields` (`src/lib/utils/validators.ts`: text '' / port 0 / isConnected false for values of the wrong kind, numeric text ports read as numbers, valid 0 and false kept, an unknown type kept as stored, so `Connection.connectionType` is now `string`; the forms still take only `ConnectionType`); the S3 property's Upload is enabled only when a file is chosen; fit-to-view restarts the force simulation, both when there is nothing to fit and after its zoom, only if it was still running (`simulationWasRunning`; before, it restarted unless alpha was exactly 0, and after the zoom unless the layout was marked stable). Follow-up: CI's `check` job only echoes, so CI doesn't run `npm run check` (CI change, owner). Merge request: !27.
- **F5.2**: `npm run lint` passes. Prettier formatted the repository in its own commit (formatting only); `.prettierignore` now leaves out the 3D model assets (`static/assets/`) and the local `.claude/` folder. ESLint went from 225 errors on `develop` (251 when the plan was written) to 0 without behaviour changes: unused code removed, `any` replaced by types, empty blocks commented, compiler a11y and unused-prop warnings marked with `svelte-ignore` (fixing them would change the UI), unused CSS removed; `_`-prefixed names count as deliberately unused, and `__APP_VERSION__` is a declared global. The `.html(arg)` rule from F1.1 stays. Deviation: the canvas page still imports the unused `nodes-link.svelte`, as a side-effect import, because its global `.link-line` style sets the colour, width and opacity of the D3 links (removing it would change the canvas look). Follow-ups: decide on that style; the a11y warnings marked with `svelte-ignore`; CI doesn't run `npm run lint` (CI change, owner). Merge request: !28.
- **F5.3**: `npm test` passes on a fresh clone without `.env` or backend variables (checked in a clean worktree after `npm ci`; 608 tests). Without them 92 tests in 16 files failed, not only the two utils tests: `getApiBaseUri` threw in every test that builds a backend URI. `vitest-setup.js` now sets fixed test values for `PUBLIC_SINDIT_BACKEND_API` and `PUBLIC_SINDIT_BACKEND_API_BASE_URI` in both `$env/dynamic/public` and `process.env`, and no longer loads `.env`, so local settings don't change the results; README says so. Follow-up: `dotenv` is no longer used (dependency change, owner). Merge request: !29.
- **F5.4** (decisions 15 and 22): `npm audit --omit=dev` went from 33 audit findings (vulnerable packages: 2 critical, 20 high, 10 moderate, 1 low) on `develop` to 3 moderate, none high or critical. `nodemailer` 8.0.7 → 10.6.4 (all its advisories; no code change, it now ships its own types; README now states the Node version: 22, at least 20.9); in-range lockfile updates for `fast-uri`, `fflate`, `immutable`, `lodash-es`, `picomatch`, `source-map-js` and `ajv`. Decision 22: removed the unused `npm` (its bundled `tar` has high advisories no npm release fixes; it held the critical `cross-spawn`), `list`, `resend`, `dotenv` and `@types/nodemailer`. Remaining moderate: `svelte` 4 and `svelte-feather-icons`, `svelte-jsoneditor` built on it (the fix needs Svelte 5). Follow-ups: the Svelte 5 migration; the dev-dependency findings (59 in a full `npm audit`, 6 critical). Merge request: !30.
- **F5.5** (decisions 12–14, FE-44): deleted what nothing renders (deletions only, about 2,900 lines, so no split): `node.svelte`, `node-properties.svelte`, `nodes-link.svelte`, `svg/link.svelte`, `info-drawer-node.svelte`, `info-drawer-link.svelte`, the `navigation.svelte` and `toolbox.svelte` drawers (nothing opened them), the three `display-*-property.svelte`, the dialogs `create-new-node-property`, `create-new-node`, `create-new-link` and `modal-settings.ts`, the stores `nodeSize`, `selectedNodeId`, `selectedLinkId`, and their tests (`info-drawer-node`, `s3-property-upload`, two create-new-node cases); F5.1's drawer and S3-upload fixes (decision 21) went with them. The canvas no longer loads the global `.link-line` style, so links show their colour per relationship type and the highlight dimming. `/dashboards` and `/3d` are served only with `PUBLIC_ENABLE_PROTOTYPES=true` (off by default: 404); they are reached by URL, the header links neither (as before). Deviation: the deletions beyond the item's named files are the coordinator's reading of decision 14. Merge request: !31.

### Follow-ups

- **F6.1** (owner's follow-up, 2026-12-07): the CI `check` job runs `npm ci`, `npm run check` and `npm run lint` on `node:23`, as `npm-test` does, instead of only echoing, so a type, Prettier or ESLint error fails the pipeline; README lists both commands. A deliberate type error on a throw-away branch failed the job (svelte-check 1 error, exit code 1; branch deleted). Merge request: !32.
- **F6.2** (owner's follow-up, 2026-12-07): the warnings F5.2 silenced are fixed and their `svelte-ignore` comments removed: the URI combobox names its listbox (`aria-controls`) and highlighted option (`aria-activedescendant`); autofocus became a `focusOnMount` action (focus on open as before, but no longer taken from the canvas panel's type selector when the type changes); the sign-in backdrop is no longer a button and closes on a click outside the dialog or Escape, and the dialog is a labelled modal that keeps the focus inside (Skeleton's `focusTrap`), opens in the username field and gives the focus back on close; the modals take their Cancel label from Skeleton's `parent` prop instead of ignoring it. `npm run check`: 0 warnings (was 6). Merge request: !33.
- **F6.3** (owner's follow-up and decision, 2026-12-07): canvas pins are kept in the browser's `localStorage` (no backend change), one entry per user and workspace (`sindit_canvas_pins:<user>:<workspace>`, shape documented in the README). A full load of the graph restores them, also in a fixed layout, and drops pins of nodes that no longer exist; a partial load keeps the pins of nodes it left out; pin, unpin and moving a pinned node rewrite the entry; a fixed layout applied again after a load leaves pinned nodes at their pins; a sign-out (also an expired session found on page load) removes every user's entries, and a tab signed out elsewhere stores nothing; failing storage counts as no pins. Deviation: Release All has been hidden since eed21b9 (its button is commented out), so `releaseAllPinnedNodes` updates the store and the entry but isn't tested through the UI (coordinator, 2026-12-07). Merge request: !34.
- **F6.4** (owner's follow-up, 2026-12-07): the properties state types the loaded property's fields as optional, as the backend leaves out every field without a value, and its generic, streaming and S3 adders store `''` for a missing description, data type, unit, topic, path, bucket or key; `createPropertyCollectionNode` sends a plain string entry as a reference instead of throwing. Deviation: a loaded generic, streaming or S3 property now takes its description from `propertyDescription` (the backend's field) before `description`, as the database adder already did. Merge request: !35.
- **F7.1** (decision 13 as changed 2026-12-08; X-03): the proxy keeps only the access and refresh token per sign-in (`api_token_<id>`, `refresh_token_<id>`, `maxAge` from the lifetimes), never the password; a 401 leads to one `/token/refresh` and one retry, one refresh at a time per sign-in (requests still carrying a rotated token get the newest pair, state per process), a refused refresh signs out, an unavailable one answers 503/502/504 and keeps the sign-in, sign-out calls `/token/logout`, password-cookie sessions sign in again, and a sign-in outage shows "sign-in service not available". Deviation: write ordering (FE-05) now groups requests by the user named in the access token (read unchecked), or by the sign-in without one, as there is no username cookie; a request whose user the proxy cannot tell (restarted, access cookie gone) is not sent: the proxy only refreshes and answers "Session renewed, please try again", and nothing is resent (decisions 23, 24). Merge request: !38.
- **F7.2** (decision 12 as changed 2026-12-08; X-06; backend B5.5): each tab holds its workspace URI (`src/lib/tab-workspace.ts`; in `sessionStorage` only between leaving and reloading the page, so a copied tab starts at the default) and `authenticatedFetch` sends it as `X-Workspace` (percent-encoded outside printable ASCII); a new tab, or one after a sign-in, takes the default (`GET /ws/get` without the header) and drops answers to requests sent before; a switch sets the tab's workspace and the default for new tabs, other tabs keep theirs. The proxy forwards only that header (printable ASCII, at most 2048 characters, else 400), leaves requests that carry it out of F7.1's per-user ordering around a switch (FE-05), and marks the backend's unknown-workspace 403 (`x-sindit-workspace-refused`); the layout then clears the tab's data, says so and falls back to the default, or reloads the page if the browser's sign-in changed. F3.1's reset and F6.3's pin key use the tab's workspace. Deviation: the switch request itself carries no `X-Workspace` (it names its workspace in the query; a refused tab workspace would otherwise refuse the switch). Merge request: !40.
- **F7.3** (backend B5.4 follow-up, BE-72, 2026-12-09): the right panel's delete already triggered a full reload of the graph, which replaces the node and property stores and the inspector's data with what the backend kept, so the properties and named collections the backend deletes with an asset or collection go and a shared property stays. Added: the deleted node leaves the canvas selection, and a full reload drops from it the nodes the graph no longer holds (a partial reload keeps them). Regression tests on the canvas page with its real right panel and loader. Deviation: the store and canvas tests passed before the change (they fail when the reload after a delete is removed); the selection test failed before it. Merge request: !39.
- **F8.1** (local test 2026-12-10): reproduced in Chromium at 1400 × 900 and 1280 × 800 (first load and after a reload; a 1920 × 1080 window spread the nodes): the force layout's bounds kept room for the tools, inspector, header and footer (280/420/120/180 px), which sit beside the drawing area, not over it, so a drawing area narrower than about 770 px (740 px at 1400) held every node at one x. The bounds are now a 40 px margin plus the node radius within the drawing area, at least 400 px wide and high around its centre (`src/lib/utils/canvas-layout-bounds.ts`); pinned nodes stay unbounded as before. Regression tests on the canvas page at the measured 740 × 677. Merge request: !41.
- **F8.2** (local test 2026-12-10, decision 25): the canvas reads the streaming properties' values every 5 s while it is open and the tab visible, in one request (`/kg/nodes_by_type`, `StreamingProperty`, depth 0, through the proxy with the tab's workspace), and updates them in place in the stores, the tooltip (also while open), the open node panel (unless the user edited the field) and the Data Inspector (nested copies too); values are left out of the redraw snapshot, so no reload, redraw or layout runs and no node moves. Stops on leaving the canvas, a hidden tab, a sign-out (also in another tab); answers of an earlier scope, workspace, load or sign-in are dropped; a failed read is a quiet notice. Code `src/lib/utils/live-values.ts`; README _Live values on the canvas_. Merge request: !42.
- **F8.3** (local test 2026-12-10): a failed create, edit or delete (connection, node, property and collection forms, relationships, dataspace, publish, vault, workspace create and switch) says why: the backend's `detail` when it is text, the fields' messages of a 422 list (`field: message`, at most five), the proxy's own `error` messages (`PROXY_FAILURE_MESSAGES` in `src/lib/errors.ts`, shared with the proxy; any other `error` text shows the status), else `The request failed (<status>)`; never the request URL, the browser's network error text (a fixed message) nor a runtime error's text (`failureText` shows a fixed text). The vault page drops a save failure of an earlier sign-in or workspace. Code `src/apis/sindit-backend/failure.ts`, after F2.3's `NodeExistsError`. Toasts sit above dialogs (`z-[1000]`) and are announced: the toaster keeps a `role="alert"` region for errors and a `role="status"` region for the others mounted, and adds each message to one. Not changed: load (GET) failures. Merge request: !43.
- **F8.4** (local test 2026-12-10): the streaming path is optional in the canvas create and edit forms, with a help text saying it is needed for JSON messages and not for a message that is a plain number. The create request leaves an empty or blank path out (the backend refuses an empty `streamingPath`); the edit form sends a cleared path as `null`, which `POST /kg/node` removes (backend develop 6ece5f2, no backend change). Merge request: !44.
- **F8.5** (local test 2026-12-10): the footer and the About page read `GET /health/ready` (was `/health/live`, always 204) and show three states: healthy (204), backend up but not ready, database unavailable (503), offline (no answer, the proxy's 502/504 or any other status); the root layout's automatic workspace lookup waits until the backend is ready (pages such as `/workspaces` still load on their own). Deviation: the proxy's health checks answer 502 for an unreachable backend and 504 for a slow one (F1.4b gave 503 for both), so a 503 is only the backend's own; they use the status alone (the body is not read) and answer with `Cache-Control: no-store`. Checked, no change needed: a 503 from a data route passes through the proxy without a token renewal or cookie change and `authenticatedFetch` keeps the sign-in (tests added). Merge request: !45.
