import { describe, it, expect, vi, beforeEach } from 'vitest';

// F13.1: a save can be create-only (backend B8.1, `"create_only": true` in the body): a path
// that holds a secret answers 409 with the backend's `detail` and the secret is kept. The client
// throws SecretExistsError for that answer only; the proxy's own 409s (they carry `error`) and
// the sign-in refusal stay what they were. Without the option the body is as before. The backend
// is mocked; the values are made up.

const api = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));
vi.mock('$lib/api-client', () => api);

import { storeSecret } from '$apis/sindit-backend/vault';
import { SecretExistsError } from '$apis/sindit-backend/create-only';
import {
	ApiError,
	PROXY_FAILURE_MESSAGES,
	SIGN_IN_CHANGED_HEADER,
	SignInChangedError
} from '$lib/errors';

const SIGN_IN = '00000000-0000-4000-8000-000000000001';

const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json', ...headers }
	});

const sentBody = () => JSON.parse(api.authenticatedFetch.mock.calls[0][1].body);

async function failure(promise: Promise<unknown>): Promise<unknown> {
	try {
		await promise;
	} catch (err) {
		return err;
	}
	throw new Error('expected the save to fail');
}

beforeEach(() => {
	api.authenticatedFetch.mockReset().mockResolvedValue(json({ result: true }, 200));
});

describe('storeSecret create-only (F13.1)', () => {
	it('sends create_only: true in the body when asked', async () => {
		await expect(
			storeSecret('mqtt/password', 'made-up', SIGN_IN, { createOnly: true })
		).resolves.toEqual({ result: true });
		expect(sentBody()).toEqual({
			secret_path: 'mqtt/password',
			secret_value: 'made-up',
			create_only: true
		});
	});

	it('sends the body as before without the option (a replace)', async () => {
		await storeSecret('mqtt/password', 'made-up', SIGN_IN);
		expect(sentBody()).toEqual({ secret_path: 'mqtt/password', secret_value: 'made-up' });
	});

	it("throws SecretExistsError for the backend's 409", async () => {
		api.authenticatedFetch.mockResolvedValue(
			json({ detail: 'A secret is already stored at this path' }, 409)
		);
		const err = await failure(
			storeSecret('mqtt/password', 'made-up', SIGN_IN, { createOnly: true })
		);
		expect(err).toBeInstanceOf(SecretExistsError);
		expect(err).toBeInstanceOf(ApiError);
		expect((err as ApiError).statusCode).toBe(409);
		expect((err as ApiError).message).toBe('A secret is already stored at this path');
	});

	it("keeps the proxy's own 409 a plain failure with its message", async () => {
		api.authenticatedFetch.mockResolvedValue(
			json({ error: PROXY_FAILURE_MESSAGES.switchInProgress }, 409)
		);
		const err = await failure(
			storeSecret('mqtt/password', 'made-up', SIGN_IN, { createOnly: true })
		);
		expect(err).toBeInstanceOf(ApiError);
		expect(err).not.toBeInstanceOf(SecretExistsError);
		expect((err as ApiError).message).toBe(PROXY_FAILURE_MESSAGES.switchInProgress);
	});

	it('keeps the sign-in refusal a SignInChangedError', async () => {
		api.authenticatedFetch.mockResolvedValue(
			json({ error: 'refused' }, 409, { [SIGN_IN_CHANGED_HEADER]: 'true' })
		);
		const err = await failure(
			storeSecret('mqtt/password', 'made-up', SIGN_IN, { createOnly: true })
		);
		expect(err).toBeInstanceOf(SignInChangedError);
	});

	it('throws no SecretExistsError for a save without the option', async () => {
		api.authenticatedFetch.mockResolvedValue(
			json({ detail: 'A secret is already stored at this path' }, 409)
		);
		const err = await failure(storeSecret('mqtt/password', 'made-up', SIGN_IN));
		expect(err).toBeInstanceOf(ApiError);
		expect(err).not.toBeInstanceOf(SecretExistsError);
	});
});
