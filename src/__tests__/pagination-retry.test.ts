import { describe, it, expect, vi } from 'vitest';
import { fetchWithRetry } from '$lib/pagination';
import { AuthError, StaleResponseError } from '$lib/errors';

// fetchWithRetry gives up at once on a 401 (FE-47) and on an answer for a sign-in or workspace
// that ended: running the request again would send it in the next session.

describe('fetchWithRetry', () => {
	it.each([
		['an AuthError', new AuthError('Authentication required.')],
		['a StaleResponseError', new StaleResponseError('/api/proxy?endpoint=kg/nodes')]
	])('does not retry %s', async (_, error) => {
		const fetchFn = vi.fn().mockRejectedValue(error);
		await expect(fetchWithRetry(fetchFn, 3, 0)).rejects.toBe(error);
		expect(fetchFn).toHaveBeenCalledTimes(1);
	});

	it('retries other failures', async () => {
		const fetchFn = vi.fn().mockRejectedValueOnce(new Error('Bad Gateway')).mockResolvedValue(1);
		await expect(fetchWithRetry(fetchFn, 3, 0)).resolves.toBe(1);
		expect(fetchFn).toHaveBeenCalledTimes(2);
	});
});
