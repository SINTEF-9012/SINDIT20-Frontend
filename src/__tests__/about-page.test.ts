import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, waitFor } from '@testing-library/svelte';
import { env } from '$env/dynamic/public';

// F14.5: in the backend's Compose setup PUBLIC_SINDIT_BACKEND_API is the internal
// http://sindit:9017, which no browser opens; the About page links the backend's URL only when
// PUBLIC_SINDIT_BACKEND_PUBLIC_URL is set, and shows the API URL as text otherwise.

vi.mock('$apis/sindit-backend/connection', () => ({
	getBackendVersion: vi.fn(async () => '2.3.0')
}));

import AboutPage from '../routes/about/+page.svelte';

const publicEnv = env as Record<string, string | undefined>;
const saved = { ...publicEnv };

function setEnv(name: string, value: string | undefined) {
	if (value === undefined) delete publicEnv[name];
	else publicEnv[name] = value;
}

afterEach(() => {
	cleanup();
	setEnv('PUBLIC_SINDIT_BACKEND_API', saved.PUBLIC_SINDIT_BACKEND_API);
	setEnv('PUBLIC_SINDIT_BACKEND_PUBLIC_URL', saved.PUBLIC_SINDIT_BACKEND_PUBLIC_URL);
});

/** The Backend card: its heading, status, URL and version. */
function backendCard(container: HTMLElement): HTMLElement {
	const heading = [...container.querySelectorAll('p')].find(
		(p) => p.textContent?.trim() === 'Backend'
	);
	return heading!.closest<HTMLElement>('.rounded-2xl')!;
}

const linksTo = (container: HTMLElement, url: string) =>
	[...container.querySelectorAll('a')].filter((a) => a.getAttribute('href') === url);

describe('About page backend URL (F14.5)', () => {
	it('shows the internal API URL as text, not as a link, without a public URL', () => {
		setEnv('PUBLIC_SINDIT_BACKEND_API', 'http://sindit:9017');
		setEnv('PUBLIC_SINDIT_BACKEND_PUBLIC_URL', undefined);
		const { container } = render(AboutPage);
		expect(linksTo(container, 'http://sindit:9017')).toHaveLength(0);
		expect(container.textContent).toContain('http://sindit:9017');
	});

	it('treats a blank public URL as not set', () => {
		setEnv('PUBLIC_SINDIT_BACKEND_API', 'http://sindit:9017');
		setEnv('PUBLIC_SINDIT_BACKEND_PUBLIC_URL', '  ');
		const { container } = render(AboutPage);
		expect(linksTo(container, 'http://sindit:9017')).toHaveLength(0);
		expect(container.textContent).toContain('http://sindit:9017');
	});

	it('links the public URL when it is set', () => {
		setEnv('PUBLIC_SINDIT_BACKEND_API', 'http://sindit:9017');
		setEnv('PUBLIC_SINDIT_BACKEND_PUBLIC_URL', 'https://sindit.example.org');
		const { container } = render(AboutPage);
		const [link] = linksTo(container, 'https://sindit.example.org');
		expect(link?.textContent).toBe('https://sindit.example.org');
		expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
		expect(container.textContent).not.toContain('http://sindit:9017');
	});

	it('shows no backend URL when neither is set', async () => {
		setEnv('PUBLIC_SINDIT_BACKEND_API', undefined);
		setEnv('PUBLIC_SINDIT_BACKEND_PUBLIC_URL', undefined);
		const { container } = render(AboutPage);
		const card = backendCard(container);
		await waitFor(() => expect(card.textContent).toContain('v2.3.0'));
		expect(card.querySelector('a')).toBeNull();
		expect(card.textContent!.replace(/\s+/g, ' ').trim()).toBe('Backend Offline v2.3.0');
	});
});
