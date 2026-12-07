// This file implements a universal server-side proxy endpoint for the frontend.
// It handles authentication, token generation, token renewal, and proxies all backend API requests (GET/POST).
// Credentials are stored in secure HTTP-only cookies, and the proxy automatically renews tokens as needed.
// All frontend API calls should go through this endpoint for secure, centralized authentication and backend access.

import { json, type Cookies } from '@sveltejs/kit';
import { env as envPublic } from '$env/dynamic/public';
import { resolveProxyTarget, type ProxyTarget } from '$lib/server/proxy-endpoint';
import { afterSwitch, runSwitch, runWrite, SwitchInProgress } from '$lib/server/proxy-writes';

// Workspaces - SINDIT API endpoints
const API_BASE_URL = envPublic.PUBLIC_SINDIT_BACKEND_API;

// Upstream time limits, covering the response headers and body (FE-09). A request that
// takes longer gets 504; the page sees an error instead of a request that never ends.
const BACKEND_TIMEOUT_MS = 60_000;
const TOKEN_TIMEOUT_MS = 15_000;
const HEALTH_TIMEOUT_MS = 5_000;
// Time limit for a request body to arrive: a write holds a switch of its user until it has
// finished, so an upload that stalls must not hold it longer than this
const BODY_TIMEOUT_MS = 15_000;

// The request body did not arrive completely (interrupted or too slow): nothing is forwarded.
class BodyNotReceived extends Error {}

// Reads a JSON body. An empty or non-JSON body is passed on as none, as before; a body that
// fails to arrive in time throws BodyNotReceived, and the rest of the upload is not read.
async function readBody(request: Request): Promise<unknown> {
    const reader = request.body?.getReader();
    if (!reader) return undefined;
    const decoder = new TextDecoder();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new BodyNotReceived()), BODY_TIMEOUT_MS);
    });
    expired.catch(() => {});
    let text = '';
    try {
        for (;;) {
            const { done, value } = await Promise.race([reader.read(), expired]);
            if (done) break;
            text += decoder.decode(value, { stream: true });
        }
        text += decoder.decode();
    } catch {
        // Interrupted or too slow: stop reading (and buffering) what is still arriving
        reader.cancel().catch(() => {});
        throw new BodyNotReceived();
    } finally {
        clearTimeout(timer);
    }
    if (!text) return undefined;
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

// Why an upstream call gave no usable answer. Messages to the page are generic and logs
// name the path only, never the query or the error text.
type UpstreamFailure = 'timeout' | 'unreachable' | 'invalid' | 'error';

class UpstreamError extends Error {
    constructor(public readonly kind: UpstreamFailure) {
        super(kind);
    }
}

// The token endpoint rejected the stored credentials: the only renewal failure that ends the session.
class CredentialsRejected extends Error {}

const FAILURE_RESPONSES: Record<UpstreamFailure, { status: number, error: string }> = {
    timeout: { status: 504, error: 'The backend did not respond in time. Please try again.' },
    unreachable: { status: 502, error: 'The backend is not reachable. Please try again.' },
    invalid: { status: 502, error: 'The backend sent an invalid response. Please try again.' },
    error: { status: 502, error: 'The backend could not complete the request. Please try again.' }
};

function failureResponse(kind: UpstreamFailure, method: string, path: string) {
    const { status, error } = FAILURE_RESPONSES[kind];
    console.warn(`Proxy ${method} ${path} failed: ${kind} (${status})`);
    return json({ error }, { status });
}

/**
 * Fetches from the backend and reads the whole body within `timeoutMs`; for a status
 * where `skipBody` is true the body is not needed, so it is dropped unread and the answer
 * depends on the status alone. Throws UpstreamError('timeout' | 'unreachable') instead
 * of a raw fetch error.
 */
async function fetchUpstream(url: string, init: RequestInit, timeoutMs: number, skipBody: (status: number) => boolean = () => false) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(url, { ...init, signal: controller.signal });
        if (skipBody(res.status)) {
            res.body?.cancel().catch(() => {});
            return { status: res.status, ok: res.ok, text: '' };
        }
        const text = await res.text();
        return { status: res.status, ok: res.ok, text };
    } catch {
        throw new UpstreamError(controller.signal.aborted ? 'timeout' : 'unreachable');
    } finally {
        clearTimeout(timer);
    }
}

