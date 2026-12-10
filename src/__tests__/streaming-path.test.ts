import { describe, it, expect, vi, beforeEach } from 'vitest';

// F8.4: a streaming property's path is optional. A message that is a plain number is the
// property's value whatever the path, and the backend refuses an empty streamingPath (422), so
// the create request leaves an empty path out. The backend is mocked; the values are made up.

const api = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));
vi.mock('$lib/api-client', () => api);

import { createStreamingPropertyNode } from '$apis/sindit-backend/kg';

const property = (streamingPath: string) => ({
	id: 'ws/temperature',
	nodeType: 'StreamingProperty' as const,
	propertyName: 'Temperature',
	description: '',
	propertyConnection: { uri: 'ws/mqtt' },
	streamingTopic: 'sensors/temperature',
	streamingPath
});

async function sent(streamingPath: string) {
	await createStreamingPropertyNode(property(streamingPath));
	expect(api.authenticatedFetch).toHaveBeenCalledTimes(1);
	const [url, init] = api.authenticatedFetch.mock.calls[0];
	expect(String(url)).toContain('streaming_property');
	return JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>;
}

beforeEach(() => {
	api.authenticatedFetch.mockReset().mockResolvedValue(
		new Response(JSON.stringify({ result: true }), {
			status: 200,
			headers: { 'Content-Type': 'application/json' }
		})
	);
});

describe('streaming property path (F8.4)', () => {
	it('creates a property without a path without streamingPath', async () => {
		const body = await sent('');
		expect(body).not.toHaveProperty('streamingPath');
		expect(body.streamingTopic).toBe('sensors/temperature');
	});

	it('leaves a blank path out too', async () => {
		expect(await sent('   ')).not.toHaveProperty('streamingPath');
	});

	it('sends a path that is given', async () => {
		expect(await sent('sensor/readings/0/value')).toHaveProperty(
			'streamingPath',
			'sensor/readings/0/value'
		);
	});
});
