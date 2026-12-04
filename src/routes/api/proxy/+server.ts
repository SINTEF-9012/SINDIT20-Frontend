// This file implements a universal server-side proxy endpoint for the frontend.
// It handles authentication, token generation, token renewal, and proxies all backend API requests (GET/POST).
// Credentials are stored in secure HTTP-only cookies, and the proxy automatically renews tokens as needed.
// All frontend API calls should go through this endpoint for secure, centralized authentication and backend access.

import { json } from '@sveltejs/kit';
import { env as envPublic } from '$env/dynamic/public';
import { resolveProxyTarget, type ProxyTarget } from '$lib/server/proxy-endpoint';

// Workspaces - SINDIT API endpoints
const API_BASE_URL = envPublic.PUBLIC_SINDIT_BACKEND_API;

async function getToken(username: string, password: string) {
    const response = await fetch(`${API_BASE_URL}/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username, password })
    });
    if (!response.ok) throw new Error('Failed to get token');
    const { access_token } = await response.json();
    // Reject a success response without a usable token before any cookie is set
    if (typeof access_token !== 'string' || !access_token) throw new Error('No token received');
    return access_token;
}

async function proxyToBackend({ target, method, token, body }: { target: ProxyTarget, method: string, token: string, body?: any }) {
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
    // Log the path only: query strings and bodies can carry secrets (e.g. /vault/secret).
    console.log(`Proxying ${method} request to: ${url.split('?')[0]}`);
    return fetch(url, options);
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
            const backendRes = await proxyToBackend({ target, method, token: '', body: undefined });
            // Health endpoint returns 204 No Content when healthy
            return new Response(null, { status: backendRes.status });
        } catch (error) {
            return new Response(null, { status: 503 });
        }
    }

    if (target.path === 'openapi.json') {
        try {
            const backendRes = await proxyToBackend({ target, method, token: '', body: undefined });
            const data = await backendRes.json();
            return json(data, { status: backendRes.status });
        } catch (error) {
            return json({ error: 'Failed to fetch openapi.json' }, { status: 503 });
        }
    }

    let token = cookies.get('api_token');
    // Use provided env for username/password if not in cookies
    const username = cookies.get('session_username');
    const password = cookies.get('session_password');
    if (!username || !password) return json({ error: 'Not authenticated' }, { status: 401 });

    let body = undefined;
    if (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') {
        try {
            body = await request.json();
        } catch {
            body = undefined;
        }
    }

    let backendRes = await proxyToBackend({ target, method, token, body });

    if (backendRes.status === 401) {
        // Token expired, renew
        try {
            token = await getToken(username, password);
            cookies.set('api_token', token, { httpOnly: true, secure: true, sameSite: 'strict', path: '/' });
            backendRes = await proxyToBackend({ target, method, token, body });
        } catch {
            return json({ error: 'Session expired, please log in again.' }, { status: 401 });
        }
    }

    const data = await backendRes.json();
    return json(data, { status: backendRes.status });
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
    console.log("GET request to proxy endpoint:", url);
    return handleProxy({ request, cookies, url, method: 'GET' });
}

export async function PUT({ request, cookies, url }) {
    return handleProxy({ request, cookies, url, method: 'PUT' });
}

export async function DELETE({ request, cookies, url }) {
    return handleProxy({ request, cookies, url, method: 'DELETE' });
}

// You can add other HTTP methods similarly if needed.
