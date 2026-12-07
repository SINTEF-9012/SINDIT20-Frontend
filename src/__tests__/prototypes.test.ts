import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { isHttpError } from '@sveltejs/kit';
import { env } from '$env/dynamic/public';

// Decision 14 (FE-44): the /dashboards and /3d prototypes are served only with
// PUBLIC_ENABLE_PROTOTYPES=true (reached by URL; layout-session.test.ts: not linked).

import StoresHarness from './harness/StoresHarness.svelte';
import DashboardsPage from '../routes/dashboards/+page.svelte';
import { load as loadDashboards } from '../routes/dashboards/+layout';
import { load as load3d } from '../routes/3d/+layout';

const prototypeRoutes = [
	['/dashboards', loadDashboards],
	['/3d', load3d]
] as const;

function setFlag(value: string | undefined) {
	const publicEnv = env as Record<string, string | undefined>;
	if (value === undefined) delete publicEnv.PUBLIC_ENABLE_PROTOTYPES;
	else publicEnv.PUBLIC_ENABLE_PROTOTYPES = value;
}

function statusOf(load: () => unknown): number | undefined {
	try {
		load();
		return undefined;
	} catch (e) {
		if (isHttpError(e)) return e.status;
		throw e;
	}
}

afterEach(() => {
	cleanup();
	setFlag(undefined);
});

describe('prototype pages with the flag off (default)', () => {
	for (const value of [undefined, '', 'false', 'TRUE', '1']) {
		it(`answers 404 on both routes when the flag is ${JSON.stringify(value)}`, () => {
			setFlag(value);
			for (const [, load] of prototypeRoutes) expect(statusOf(load)).toBe(404);
		});
	}
});

describe('prototype pages with PUBLIC_ENABLE_PROTOTYPES=true', () => {
	it('serves both routes', () => {
		setFlag('true');
		for (const [, load] of prototypeRoutes) expect(statusOf(load)).toBeUndefined();
	});

	it('renders the dashboards page', () => {
		setFlag('true');
		const { container } = render(StoresHarness, { props: { component: DashboardsPage } });
		expect(container.textContent).toMatch(/dashboard/i);
	});
});
