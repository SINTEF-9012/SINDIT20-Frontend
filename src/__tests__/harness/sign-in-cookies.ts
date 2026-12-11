import { randomUUID } from 'node:crypto';

// Test tokens shaped like the backend's JWTs, so the proxy can read the user they name; they
// carry no signature and are not valid anywhere.
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

export const testAccessToken = (user: string, n = 1) =>
	`${part({ alg: 'none' })}.${part({ sub: user })}.test-access-${n}`;

export const testRefreshToken = (user: string, n = 1) => `test-refresh-${user}-${n}`;

/** The cookies of a sign-in through the proxy: its id and its own token cookies. */
export function signInCookies(
	user = 'alice',
	{
		access = testAccessToken(user),
		refresh = testRefreshToken(user)
	}: { access?: string | null; refresh?: string | null } = {}
): Record<string, string> {
	const id = randomUUID();
	const cookies: Record<string, string> = { session_id: id };
	if (access) cookies[`api_token_${id}`] = access;
	if (refresh) cookies[`refresh_token_${id}`] = refresh;
	return cookies;
}
