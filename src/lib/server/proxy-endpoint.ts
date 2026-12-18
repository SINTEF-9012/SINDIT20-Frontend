// Which backend paths the proxy (src/routes/api/proxy/+server.ts) may reach, and how
// it reads the endpoint from the request without changing the endpoint's own query.
//
// The allowlist follows what the API clients in src/apis/sindit-backend/ and the auth
// state (src/lib/components/states/auth.svelte.ts) call; the backend routes live in
// the backend's src/sindit/api/*_endpoints.py. A new backend call from the frontend
// needs its prefix and method here.

/** Reached without a session (the proxy sends no token); exact paths, GET only. */
const PUBLIC_PATHS = new Set(['health/live', 'health/ready', 'openapi.json']);

/** Reached with a session: a path is allowed if it equals an entry or starts with `<entry>/`. */
const ALLOWED: Record<string, readonly string[]> = {
	GET: ['kg', 'dataspace', 'vault', 'ws', 'metamodel', 'users/me', 'connections/refresh/status'],
	POST: ['kg', 'dataspace', 'vault', 'ws', 'connection', 'connections'],
	DELETE: ['kg', 'dataspace']
};

/** Reached with a session, these exact paths only (no paths below them). */
const EXACT: Record<string, ReadonlySet<string>> = {
	// Deletes a secret of the caller's own vault; the path goes in the body (F9.4, backend B6.13).
	// Deletes one of the caller's workspaces, named in the body (F17.4, backend B10.1)
	DELETE: new Set(['vault/secret', 'ws/workspace'])
};

// Plain path segments only: no '.', '..', empty segments, '%', ':', '\', '?', '#' or spaces.
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

export type ProxyTarget = {
	/** Backend path without a leading slash, e.g. `kg/node`. */
	path: string;
	/** Query string for the backend, as the page sent it (still encoded), without `?`. */
	query: string;
};

export type ProxyTargetError = { status: 400 | 403; error: string };

function decodeFormComponent(raw: string): string {
	return decodeURIComponent(raw.replace(/\+/g, ' '));
}

/**
 * Reads the backend target from the proxy request URL.
 *
 * Clients put the backend path in `endpoint`, sometimes followed by the first backend
 * query parameter (`endpoint=kg/node?node_uri=<encoded>&depth=1`); every other proxy
 * parameter is a backend query parameter. The query string is split on the raw `&`
 * and `?` only, so values stay exactly as the page encoded them: a node URI holding
 * `?` or `&` reaches the backend unchanged. Only the path is decoded, to check it.
 */
export function resolveProxyTarget(url: URL, method: string): ProxyTarget | ProxyTargetError {
	const pairs = url.search.replace(/^\?/, '').split('&').filter(Boolean);
	let rawEndpoint: string | undefined;
	const query: string[] = [];
	for (const pair of pairs) {
		const eq = pair.indexOf('=');
		const rawKey = eq === -1 ? pair : pair.slice(0, eq);
		let key: string;
		try {
			key = decodeFormComponent(rawKey);
		} catch {
			return { status: 400, error: 'Invalid query string' };
		}
		if (key === 'endpoint') {
			// The first one counts, as with URLSearchParams.get(); later ones are dropped.
			if (rawEndpoint === undefined) rawEndpoint = eq === -1 ? '' : pair.slice(eq + 1);
			continue;
		}
		query.push(pair);
	}
	if (!rawEndpoint) return { status: 400, error: 'No endpoint specified' };

	const qIdx = rawEndpoint.indexOf('?');
	const rawPath = qIdx === -1 ? rawEndpoint : rawEndpoint.slice(0, qIdx);
	const endpointQuery = qIdx === -1 ? '' : rawEndpoint.slice(qIdx + 1);

	let path: string;
	try {
		path = decodeFormComponent(rawPath);
	} catch {
		return { status: 400, error: 'Invalid endpoint' };
	}
	if (path.startsWith('/')) path = path.slice(1);
	const segments = path.split('/');
	if (!segments.every((s) => SEGMENT.test(s))) {
		return { status: 400, error: 'Invalid endpoint' };
	}

	const backendQuery = [endpointQuery, ...query].filter(Boolean).join('&');
	if (PUBLIC_PATHS.has(path)) {
		if (method !== 'GET') return { status: 403, error: 'Endpoint not allowed' };
		return { path, query: backendQuery };
	}
	const prefixes = ALLOWED[method] ?? [];
	const exact = EXACT[method]?.has(path) ?? false;
	if (!exact && !prefixes.some((p) => path === p || path.startsWith(`${p}/`))) {
		return { status: 403, error: 'Endpoint not allowed' };
	}
	return { path, query: backendQuery };
}
