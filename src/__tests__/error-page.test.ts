import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { page } from '$app/stores';
import ErrorPage from '../routes/+error.svelte';

// A styled error page inside the app's layout (F18.3): /dashboards with the prototypes off and
// unknown paths showed SvelteKit's unstyled default ("404 / Not found" in the corner).

type PageValue = { status: number; error: { message: string } | null };
function showWith(value: PageValue) {
	vi.mocked(page.subscribe).mockImplementation((run) => {
		(run as (v: PageValue) => void)(value);
		return () => {};
	});
	return render(ErrorPage);
}

afterEach(() => {
	cleanup();
	vi.mocked(page.subscribe).mockImplementation(() => () => {});
	vi.unstubAllGlobals();
});

describe('the error page (F18.3)', () => {
	it('shows a 404 with a message and a link to the start page, and calls nothing', () => {
		const fetchSpy = vi.fn();
		vi.stubGlobal('fetch', fetchSpy);
		const { getByText, getByRole } = showWith({ status: 404, error: { message: 'Not found' } });
		expect(getByText('404')).toBeTruthy();
		expect(getByRole('heading', { name: 'Page not found' })).toBeTruthy();
		expect(getByText(/doesn't exist or isn't available/)).toBeTruthy();
		expect(getByRole('link', { name: 'Go to the start page' }).getAttribute('href')).toBe('/');
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(document.title).toBe('404: Page not found');
	});

	it("shows another status with SvelteKit's message", () => {
		const { getByText, getByRole } = showWith({
			status: 500,
			error: { message: 'Internal Error' }
		});
		expect(getByText('500')).toBeTruthy();
		expect(getByRole('heading', { name: 'Something went wrong' })).toBeTruthy();
		expect(getByText('Internal Error')).toBeTruthy();
		expect(document.title).toBe('500: Something went wrong');
		expect(getByRole('link', { name: 'Go to the start page' })).toBeTruthy();
	});

	it('has light and dark text colours on its background', () => {
		const { container } = showWith({ status: 404, error: null });
		const cls = (sel: string) => container.querySelector(sel)!.className.split(/\s+/);
		expect(cls('h1')).toEqual(expect.arrayContaining(['text-gray-900', 'dark:text-white']));
		expect(cls('div')).toEqual(expect.arrayContaining(['bg-slate-50', 'dark:bg-slate-900']));
	});
});
