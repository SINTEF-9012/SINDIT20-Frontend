# Replace stored passwords with refresh tokens

Status: done. Chosen by the owner on 2026-12-08 (fix plan decision 13, changed from "keep
the password cookie for now"). Backend: sindit B5.6 (`develop` 6ece5f2). Frontend: fix plan
step F7.1; see _Built_ below. Frontend step 5 was done earlier, in fix plan step F1.2.
Repositories: `sindit-frontend` (most of the work) and `sindit` (backend)

## Built (2026-12-09)

Backend (sindit B5.6, see its docs/api.md, _Refresh tokens_): `/token` also answers
`refresh_token`, `expires_in` and `refresh_expires_in`; `POST /token/refresh` and
`POST /token/logout` take `{"refresh_token": "..."}`. A refresh spends the token sent, and
**a spent token sent again ends the whole sign-in** (backend decision 34). Without its token
file the backend answers `/token` without a refresh token.

Frontend proxy (`src/routes/api/proxy/+server.ts`, `src/lib/server/proxy-refresh.ts`):

- Sign-in calls `/token` once and stores `api_token_<id>` and `refresh_token_<id>`
  (`httpOnly`, `secure`, `sameSite: strict`) beside the sign-in id `session_id` of F3.2.
  The refresh token cookie's `maxAge` is `refresh_expires_in`; the access token cookie lasts
  as long (it names the user, see below; an expired access token is refused by the backend
  and refreshed), or `expires_in` without a refresh token. A pair given out again later gets
  what is left of these lifetimes. No password or username cookie. A refused password answers 401; a token service that is down answers 503 (502 or
  504 for other failures) with "The sign-in service is not available", and the sign-in
  dialog shows that instead of "Invalid username or password" (also with Keycloak).
- A backend 401 (or a request whose access token cookie has expired) leads to one
  `/token/refresh` and one retry. **One refresh at a time per sign-in:** requests that need
  new tokens while a refresh of their refresh token runs wait for it and use its result
  (a request of the same sign-in id with a refresh token the proxy does not know as the
  sign-in's shares nothing with it); a request that still
  carries a refresh token the proxy has spent (sent before the new cookies arrived, or the
  answer with them never reached the browser) uses the newest pair instead, and refreshes
  with the newest refresh token if that pair's access token is refused too. The state is in
  the server process: per sign-in, from its sign-in, the user, the newest pair until its
  refresh token expires, and the SHA-256 hash of each spent token with that token's own
  expiry (a spent token is never sent again, and gets the newest pair only until it would
  have expired; one issued before a restart of the proxy, whose expiry the proxy never saw,
  gets none; a request with it then answers 409 with `x-sindit-sign-in-ended`, which the page drops,
  and the sign-in's cookies stay); a refresh token is sent by one request at a time, also one the proxy does
  not know as the sign-in's (it shares nothing with the sign-in's tokens). A sign-out or a
  new sign-in forgets the sign-in at once. So one frontend process must serve a sign-in.
- Refresh refused (401; also 400, 403, 422): the sign-in's token cookies are removed and the
  page gets 401 (sign-in page). Refresh answering 503: 503; other 5xx, an invalid answer or
  no answer: 502 (also a refresh answer without a new refresh token); too slow: 504. The
  cookies stay (FE-10).
- A sign-in without a refresh token is signed out (401, cookies removed) when its access
  token is refused.
- F3.2 is kept: a refresh whose sign-in ended while it ran stores nothing and answers 409
  with `x-sindit-sign-in-ended` (as does a request sent with a newer pair whose sign-in
  ended meanwhile); its new refresh token is ended at the backend.
- Sign-out calls `/token/logout` with the sign-in's newest refresh token, also when the
  browser still has a spent one whose expiry the proxy never saw (it missed a renewal's answer
  after a restart); that newest token goes only to the backend (a failure there is
  logged and the sign-out goes on), then removes the token cookies. `session_id` stays: the
  answer may reach the browser after a new sign-in there, whose id it must not remove;
  without tokens it signs nobody in. A new sign-in over an earlier one in the same browser
  ends the earlier one (its newest refresh token) at the backend too.
- Sessions from before (a `session_password` or `session_username` cookie) answer 401 and
  their cookies are removed: users sign in once again.
- Requests that use the default workspace (no `X-Workspace`, see docs/usage.md, _Workspace of a
  tab_) are still ordered per user around a workspace switch (FE-05): by the user the
  proxy process noted at sign-in (the access token's `preferred_username`, else `sub`, else
  the username), else by the one the access token names (read without checking it; the
  backend checks it), so the access token cookie lives as long as the refresh token; without
  either (a proxy restarted and the cookie evicted) the proxy does not send the request: it
  only refreshes, sets the new token cookies once the refresh has answered and while the
  sign-in is active, and answers 503 with `x-sindit-tokens-renewed`. The request has failed:
  the page shows "Session renewed, please try again" and sends nothing again, as the
  workspace or account may have changed meanwhile (decision 24). A 401 to the first use of
  that new access token is a backend failure (502, the pair is kept), not a reason to rotate
  again; a token that is not a JWT groups the request by its sign-in id.
- Tokens are sent in JSON bodies only; logs name paths and failure kinds, never tokens.

Known limits: a refresh that times out may have been spent by the backend; the next refresh
then sends a spent token and the backend ends the sign-in (the user signs in again). Several
frontend processes serving one sign-in can do the same.

The sections below are the design as written before F7.1 (2026-11-24): they describe the
password cookie as it was then.

## Problem

At sign-in, the SvelteKit server proxy keeps the user's **plain-text password** in a
browser cookie so it can log in again when the backend token expires.

- Login stores three cookies: `session_username`, `session_password` and `api_token`
  (`src/routes/api/proxy/+server.ts`, `POST` handler for `endpoint=login`).
- On every proxied request the proxy reads `session_username` and `session_password`
  (`handleProxy`). If the backend answers 401, it calls `getToken(username, password)`
  again and stores the new `api_token`.
- Logout clears the three cookies.
- Since fix plan step F3.2 (FE-11), each sign-in also gets a random id (`session_id`), and
  its token is stored in `api_token_<id>` (sessions from before keep `api_token`). A
  renewal can only write its own sign-in's token cookie; one whose sign-in ended while it
  ran (sign-out, or another sign-in in the same browser) stores nothing and answers 409
  with `x-sindit-sign-in-ended`, which the page drops without signing out. Token cookies of
  other sign-ins are removed. The sign-in id stays useful when refresh tokens replace the
  password cookie.

The cookies are `httpOnly`, `secure` and `sameSite: strict`, which blocks page scripts,
plain HTTP and cross-site requests. The remaining risks:

- The password sits in plain text in the browser's cookie store. Anyone with access to
  that browser (shared computer, developer tools, a copied profile) can read it.
- It is sent to the frontend server with every request, so any logging of request
  headers there would capture it.
- The cookies have no `maxAge`. They last for the browser session, and browsers that
  restore sessions keep them much longer.

Related, fixed (fix plan step F1.2, issue FE-07): the sign-in code used to return the
access token to the browser and store it in `localStorage` (`sindit_auth_user` in
`src/lib/components/states/auth.svelte.ts`), where any script on the page could read it.
The login endpoint now returns only `{ success: true }`, and `localStorage` holds only the
profile (username, full name, email); the `httpOnly` `api_token` cookie is the only copy of
the token. The password cookie described above is unchanged.
Since F10.2b the login answer also names the sign-in's id (`{ success: true, signIn: <id> }`,
the `session_id` of the answer's cookies), and the proxy adds it to `users/me` answers
(`x-sindit-sign-in`). The page stores it with the profile and sends it with every request
(`x-sindit-sign-in` request header); the proxy forwards a write (any method but GET; vault
writes since F10.2b, the others since F11.1) or a vault read (F11.1) only when it is the
request's own `session_id`, and otherwise answers 409 with `x-sindit-sign-in-changed` before
any token is used or renewed, without calling the backend; in a signed-out browser (no
`session_id`, or one without its token cookies, as a sign-out leaves it) a request that names no
id, or the ended sign-in's own, gets 401 instead, as before F11.1 (F11.8). A 401 to a tab that
names no sign-in only takes it to the start page: it removes no stored profile or pins and sends
no logout, as the browser may hold another tab's new sign-in by then. Login, logout, the
public paths and other reads don't need it. The id is no token: it signs nobody in. A tab restored on page load takes
the id with the profile, and other open tabs compare the stored profile's id with their own to
notice another tab's sign-in or sign-out and load the page again (F10.5; docs/usage.md _Sign-in_,
_Other tabs_).
The proxy also names the id in `ws/get` answers, which a restored tab checks its session with; a
session of another sign-in than the profile's signs the browser out, with a logout that names the
sign-in to end (`x-sindit-sign-in`): the proxy ends it only if it is the request's own
`session_id`, else answers `{ success: true, ended: false }` (owner decision D1, docs/usage.md _Sign-in_,
_A session no tab shows_).
A profile stored before the id or the sign-in marker (no `signIn` or `marker`) can't be checked
that way and counts as signed out: the tab removes it, ends its session with a logout (naming the
profile's id if it has one, otherwise by the cookies alone) and asks for a new sign-in (F11.5,
docs/usage.md _Sign-in_, _Upgrading_).

## Why it is not a quick fix

The proxy needs some way to get a new access token without the password. The backend's
`POST /token` only returns a short-lived access token:

- Keycloak mode (`sindit/src/sindit/authentication/keycloak.py`): `create_access_token`
  calls `keycloak_openid.token(username, password)`. Keycloak's response includes
  `refresh_token`, `expires_in` and `refresh_expires_in`, but only `access_token` is
  passed on.
- In-memory mode (`sindit/src/sindit/authentication/in_memory.py`): issues a JWT valid for
  30 minutes (`ACCESS_TOKEN_EXPIRE_MINUTES`). It has no refresh concept.

So the backend has to expose refresh tokens, and the proxy has to use them.

## Proposed design

Use the password only once, at sign-in. Afterwards, keep only tokens.

### Backend (`sindit`)

1. Extend the `Token` model (`authentication/models.py`) with optional fields:
   `refresh_token`, `expires_in`, `refresh_expires_in`. Optional, so existing clients
   that read only `access_token` keep working.
2. Keycloak mode: return those fields from Keycloak's token response in
   `create_access_token`.
3. Add `POST /token/refresh` taking `{"refresh_token": "..."}` in the JSON body (not the
   URL; see the vault fix). Keycloak mode calls `keycloak_openid.refresh_token(...)` and
   returns a new `Token`. Return 401 if the refresh token is expired or revoked.
4. Add `POST /token/logout` taking the refresh token, calling
   `keycloak_openid.logout(refresh_token)` so the Keycloak session ends server-side.
5. In-memory mode: either issue a separate long-lived refresh JWT (with a claim such as
   `"typ": "refresh"`, which `verify_token` must reject as an access token), or document
   that in-memory mode is development-only and keep its current behaviour there.
6. Never put tokens in URLs or log messages: send them only in JSON bodies or headers,
   because the access log records full URLs.

### Frontend proxy (`sindit-frontend`)

1. Login (`endpoint=login`): call `/token` with the password, then store only
   `api_token` and `refresh_token` in `httpOnly`, `secure`, `sameSite: strict` cookies.
   Do not store the password. Set `maxAge` from `expires_in` and `refresh_expires_in`.
2. On a backend 401: call `/token/refresh` with the refresh-token cookie, store the new
   pair, and retry the request once. If `/token/refresh` rejects the refresh token
   (401), clear the cookies and return 401, so the UI shows the sign-in page. If it is
   unreachable, too slow or answers 5xx, keep the cookies and return 502/504: the user
   stays signed in and can retry (fix plan FE-10; the current password-cookie flow does
   the same since F1.4b).
3. Logout: call `/token/logout`, then clear the cookies.
4. Remove `session_username` and `session_password` everywhere, including `getToken`
   usage in `handleProxy`.
5. Done (fix plan step F1.2): stop returning `access_token` to the browser from the login
   endpoint, and stop storing it in `localStorage`. Keep only non-secret profile data
   there (username, full name, email).
6. Migration: on first request after deploy, an old session has
   `session_password` but no `refresh_token`. Treat that as signed out: clear the old
   cookies and return 401. Users sign in again once.

### Keycloak

- Check the realm's token lifetimes (Realm settings › Sessions/Tokens): SSO session idle
  and max, and the access-token lifespan. These set how long a user stays signed in.
- Consider enabling refresh-token rotation (revoke refresh token on use), so a stolen
  refresh token stops working once the real client refreshes.

## Files to change

| Repository      | File                                                  | Change                                                   |
| --------------- | ----------------------------------------------------- | -------------------------------------------------------- |
| sindit          | `src/sindit/authentication/models.py`                 | Optional refresh fields on `Token`                       |
| sindit          | `src/sindit/authentication/authentication_service.py` | `refresh_access_token`, `logout` on the interface        |
| sindit          | `src/sindit/authentication/keycloak.py`               | Pass refresh token through; implement refresh and logout |
| sindit          | `src/sindit/authentication/in_memory.py`              | Refresh JWT, or mark as dev-only                         |
| sindit          | `src/sindit/api/authentication_endpoints.py`          | `POST /token/refresh`, `POST /token/logout`              |
| sindit-frontend | `src/routes/api/proxy/+server.ts`                     | Token-only cookies, refresh-on-401, logout call          |
| sindit-frontend | `src/lib/components/states/auth.svelte.ts`            | Drop the token from `localStorage` (done, F1.2)          |
| sindit-frontend | `src/lib/api-client.ts`                               | Same cleanup                                             |

## Testing

- Sign in, then check the browser's cookies: no `session_password`; only `api_token` and
  `refresh_token`, both `HttpOnly`.
- Shorten the access-token lifespan in Keycloak (e.g. 1 minute), wait, and use the app:
  requests keep working, and the proxy log shows one refresh.
- Revoke the session in the Keycloak admin console: the next request ends at the sign-in
  page.
- Logout, then reuse the old refresh token against `/token/refresh`: expect 401.
- Other API clients that call `/token` and read only `access_token` (e.g. the Quasar
  backend) still work.

## Deploy order

Backend first (the new fields and endpoints are additive), then the frontend. Users with
an old session are asked to sign in once.
