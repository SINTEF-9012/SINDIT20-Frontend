import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { page } from '$app/stores';
import ErrorPage from '../routes/+error.svelte';
import HomePage from '../routes/+page.svelte';
import DashboardPage from '../routes/dashboards/[dashboard]/+page.svelte';

// F18.5: the error page set the tab's title and no other page set one, so leaving the error
// page in the app kept "404: Page not found" on / and /about. Every page names itself now.

vi.mock('$apis/sindit-backend/connection', () => ({
	getBackendVersion: vi.fn(async () => '2.5.0')
}));

import AboutPage from '../routes/about/+page.svelte';

const pageSources = import.meta.glob('../routes/**/+page.svelte', {
	query: '?raw',
	import: 'default',
	eager: true
}) as Record<string, string>;

function showError() {
	vi.mocked(page.subscribe).mockImplementation((run) => {
		(run as (v: unknown) => void)({ status: 404, error: { message: 'Not found' } });
		return () => {};
	});
	render(ErrorPage);
	expect(document.title).toBe('404: Page not found');
	cleanup();
	vi.mocked(page.subscribe).mockImplementation(() => () => {});
}

afterEach(() => {
	cleanup();
	document.title = '';
});

describe('page titles (F18.5)', () => {
	it('the start page replaces the error page title', () => {
		showError();
		render(HomePage);
		expect(document.title).toBe('SINDIT');
	});

	it('the About page replaces the error page title', () => {
		showError();
		render(AboutPage);
		expect(document.title).toBe('About – SINDIT');
	});

	it("a dashboard's title names it", () => {
		vi.mocked(page.subscribe).mockImplementation((run) => {
			(run as (v: unknown) => void)({ params: { dashboard: 'line-3' } });
			return () => {};
		});
		render(DashboardPage);
		expect(document.title).toBe('line-3 – Dashboards – SINDIT');
		vi.mocked(page.subscribe).mockImplementation(() => () => {});
	});

	it('every page sets a title naming SINDIT', () => {
		const files = Object.keys(pageSources);
		expect(files.length).toBeGreaterThanOrEqual(9);
		const without = files.filter(
			(file) =>
				!/<svelte:head>(?:(?!<\/svelte:head>)[\s\S])*<title>[^<]*SINDIT<\/title>/.test(
					pageSources[file]
				)
		);
		expect(without).toEqual([]);
	});
});