// The token endpoint's answer to credentials it does not accept.
const isCredentialsRejection = (status: number) => status === 401 || status === 403;

async function getToken(username: string, password: string) {
    const res = await fetchUpstream(`${API_BASE_URL}/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username, password })
    }, TOKEN_TIMEOUT_MS, isCredentialsRejection);
    if (isCredentialsRejection(res.status)) throw new CredentialsRejected('Credentials rejected');
    if (!res.ok) throw new UpstreamError('error');
    let access_token: unknown;
    try {
        ({ access_token } = JSON.parse(res.text));
    } catch {
        throw new UpstreamError('invalid');
    }
    // Reject a success response without a usable token before any cookie is set
    if (typeof access_token !== 'string' || !access_token) throw new UpstreamError('invalid');
    return access_token;
}

async function proxyToBackend({ target, method, token, body, timeoutMs = BACKEND_TIMEOUT_MS, withSession = false }: { target: ProxyTarget, method: string, token: string, body?: any, timeoutMs?: number, withSession?: boolean }) {
    // The path is checked by resolveProxyTarget; the query goes on as the page encoded it,
    // so values (e.g. node URIs with '?' or '&') reach the backend unchanged.
    let url = `${API_BASE_URL}/${target.path}`;
    if (target.query) url += `?${target.query}`;
    const options: RequestInit = {
        method,
        headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
        }
    };
    if (body) options.body = JSON.stringify(body);
    // Log the path only: query strings and bodies can carry secrets (e.g. /vault/secret),
    // usernames, node URIs and search terms (FE-45).
    console.log(`Proxying ${method} request to: ${API_BASE_URL}/${target.path}`);
    // With a session, a 401 leads to a token renewal (or a failure) and its body is never used.
    return fetchUpstream(url, options, timeoutMs, (status) => withSession && status === 401);
}

// Passes the backend's JSON answer (or an empty 204/205/304) to the page with its status;
// anything else is not something the pages can read, so it becomes a 502 (FE-09).
function toPageResponse(res: { status: number, text: string }, method: string, path: string) {
    if (res.status === 204 || res.status === 205 || res.status === 304) {
        return new Response(null, { status: res.status });
    }
    let data: unknown;
    try {
        data = JSON.parse(res.text);
    } catch {
        return failureResponse('invalid', method, path);
    }
    return json(data, { status: res.status });
}

async function handleProxy({ request, cookies, url, method }: { request: Request, cookies: any, url: URL, method: string }) {
    // Only known backend paths and methods are forwarded (see $lib/server/proxy-endpoint).
    // The check uses the incoming method: SvelteKit also runs GET for HEAD requests.
    const target = resolveProxyTarget(url, request.method);
    if ('error' in target) return json({ error: target.error }, { status: target.status });

    // Health checks don't require authentication (only these two paths: the resolver
    // rejects anything else under health/)
    if (target.path === 'health/live' || target.path === 'health/ready') {
        try {
            const backendRes = await proxyToBackend({ target, method, token: '', body: undefined, timeoutMs: HEALTH_TIMEOUT_MS });
            // Health endpoint returns 204 No Content when healthy
            return new Response(null, { status: backendRes.status });
        } catch {
            return new Response(null, { status: 503 });
        }
    }

    try {
        if (target.path === 'openapi.json') {
            const backendRes = await proxyToBackend({ target, method, token: '', body: undefined });
            return toPageResponse(backendRes, method, target.path);
        }

        const token = cookies.get('api_token');
        // Use provided env for username/password if not in cookies
        const username = cookies.get('session_username');
        const password = cookies.get('session_password');
        if (!username || !password) return json({ error: 'Not authenticated' }, { status: 401 });

        const forward = async () => {
            let body = undefined;
            if (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') {
                body = await readBody(request);
            }
            return forwardWithRenewal(target, method, token, body, username, password, cookies);
        };
        // The user's requests are ordered around a switch of the active workspace (FE-05,
        // see $lib/server/proxy-writes): a switch waits for the user's writes, reads wait for
        // a switch in progress, a write arriving during one is refused; a write counts from
        // its arrival
        if (target.path === 'ws/switch') return await runSwitch(username, forward);
        if (method !== 'GET') return await runWrite(username, forward);
        await afterSwitch(username);
        return await forward();
    } catch (e) {
        if (e instanceof UpstreamError) return failureResponse(e.kind, method, target.path);
        if (e instanceof SwitchInProgress) {
            return json({ error: 'A workspace switch is in progress. Reload the page and try again.' }, { status: 409 });
        }
        if (e instanceof BodyNotReceived) {
            return json({ error: 'The request did not arrive completely. Please try again.' }, { status: 400 });
        }
        throw e;
    }
}

// Sends the request; on a 401 renews the token from the stored credentials and sends it once more
async function forwardWithRenewal(target: ProxyTarget, method: string, token: string, body: unknown, username: string, password: string, cookies: Pick<Cookies, 'set'>) {
    let backendRes = await proxyToBackend({ target, method, token, body, withSession: true });

    if (backendRes.status === 401) {
        // Token expired, renew. Only a rejection of the stored credentials ends the
        // session; a slow or failing token endpoint gives 502/504 and the page keeps
        // its session (FE-10).
        try {
            token = await getToken(username, password);
        } catch (e) {
            if (e instanceof CredentialsRejected) {
                return json({ error: 'Session expired, please log in again.' }, { status: 401 });
            }
            throw e;
        }
        // The new token is kept even if the retry below fails: it was issued for the
        // stored credentials, and the next request can use it without renewing again.
        cookies.set('api_token', token, { httpOnly: true, secure: true, sameSite: 'strict', path: '/' });
        backendRes = await proxyToBackend({ target, method, token, body, withSession: true });
        // The token service has just accepted the credentials, so a second 401 means the
        // backend cannot check tokens right now, not that the session ended: no retry,
        // and the page keeps its session.
        if (backendRes.status === 401) return failureResponse('error', method, target.path);
    }

    return toPageResponse(backendRes, method, target.path);
}

// Add a login endpoint for storing username/password in session cookies and generating a token
export async function POST({ request, cookies, url }) {
    if (url.searchParams.get('endpoint') === 'login') {
        // Handle login: store username and password in secure cookies
        const { username, password } = await request.json();
        if (!username || !password) {
            return json({ error: 'Username and password required' }, { status: 400 });
        }
        // Try to get a token to verify credentials
        try {
            const token = await getToken(username, password);
            cookies.set('session_username', username, { httpOnly: true, secure: true, sameSite: 'strict', path: '/' });
            cookies.set('session_password', password, { httpOnly: true, secure: true, sameSite: 'strict', path: '/' });
            cookies.set('api_token', token, { httpOnly: true, secure: true, sameSite: 'strict', path: '/' });
            // The HTTP-only cookie is the only copy of the token: page scripts never see it.
            return json({ success: true });
        } catch (e) {
            return json({ error: 'Invalid username or password' }, { status: 401 });
        }
    }
    if (url.searchParams.get('endpoint') === 'logout') {
        // Clear all auth/session cookies
        cookies.set('session_username', '', { httpOnly: true, secure: true, sameSite: 'strict', path: '/', maxAge: 0 });
        cookies.set('session_password', '', { httpOnly: true, secure: true, sameSite: 'strict', path: '/', maxAge: 0 });
        cookies.set('api_token', '', { httpOnly: true, secure: true, sameSite: 'strict', path: '/', maxAge: 0 });
        return json({ success: true });
    }
    return handleProxy({ request, cookies, url, method: 'POST' });
}

export async function GET({ request, cookies, url }) {
    return handleProxy({ request, cookies, url, method: 'GET' });
}

export async function PUT({ request, cookies, url }) {
    return handleProxy({ request, cookies, url, method: 'PUT' });
}

export async function DELETE({ request, cookies, url }) {
    return handleProxy({ request, cookies, url, method: 'DELETE' });
}

// You can add other HTTP methods similarly if needed.
