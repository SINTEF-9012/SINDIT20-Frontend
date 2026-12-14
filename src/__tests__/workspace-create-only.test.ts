import { describe, it, expect, vi, beforeEach } from 'vitest';

// F13.2: creating a workspace is create-only (backend B8.2, `create_only=true` in the query): a
// name the account already uses answers 409 with the backend's `detail`, and nothing is created
// or switched. The client throws WorkspaceExistsError for that answer only; the proxy's own 409s
// (they carry `error`) and the sign-in refusal stay what they were. Selecting a workspace sends
// no option. A 403 (the account refused) is a failure with the backend's reason. The backend is
// mocked.

const api = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));
vi.mock('$lib/api-client', () => api);

import { switchWorkspace } from '$apis/sindit-backend/workspace';
import { WorkspaceExistsError } from '$apis/sindit-backend/create-only';
import {
	ApiError,
	PROXY_FAILURE_MESSAGES,
	SIGN_IN_CHANGED_HEADER,
	SignInChangedError
} from '$lib/errors';

const EXISTS = 'A workspace with this name already exists';
const COLLISION = "This account's username maps to the same workspace graph name as another's.";

const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json', ...headers }
	});

const sentUrl = () => String(api.authenticatedFetch.mock.calls[0][0]);

async function failure(promise: Promise<unknown>): Promise<unknown> {
	try {
		await promise;
	} catch (err) {
		return err;
	}
	throw new Error('expected the switch to fail');
}

beforeEach(() => {
	api.authenticatedFetch
		.mockReset()
		.mockResolvedValue(json({ name: 'line-9', uri: 'http://sindit#line-9' }, 200));
});

describe('switchWorkspace create-only (F13.2)', () => {
	it('sends create_only=true when asked', async () => {
		await expect(switchWorkspace('line 9', { createOnly: true })).resolves.toEqual({
			name: 'line-9',
			uri: 'http://sindit#line-9'
		});
		expect(sentUrl()).toBe(
			'/api/proxy?endpoint=ws/switch?workspace_name=line%209&create_only=true'
		);
	});

	it('sends no create_only for a switch to an existing workspace', async () => {
		await switchWorkspace('http://sindit#line-9');
		expect(sentUrl()).toBe(
			'/api/proxy?endpoint=ws/switch?workspace_name=http%3A%2F%2Fsindit%23line-9'
		);
	});

	it("throws WorkspaceExistsError for the backend's 409", async () => {
		api.authenticatedFetch.mockResolvedValue(json({ detail: EXISTS }, 409));
		const err = await failure(switchWorkspace('line 9', { createOnly: true }));
		expect(err).toBeInstanceOf(WorkspaceExistsError);
		expect((err as ApiError).statusCode).toBe(409);
		expect((err as ApiError).message).toBe(EXISTS);
	});

	it("keeps the proxy's own 409 a plain failure with its message", async () => {
		api.authenticatedFetch.mockResolvedValue(
			json({ error: PROXY_FAILURE_MESSAGES.switchInProgress }, 409)
		);
		const err = await failure(switchWorkspace('line 9', { createOnly: true }));
		expect(err).toBeInstanceOf(ApiError);
		expect(err).not.toBeInstanceOf(WorkspaceExistsError);
		expect((err as ApiError).message).toBe(PROXY_FAILURE_MESSAGES.switchInProgress);
	});

	it('keeps the sign-in refusal a SignInChangedError', async () => {
		api.authenticatedFetch.mockRejectedValue(new SignInChangedError('/api/proxy'));
		await expect(switchWorkspace('line 9', { createOnly: true })).rejects.toBeInstanceOf(
			SignInChangedError
		);
		api.authenticatedFetch.mockResolvedValue(
			json({ detail: EXISTS }, 409, { [SIGN_IN_CHANGED_HEADER]: 'true' })
		);
		const err = await failure(switchWorkspace('line 9', { createOnly: true }));
		expect(err).not.toBeInstanceOf(WorkspaceExistsError);
	});

	it('throws no WorkspaceExistsError for a switch without the option', async () => {
		api.authenticatedFetch.mockResolvedValue(json({ detail: EXISTS }, 409));
		const err = await failure(switchWorkspace('line 9'));
		expect(err).toBeInstanceOf(ApiError);
		expect(err).not.toBeInstanceOf(WorkspaceExistsError);
	});

	it("throws the backend's 403 as a failure with its reason", async () => {
		api.authenticatedFetch.mockResolvedValue(json({ detail: COLLISION }, 403));
		const err = await failure(switchWorkspace('line 9', { createOnly: true }));
		expect(err).toBeInstanceOf(ApiError);
		expect(err).not.toBeInstanceOf(WorkspaceExistsError);
		expect((err as ApiError).statusCode).toBe(403);
		expect((err as ApiError).message).toBe(COLLISION);
	});
});
