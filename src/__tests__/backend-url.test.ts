import { describe, it, expect, afterEach } from 'vitest';
import { env } from '$env/dynamic/public';
import { backendUrlIsPublic, publicBackendUrl } from '$lib/backend-url';

// F14.1: in Docker, PUBLIC_SINDIT_BACKEND_API is the backend's name on the Compose network
// (http://sindit:9017), which an EDC connector or a browser can't reach; the public URL setting
// takes its place where the URL is shown or handed to others.

const publicEnv = env as Record<string, string | undefined>;
const saved = { ...publicEnv };

function setEnv(name: string, value: string | undefined) {
	if (value === undefined) delete publicEnv[name];
	else publicEnv[name] = value;
}

afterEach(() => {
	setEnv('PUBLIC_SINDIT_BACKEND_API', saved.PUBLIC_SINDIT_BACKEND_API);
	setEnv('PUBLIC_SINDIT_BACKEND_PUBLIC_URL', saved.PUBLIC_SINDIT_BACKEND_PUBLIC_URL);
});

describe('publicBackendUrl', () => {
	it('is the public URL when it is set', () => {
		setEnv('PUBLIC_SINDIT_BACKEND_API', 'http://sindit:9017');
		setEnv('PUBLIC_SINDIT_BACKEND_PUBLIC_URL', 'https://sindit.example.org');
		expect(publicBackendUrl()).toBe('https://sindit.example.org');
	});

	it('is the API URL when the public URL is not set or blank (unchanged behaviour)', () => {
		setEnv('PUBLIC_SINDIT_BACKEND_API', 'http://192.168.1.222:9017');
		setEnv('PUBLIC_SINDIT_BACKEND_PUBLIC_URL', undefined);
		expect(publicBackendUrl()).toBe('http://192.168.1.222:9017');
		setEnv('PUBLIC_SINDIT_BACKEND_PUBLIC_URL', '  ');
		expect(publicBackendUrl()).toBe('http://192.168.1.222:9017');
	});

	it('is empty when neither is set', () => {
		setEnv('PUBLIC_SINDIT_BACKEND_API', undefined);
		setEnv('PUBLIC_SINDIT_BACKEND_PUBLIC_URL', undefined);
		expect(publicBackendUrl()).toBe('');
	});
});

describe('backendUrlIsPublic (F14.5)', () => {
	it('is true only when the public URL is set and not blank', () => {
		setEnv('PUBLIC_SINDIT_BACKEND_API', 'http://sindit:9017');
		setEnv('PUBLIC_SINDIT_BACKEND_PUBLIC_URL', undefined);
		expect(backendUrlIsPublic()).toBe(false);
		setEnv('PUBLIC_SINDIT_BACKEND_PUBLIC_URL', '  ');
		expect(backendUrlIsPublic()).toBe(false);
		setEnv('PUBLIC_SINDIT_BACKEND_PUBLIC_URL', 'https://sindit.example.org');
		expect(backendUrlIsPublic()).toBe(true);
	});
});
