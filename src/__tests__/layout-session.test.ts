import { tick } from 'svelte';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import {
	backendHealth,
	backendNodesData,
	canvasDataLoadedForWorkspace,
	isBackendRunning,
	isWorkspaceSelected,
	rightPanelState,
	selectedNodes,
	selectedWorkspace
} from '$lib/stores';
import { authenticatedFetch } from '$lib/api-client';
import { checkBackendRunningStatus } from '$lib/utils';
import { env } from '$env/dynamic/public';
import type { SessionStates } from '$lib/session-state';
import { WorkspaceSwitchRunningError } from '$lib/errors';
import { MENU_HEADER_QUERY, WIDE_HEADER_QUERY } from '$lib/header-nav-focus';
import type { AbstractAsset, DataspaceManagement, Relationship } from '$lib/types';
import { storedProfile } from './harness/stored-profile';

// Sign-out in the root layout (FE-04): the forced sign-out after a 401 clears every user- and
// workspace-scoped state, as the Log Out button does, so whoever signs in next in the tab
// sees none of it. Transient failures keep the session (F1.4b). The proxy is mocked.

vi.mock('$app/environment', () => ({ browser: true }));

import LayoutHarness from './harness/LayoutHarness.svelte';

const STORAGE_KEY = 'sindit_auth_user';
// A proxy sign-in id (made up, F10.2b)
const SIGN_IN_ID = '00000000-0000-4000-8000-0000000000a1';
let states!: SessionStates;
let container: HTMLElement;
// The workspace the proxy reports as active
let activeWorkspace = 'ws-a';
let fetchMock: ReturnType<typeof vi.fn>;
// The answer to `kg/slow`, settled by the test
let slowAnswer: Promise<Response> | null = null;
// Whether the lookup of the active workspace fails (502)
let lookupFails = false;
// The answer to the readiness check (F8.5)
let readiness: () => Response = () => new Response(null, { status: 204 });

function jsonResponse(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});
}

function proxy(url: string): Response {
	if (url.includes('endpoint=health/ready')) return readiness();
	if (url.includes('endpoint=ws/get')) {
		if (lookupFails) return jsonResponse({ error: 'Bad Gateway' }, 502);
		return jsonResponse({ name: activeWorkspace, uri: `http://sindit#${activeWorkspace}` });
	}
	if (url.includes('endpoint=login')) return jsonResponse({ success: true, signIn: SIGN_IN_ID });
	if (url.includes('endpoint=users/me')) return jsonResponse({});
	if (url.includes('endpoint=logout')) return jsonResponse({ success: true });
	if (url.includes('endpoint=kg/unavailable')) return jsonResponse({ error: 'Bad Gateway' }, 502);
	return jsonResponse({});
}

/** Signs in through the layout's form. */
async function signInAs(username: string, password: string) {
	await fireEvent.click(button('Sign in')!);
	const doc = container.ownerDocument;
	const user = doc.querySelector<HTMLInputElement>('#sign-in-username')!;
	const pass = doc.querySelector<HTMLInputElement>('#sign-in-password')!;
	await fireEvent.input(user, { target: { value: username } });
	await fireEvent.input(pass, { target: { value: password } });
	await fireEvent.submit(user.form!);
	await waitFor(() => expect(button('Account')).not.toBeNull());
}

const calls = (endpoint: string) =>
	fetchMock.mock.calls.filter(([url]) => String(url).includes(`endpoint=${endpoint}`));
const toastTitles = () => get(states.toastState.toasts).map((t) => t.title);
const button = (label: string) =>
	container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

/** Opens the app for a user whose session cookie is still valid. */
async function openSignedIn() {
	localStorage.setItem(STORAGE_KEY, storedProfile({ username: 'user-a' }));
	({ container } = render(LayoutHarness, {
		props: { onStates: (s: SessionStates) => (states = s) }
	}));
	await waitFor(() => expect(button('Account')).not.toBeNull());
	await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-a'));
}

/** What user A has on screen in workspace A. */
function fillSession() {
	states.nodesState.addVisualizableNode({
		id: 'ws-a/pump',
		nodeType: 'AbstractAsset',
		nodeName: 'Pump',
		description: '',
		assetProperties: [],
		position: { x: 1, y: 1 }
	} as AbstractAsset);
	states.propertiesState.addAbstractAssetProperty('ws-a/flow', 'Flow', '', '', '');
	states.connectionsState.addConnectionNode('ws-a/broker', 'Broker', '', 'h', 1883, 'MQTT', false);
	states.linksState.setRelationships([{ id: 'rel-a' } as Relationship]);
	states.dataspacesState.addDataspace({ id: 'ds-a' } as DataspaceManagement);
	backendNodesData.set([{ uri: 'http://sindit#ws-a/pump' }]);
	canvasDataLoadedForWorkspace.set('ws-a');
	selectedNodes.set(['ws-a/pump']);
	rightPanelState.set({ type: 'node', mode: 'update', data: { id: 'ws-a/pump' } });
	states.toastState.add('Node Created', 'AbstractAsset "Pump" has been created.');
}

function expectNothingOfTheSession() {
	expect(get(states.nodesState.visualizableNodes)).toEqual([]);
	expect(get(states.propertiesState.properties)).toEqual([]);
	expect(get(states.connectionsState.connections)).toEqual([]);
	expect(get(states.linksState.relationships)).toEqual([]);
	expect(get(states.dataspacesState.dataspaces)).toEqual([]);
	expect(get(backendNodesData)).toEqual([]);
	expect(get(canvasDataLoadedForWorkspace)).toBe('');
	expect(get(selectedNodes)).toEqual([]);
	expect(get(rightPanelState)).toEqual({ type: null, mode: 'create' });
	expect(get(selectedWorkspace)).toBe('');
	expect(get(isWorkspaceSelected)).toBe(false);
	expect(toastTitles()).not.toContain('Node Created');
	expect(container.textContent).not.toContain('ws-a');
}

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	lookupFails = false;
	readiness = () => new Response(null, { status: 204 });
	backendHealth.set('unreachable');
	isBackendRunning.set(false);
	activeWorkspace = 'ws-a';
	selectedWorkspace.set('');
	isWorkspaceSelected.set(false);
	slowAnswer = null;
	fetchMock = vi.fn(async (url: string | URL) =>
		String(url).includes('endpoint=kg/slow') && slowAnswer ? slowAnswer : proxy(String(url))
	);
	vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	localStorage.clear();
	rightPanelState.set({ type: null, mode: 'create' });
	selectedNodes.set([]);
	canvasDataLoadedForWorkspace.set('');
	backendNodesData.set([]);
});

describe('navigation (FE-44)', () => {
	const publicEnv = env as Record<string, string | undefined>;
	afterEach(() => {
		delete publicEnv.PUBLIC_ENABLE_PROTOTYPES;
	});

	// The prototypes are reached by URL only, also with PUBLIC_ENABLE_PROTOTYPES=true
	for (const flag of [undefined, 'true']) {
		it(`links neither prototype page with the flag ${flag ?? 'unset'}`, async () => {
			if (flag) publicEnv.PUBLIC_ENABLE_PROTOTYPES = flag;
			await openSignedIn();
			const links = Array.from(container.querySelectorAll<HTMLAnchorElement>('nav a'), (a) =>
				a.getAttribute('href')
			);
			expect(links).toContain('/canvas');
			expect(links.filter((href) => /^\/(3d|dashboards)\b/.test(href ?? ''))).toEqual([]);
		});
	}
});

describe('keyboard order of the header (F14.6)', () => {
	// jsdom applies no stylesheet, so the header's Tailwind display classes are resolved here:
	// below `xl` (1280 px, F18.13) the unprefixed ones, from `xl` on an `xl:` display class over them.
	const XL_DISPLAY = /^xl:(hidden|flex|inline-flex|block|inline-block|grid|inline)$/;
	function hiddenAt(el: Element, wide: boolean) {
		const classes = Array.from(el.classList);
		const xlDisplay = wide ? classes.find((c) => XL_DISPLAY.test(c)) : undefined;
		return xlDisplay ? xlDisplay === 'xl:hidden' : classes.includes('hidden');
	}
	/** The header's focusable controls that are shown, in Tab order (the DOM's). */
	function tabOrder(wide: boolean) {
		const header = container.querySelector('header')!;
		return Array.from(
			header.querySelectorAll<HTMLElement>('a[href], button, [tabindex]:not([tabindex="-1"])')
		)
			.filter((el) => {
				if (el.tabIndex < 0 || el.hasAttribute('disabled')) return false;
				for (let e: Element | null = el; e && e !== header; e = e.parentElement) {
					if (hiddenAt(e, wide)) return false;
				}
				return true;
			})
			.map((el) => el.getAttribute('aria-label') ?? el.textContent?.trim());
	}
	// CSS `order` moves an element on screen only, not in the Tab order
	const orderClasses = () =>
		Array.from(container.querySelectorAll('header, header *')).flatMap((el) =>
			Array.from(el.classList).filter((c) => /(^|:)-?order-/.test(c))
		);
	let matchMediaSpy: { mockRestore: () => void } | null = null;
	afterEach(() => {
		matchMediaSpy?.mockRestore();
		matchMediaSpy = null;
	});
	const PAGES = ['Workspaces', 'Connections', 'Knowledge Graph', 'Dataspaces', 'Vault'];

	it('reaches the controls of the first row before the navigation row on narrow screens, signed out', async () => {
		({ container } = render(LayoutHarness, {
			props: { onStates: (s: SessionStates) => (states = s) }
		}));
		await waitFor(() => expect(button('Sign in')).not.toBeNull());
		expect(orderClasses()).toEqual([]);
		expect(tabOrder(false)).toEqual(['Sindit Home', 'Light Switch', 'Sign in', 'About']);
		expect(tabOrder(true)).toEqual(['Sindit Home', 'About', 'Light Switch', 'Sign in']);
	});

	it('does the same signed in, with the avatar', async () => {
		await openSignedIn();
		expect(orderClasses()).toEqual([]);
		expect(tabOrder(false)).toEqual(['Sindit Home', 'Light Switch', 'Account', ...PAGES, 'About']);
		expect(tabOrder(true)).toEqual(['Sindit Home', ...PAGES, 'About', 'Light Switch', 'Account']);
	});

	it('keeps the focus on the same link when the window crosses the breakpoint', async () => {
		// The layout's listener on the `xl` media query; jsdom has no media queries
		const listeners: (() => void)[] = [];
		const matchMedia = window.matchMedia;
		matchMediaSpy = vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => {
			const list = matchMedia(query);
			if (query !== '(min-width: 1280px)') return list;
			return {
				...list,
				addEventListener: (_type: string, listener: () => void) => listeners.push(listener),
				removeEventListener: () => {}
			} as unknown as MediaQueryList;
		});
		await openSignedIn();
		const [wideNav, narrowNav] = Array.from(container.querySelectorAll('nav[data-header-nav]'));
		const link = (nav: Element, href: string) =>
			nav.querySelector<HTMLAnchorElement>(`a[href="${href}"]`)!;
		const crossBreakpoint = () => listeners.forEach((listener) => listener());
		const focused = () => container.ownerDocument.activeElement;
		expect(listeners).toHaveLength(1);

		link(wideNav, '/about').focus();
		crossBreakpoint();
		expect(focused()).toBe(link(narrowNav, '/about'));
		crossBreakpoint();
		expect(focused()).toBe(link(wideNav, '/about'));

		// Focus outside the navigation stays where it is
		button('Account')!.focus();
		crossBreakpoint();
		expect(focused()).toBe(button('Account'));
	});
});

describe('header and footer in narrow windows (F18.13)', () => {
	// jsdom lays nothing out; the classes that decide it are checked, the widths in a browser
	const classes = (el: Element | null) => Array.from(el?.classList ?? []);

	it('shows the one-row header only from the width of WIDE_HEADER_QUERY, where it fits', async () => {
		await openSignedIn();
		const header = container.querySelector('header')!;
		const [wideNav, narrowNav] = Array.from(header.querySelectorAll('nav[data-header-nav]'));
		expect(WIDE_HEADER_QUERY).toBe('(min-width: 1280px)');
		expect(classes(wideNav)).toEqual(expect.arrayContaining(['hidden', 'xl:flex']));
		expect(classes(narrowNav)).toEqual(expect.arrayContaining(['flex', 'xl:hidden']));
		expect(classes(header)).toEqual(expect.arrayContaining(['flex-wrap', 'xl:flex-nowrap']));
		// No display class at another breakpoint would show both copies, or neither
		const otherBreakpoints = [header, wideNav, narrowNav].flatMap((el) =>
			classes(el).filter((c) => /^(sm|md|lg|2xl):(hidden|flex|flex-nowrap)$/.test(c))
		);
		expect(otherBreakpoints).toEqual([]);
	});

	it('wraps the narrow navigation onto more rows instead of scrolling it sideways', async () => {
		await openSignedIn();
		const [wideNav, narrowNav] = Array.from(container.querySelectorAll('nav[data-header-nav]'));
		expect(classes(narrowNav)).toContain('flex-wrap');
		expect(classes(narrowNav)).not.toContain('overflow-x-auto');
		expect(narrowNav.querySelectorAll('a[href]')).toHaveLength(6);
		// The wide copy keeps its row and its links' height
		expect(classes(wideNav)).not.toContain('flex-wrap');
		expect(classes(wideNav.querySelector('a'))).toContain('py-4');
	});

	it('lays the footer below the page, not fixed over it, with wrapping items', async () => {
		await openSignedIn();
		const footer = container.querySelector('footer')!;
		const main = container.querySelector('main')!;
		expect(main.contains(footer)).toBe(false);
		expect(main.nextElementSibling).toBe(footer);
		expect(classes(footer)).not.toContain('fixed');
		expect(classes(footer)).toEqual(expect.arrayContaining(['flex-wrap', 'flex-shrink-0']));
		// The page no longer leaves room for a footer over it
		expect(classes(main).filter((c) => c.startsWith('pb-'))).toEqual([]);
		// The column is the visible height where the browser knows it, so the footer stays in view
		expect(classes(main.parentElement)).toEqual(
			expect.arrayContaining(['h-screen', 'supports-[height:100dvh]:h-dvh'])
		);
	});

	it('cuts a long workspace name short in the footer, with the whole name as its tooltip', async () => {
		await openSignedIn();
		const name = 'A'.repeat(120);
		selectedWorkspace.set(name);
		await tick();
		const button = Array.from(container.querySelectorAll('footer button')).find(
			(b) => b.textContent?.trim() === name
		);
		expect(button?.getAttribute('title')).toBe(name);
		expect(classes(button ?? null)).toEqual(expect.arrayContaining(['truncate', 'min-w-0']));
	});
});

describe('compact header and footer on phones (F19.3)', () => {
	// jsdom applies no stylesheet: below 500 px the `max-[499px]:` classes apply over the others
	const COMPACT = 'max-[499px]:';
	const classes = (el: Element | null) => Array.from(el?.classList ?? []);
	function hiddenCompact(el: Element) {
		const c = classes(el);
		const display = c.find(
			(x) => x.startsWith(COMPACT) && /:(hidden|flex|inline-flex|inline|block)$/.test(x)
		);
		return display ? display === `${COMPACT}hidden` : c.includes('hidden');
	}
	/** The header's focusable controls shown below 500 px, in Tab order (the DOM's). */
	function compactTabOrder() {
		const header = container.querySelector('header')!;
		return Array.from(
			header.querySelectorAll<HTMLElement>('a[href], button, [tabindex]:not([tabindex="-1"])')
		)
			.filter((el) => {
				if (el.tabIndex < 0 || el.hasAttribute('disabled')) return false;
				for (let e: Element | null = el; e && e !== header; e = e.parentElement)
					if (hiddenCompact(e)) return false;
				return true;
			})
			.map((el) => el.getAttribute('aria-label') ?? el.textContent?.trim());
	}
	const menu = () => button('Menu')!;
	const list = () => container.ownerDocument.getElementById(menu().getAttribute('aria-controls')!)!;
	const link = (href: string) => list().querySelector<HTMLAnchorElement>(`a[href="${href}"]`)!;
	const focused = () => container.ownerDocument.activeElement;
	const PAGES = ['Workspaces', 'Connections', 'Knowledge Graph', 'Dataspaces', 'Vault', 'About'];

	it('puts the links behind a Menu button below 500 px, and only there', async () => {
		await openSignedIn();
		expect(MENU_HEADER_QUERY).toBe('(max-width: 499px)');
		// The only width the header and footer switch at below `xl`, the one of the query
		const widths = Array.from(container.querySelectorAll('header, header *, footer, footer *'))
			.flatMap((el) => classes(el))
			.map((c) => c.match(/^max-\[(\d+)px\]:/)?.[1])
			.filter(Boolean);
		expect(new Set(widths)).toEqual(new Set(['499']));
		expect(classes(menu())).toEqual(expect.arrayContaining(['hidden', `${COMPACT}inline-flex`]));
		expect(list().matches('nav[data-header-nav]')).toBe(true);
		expect(menu().getAttribute('aria-expanded')).toBe('false');
		expect(hiddenCompact(list())).toBe(true);
		expect(compactTabOrder()).toEqual(['Sindit Home', 'Light Switch', 'Account', 'Menu']);
	});

	it('opens the links as a list below the header, after the Menu button in the Tab order', async () => {
		await openSignedIn();
		await fireEvent.click(menu());
		expect(menu().getAttribute('aria-expanded')).toBe('true');
		expect(hiddenCompact(list())).toBe(false);
		expect(classes(list())).toEqual(
			expect.arrayContaining([`${COMPACT}absolute`, `${COMPACT}top-full`, `${COMPACT}flex-col`])
		);
		// No taller than the window below the header, scrolling its own links; over the footer
		expect(classes(list())).toEqual(
			expect.arrayContaining([
				`${COMPACT}supports-[height:100dvh]:max-h-[calc(100dvh-3.5rem)]`,
				`${COMPACT}overflow-y-auto`
			])
		);
		expect(classes(container.querySelector('header'))).toContain(`${COMPACT}z-[60]`);
		expect(classes(container.querySelector('footer'))).toContain('z-50');
		expect(compactTabOrder()).toEqual(['Sindit Home', 'Light Switch', 'Account', 'Menu', ...PAGES]);
		await fireEvent.click(menu());
		expect(menu().getAttribute('aria-expanded')).toBe('false');
	});

	it('shows the sign-in button and About signed out', async () => {
		({ container } = render(LayoutHarness, {
			props: { onStates: (s: SessionStates) => (states = s) }
		}));
		await waitFor(() => expect(button('Sign in')).not.toBeNull());
		expect(compactTabOrder()).toEqual(['Sindit Home', 'Light Switch', 'Sign in', 'Menu']);
		await fireEvent.click(menu());
		expect(compactTabOrder()).toEqual(['Sindit Home', 'Light Switch', 'Sign in', 'Menu', 'About']);
	});

	it('takes the focus as it opens, so Escape closes it where a click focuses no button', async () => {
		await openSignedIn();
		const pageKeys = vi.fn();
		window.addEventListener('keydown', pageKeys);
		(container.ownerDocument.activeElement as HTMLElement | null)?.blur();
		await fireEvent.click(menu());
		expect(focused()).toBe(menu());
		await fireEvent.keyDown(focused()!, { key: 'Escape' });
		window.removeEventListener('keydown', pageKeys);
		expect(menu().getAttribute('aria-expanded')).toBe('false');
		expect(focused()).toBe(menu());
		expect(pageKeys).not.toHaveBeenCalled();
	});

	it('closes for a click on the page that stops on its way up (a canvas node)', async () => {
		await openSignedIn();
		const node = container.ownerDocument.createElement('div');
		const selected = vi.fn();
		node.addEventListener('click', (e) => {
			e.stopPropagation();
			selected();
		});
		container.querySelector('main')!.appendChild(node);
		await fireEvent.click(menu());
		await fireEvent.click(node);
		expect(menu().getAttribute('aria-expanded')).toBe('false');
		// The page's own action still happens
		expect(selected).toHaveBeenCalledOnce();
	});

	it('stays open for a click on the icon, which is replaced as the list opens', async () => {
		await openSignedIn();
		await fireEvent.click(menu().querySelector('svg')!);
		expect(menu().getAttribute('aria-expanded')).toBe('true');
	});

	it('closes with Escape, gives the focus back to the button, and nothing else closes', async () => {
		await openSignedIn();
		const pageKeys = vi.fn();
		window.addEventListener('keydown', pageKeys);
		await fireEvent.click(menu());
		link('/vault').focus();
		await fireEvent.keyDown(link('/vault'), { key: 'Escape' });
		window.removeEventListener('keydown', pageKeys);
		expect(menu().getAttribute('aria-expanded')).toBe('false');
		expect(focused()).toBe(menu());
		expect(pageKeys).not.toHaveBeenCalled();
	});

	it('closes for a link, a click outside it and the focus leaving it', async () => {
		await openSignedIn();
		await fireEvent.click(menu());
		await fireEvent.click(link('/connections'));
		expect(menu().getAttribute('aria-expanded')).toBe('false');

		await fireEvent.click(menu());
		await fireEvent.click(container.querySelector('main')!);
		expect(menu().getAttribute('aria-expanded')).toBe('false');

		await fireEvent.click(menu());
		await fireEvent.focusOut(link('/about'), {
			relatedTarget: container.querySelector('main a, main button, footer button')
		});
		expect(menu().getAttribute('aria-expanded')).toBe('false');

		// Moving between its links keeps it open
		await fireEvent.click(menu());
		await fireEvent.focusOut(link('/vault'), { relatedTarget: link('/about') });
		expect(menu().getAttribute('aria-expanded')).toBe('true');
	});

	describe('when the window crosses 500 px', () => {
		// The layout's listeners on its two media queries; jsdom has no media queries
		let compact = false;
		let wide = false;
		const listeners: Record<string, (() => void)[]> = {};
		let spy: { mockRestore: () => void } | null = null;
		beforeEach(() => {
			compact = false;
			wide = false;
			listeners[MENU_HEADER_QUERY] = [];
			listeners[WIDE_HEADER_QUERY] = [];
			const matchMedia = window.matchMedia;
			spy = vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => {
				const mql = matchMedia(query);
				if (!(query in listeners)) return mql;
				return {
					...mql,
					get matches() {
						return query === MENU_HEADER_QUERY ? compact : wide;
					},
					addEventListener: (_type: string, listener: () => void) =>
						listeners[query].push(listener),
					removeEventListener: () => {}
				} as unknown as MediaQueryList;
			});
		});
		afterEach(() => spy?.mockRestore());
		/** The window resized: the `xl` listener first if it crosses 1280 px, as created. */
		async function resize(to: { compact: boolean; wide: boolean }) {
			const crossed = [
				...(to.wide !== wide ? listeners[WIDE_HEADER_QUERY] : []),
				...(to.compact !== compact ? listeners[MENU_HEADER_QUERY] : [])
			];
			({ compact, wide } = to);
			crossed.forEach((listener) => listener());
			await tick();
		}
		const wideLink = (href: string) =>
			container
				.querySelector('nav[data-header-nav]:not([id])')!
				.querySelector<HTMLAnchorElement>(`a[href="${href}"]`)!;

		it('hands the focus of a link of the row, now hidden, to the Menu button', async () => {
			await openSignedIn();
			link('/about').focus();
			await resize({ compact: true, wide: false });
			expect(focused()).toBe(menu());
		});

		it('does so from a wide window too (straight from 1400 to 360 px)', async () => {
			wide = true;
			await openSignedIn();
			wideLink('/vault').focus();
			await resize({ compact: true, wide: false });
			expect(focused()).toBe(menu());
		});

		it('does so when the browser blurred the hidden link before the change event', async () => {
			wide = true;
			await openSignedIn();
			wideLink('/vault').focus();
			wideLink('/vault').blur();
			expect(focused()).toBe(container.ownerDocument.body);
			await resize({ compact: true, wide: false });
			expect(focused()).toBe(menu());
		});

		it('leaves the focus alone when a click took it away from the header', async () => {
			await openSignedIn();
			link('/vault').focus();
			link('/vault').blur();
			await fireEvent.click(container.querySelector('main')!);
			await resize({ compact: true, wide: false });
			expect(focused()).toBe(container.ownerDocument.body);
		});

		it('closes the list; a focused link keeps the focus in the row now shown', async () => {
			compact = true;
			await openSignedIn();
			await fireEvent.click(menu());
			link('/vault').focus();
			await resize({ compact: false, wide: false });
			expect(menu().getAttribute('aria-expanded')).toBe('false');
			expect(focused()).toBe(link('/vault'));
		});

		it('hands the focus of the Menu button, now hidden, to the first link shown', async () => {
			compact = true;
			await openSignedIn();
			menu().focus();
			await resize({ compact: false, wide: false });
			expect(focused()).toBe(link('/workspaces'));

			await resize({ compact: true, wide: false });
			menu().focus();
			await resize({ compact: false, wide: true });
			expect(focused()).toBe(wideLink('/workspaces'));
		});
	});

	it('keeps the footer on one row, with the backend status as a word and its whole text read out', async () => {
		readiness = () => new Response(null, { status: 503 });
		({ container } = render(LayoutHarness, {
			props: { onStates: (s: SessionStates) => (states = s) }
		}));
		const footer = container.querySelector('footer')!;
		expect(classes(footer)).toEqual(expect.arrayContaining(['flex-wrap', `${COMPACT}flex-nowrap`]));
		await waitFor(() => expect(footer.textContent).toContain('Not ready'));
		const full = Array.from(footer.querySelectorAll('span')).find(
			(s) => s.textContent?.trim() === 'Backend not ready: database unavailable'
		)!;
		const short = Array.from(footer.querySelectorAll('span')).find(
			(s) => s.textContent?.trim() === 'Not ready'
		)!;
		expect(classes(full)).toContain(`${COMPACT}sr-only`);
		expect(classes(short)).toEqual(expect.arrayContaining(['hidden', `${COMPACT}inline`]));
		expect(short.getAttribute('aria-hidden')).toBe('true');
		expect(full.parentElement?.getAttribute('title')).toBe(
			'Backend not ready: database unavailable'
		);
	});
});

describe('header avatar (F17.8)', () => {
	it("draws the avatar's initial in white on its dark circle in both modes (F17.8)", async () => {
		await openSignedIn();
		const initial = container.querySelector('header text.avatar-text');
		expect(initial?.textContent?.trim()).toBe('U');
		// Not Skeleton's fill-token, which follows the theme's text colour (dark in light mode)
		expect(initial?.classList.contains('fill-white')).toBe(true);
		expect(initial?.classList.contains('fill-token')).toBe(false);
	});
});

describe('backend status in the footer (F8.5)', () => {
	const footer = () => container.querySelector('footer')?.textContent ?? '';

	it.each([
		['204', 'Backend Healthy', () => new Response(null, { status: 204 })],
		['503', 'Backend not ready: database unavailable', () => new Response(null, { status: 503 })],
		['502', 'Backend offline', () => new Response(null, { status: 502 })]
	])('shows a readiness check answered %s as "%s"', async (_, text, answer) => {
		readiness = answer;
		({ container } = render(LayoutHarness, {
			props: { onStates: (s: SessionStates) => (states = s) }
		}));

		await waitFor(() => expect(calls('health/ready').length).toBeGreaterThan(0));
		await waitFor(() => expect(footer()).toContain(text));
		expect(calls('health/live')).toEqual([]);
	});

	it('shows a readiness check without an answer as offline', async () => {
		readiness = () => {
			throw new TypeError('Failed to fetch');
		};
		vi.spyOn(console, 'error').mockImplementation(() => {});
		({ container } = render(LayoutHarness, {
			props: { onStates: (s: SessionStates) => (states = s) }
		}));

		await waitFor(() => expect(calls('health/ready').length).toBeGreaterThan(0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(footer()).toContain('Backend offline');
		expect(footer()).not.toContain('not ready');
	});

	it('loads the workspace only once the backend is ready', async () => {
		readiness = () => new Response(null, { status: 503 });
		localStorage.setItem(STORAGE_KEY, storedProfile({ username: 'user-a' }));
		({ container } = render(LayoutHarness, {
			props: { onStates: (s: SessionStates) => (states = s) }
		}));
		await waitFor(() => expect(footer()).toContain('Backend not ready'));
		await waitFor(() => expect(button('Account')).not.toBeNull());
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(get(selectedWorkspace)).toBe('');

		readiness = () => new Response(null, { status: 204 });
		checkBackendRunningStatus();
		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-a'));
		expect(footer()).toContain('Backend Healthy');
	});
});

describe('sign-in dialog (F6.2)', () => {
	const dialog = () => container.ownerDocument.querySelector<HTMLElement>('[role="dialog"]');

	async function openSignIn() {
		({ container } = render(LayoutHarness, {
			props: { onStates: (s: SessionStates) => (states = s) }
		}));
		await waitFor(() => expect(button('Sign in')).not.toBeNull());
		(container.ownerDocument.activeElement as HTMLElement | null)?.blur(); // a click may not focus it (Safari)
		await fireEvent.click(button('Sign in')!);
		expect(dialog()).not.toBeNull();
	}

	it('opens from a button that says "Sign in", not from an avatar (F14.5)', async () => {
		({ container } = render(LayoutHarness, {
			props: { onStates: (s: SessionStates) => (states = s) }
		}));
		await waitFor(() => expect(button('Sign in')).not.toBeNull());
		expect(button('Sign in')!.textContent?.trim()).toBe('Sign in');
		expect(container.querySelector('header .avatar, header [data-testid="avatar"]')).toBeNull();
	});

	it('is a labelled modal dialog that starts in the username field', async () => {
		await openSignIn();
		expect(dialog()!.getAttribute('aria-modal')).toBe('true');
		const title = container.ownerDocument.getElementById(
			dialog()!.getAttribute('aria-labelledby')!
		);
		expect(title?.textContent?.trim()).toBe('Sign In');
		expect(container.ownerDocument.activeElement?.id).toBe('sign-in-username');
	});

	it('closes with Escape as with a click outside it', async () => {
		await openSignIn();
		await fireEvent.keyDown(container.ownerDocument.activeElement!, { key: 'Escape' });
		expect(dialog()).toBeNull();

		await fireEvent.click(button('Sign in')!);
		await fireEvent.click(dialog()!.parentElement!); // the backdrop
		expect(dialog()).toBeNull();
	});

	it('keeps the focus inside it and gives it back to the Sign in button', async () => {
		await openSignIn();
		const doc = container.ownerDocument;
		const close = dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!;
		const submit = dialog()!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
		close.focus();
		await fireEvent.keyDown(close, { key: 'Tab', code: 'Tab', shiftKey: true });
		expect(doc.activeElement).toBe(submit);
		await fireEvent.keyDown(submit, { key: 'Tab', code: 'Tab' });
		expect(doc.activeElement).toBe(close);

		await fireEvent.keyDown(close, { key: 'Escape' });
		expect(dialog()).toBeNull();
		expect(doc.activeElement).toBe(button('Sign in'));

		await fireEvent.click(button('Sign in')!);
		await fireEvent.click(dialog()!.parentElement!);
		expect(doc.activeElement).toBe(button('Sign in'));
	});

	it('stays open for clicks and other keys inside it', async () => {
		await openSignIn();
		const user = container.ownerDocument.querySelector<HTMLInputElement>('#sign-in-username')!;
		await fireEvent.click(user);
		await fireEvent.click(dialog()!);
		await fireEvent.keyDown(user, { key: 'Enter' });
		expect(dialog()).not.toBeNull();
	});

	it('still closes with Escape after a click on its text (F10.3)', async () => {
		await openSignIn();
		expect(dialog()!.getAttribute('tabindex')).toBe('-1');
		dialog()!.focus(); // what a browser does for a click on the heading
		expect(container.ownerDocument.activeElement).toBe(dialog());
		await fireEvent.keyDown(dialog()!, { key: 'Escape' });
		expect(dialog()).toBeNull();
		expect(container.ownerDocument.activeElement).toBe(button('Sign in'));
	});

	it('keeps Tab and Shift+Tab inside it after a click on its text (F10.3)', async () => {
		await openSignIn();
		const doc = container.ownerDocument;
		const close = dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!;
		const submit = dialog()!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
		dialog()!.focus();
		await fireEvent.keyDown(dialog()!, { key: 'Tab', code: 'Tab', shiftKey: true });
		expect(doc.activeElement).toBe(submit);
		dialog()!.focus();
		await fireEvent.keyDown(dialog()!, { key: 'Tab', code: 'Tab' });
		expect(doc.activeElement).toBe(close);
	});
});

describe('sign-in failures (X-03)', () => {
	const publicEnv = env as Record<string, string | undefined>;
	afterEach(() => {
		delete publicEnv.PUBLIC_USE_KEYCLOAK;
	});

	async function signInAnswered(status: number, error: string) {
		fetchMock.mockImplementation(async (url: string | URL) =>
			String(url).includes('endpoint=login') ? jsonResponse({ error }, status) : proxy(String(url))
		);
		({ container } = render(LayoutHarness, {
			props: { onStates: (s: SessionStates) => (states = s) }
		}));
		await waitFor(() => expect(button('Sign in')).not.toBeNull());
		await fireEvent.click(button('Sign in')!);
		const doc = container.ownerDocument;
		const user = doc.querySelector<HTMLInputElement>('#sign-in-username')!;
		await fireEvent.input(user, { target: { value: 'user-a' } });
		await fireEvent.input(doc.querySelector<HTMLInputElement>('#sign-in-password')!, {
			target: { value: 'not-a-real-password' }
		});
		await fireEvent.submit(user.form!);
	}
	const shown = () => container.ownerDocument.body.textContent ?? '';

	for (const keycloak of [false, true]) {
		const mode = keycloak ? 'with Keycloak' : 'without Keycloak';
		it(`shows that the sign-in service is unavailable for a 503 ${mode}`, async () => {
			if (keycloak) publicEnv.PUBLIC_USE_KEYCLOAK = 'true';
			await signInAnswered(503, 'The sign-in service is not available. Please try again later.');
			await waitFor(() => expect(shown()).toContain('The sign-in service is not available'));
			expect(shown()).not.toMatch(/Invalid username or password/);
		});
	}

	const dialog = () => container.ownerDocument.querySelector<HTMLElement>('[role="dialog"]');

	/** Fills the dialog in and submits it; the proxy answers the login when the test says. */
	async function signInPending() {
		let answerLogin: (response: Response) => void = () => {};
		fetchMock.mockImplementation((url: string | URL) =>
			String(url).includes('endpoint=login')
				? new Promise<Response>((resolve) => (answerLogin = resolve))
				: Promise.resolve(proxy(String(url)))
		);
		({ container } = render(LayoutHarness, {
			props: { onStates: (s: SessionStates) => (states = s) }
		}));
		await waitFor(() => expect(button('Sign in')).not.toBeNull());
		await fireEvent.click(button('Sign in')!);
		const doc = container.ownerDocument;
		const password = doc.querySelector<HTMLInputElement>('#sign-in-password')!;
		await fireEvent.input(doc.querySelector<HTMLInputElement>('#sign-in-username')!, {
			target: { value: 'user-a' }
		});
		await fireEvent.input(password, { target: { value: 'not-a-real-password' } });
		const submit = dialog()!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
		submit.focus();
		await fireEvent.submit(password.form!);
		await waitFor(() => expect(submit.disabled).toBe(true));
		return {
			doc,
			password,
			submit,
			refuse: () => answerLogin(jsonResponse({ error: 'Invalid username or password' }, 401))
		};
	}

	it('puts the focus back in the dialog after a refused password (F18.7)', async () => {
		const { doc, password, submit, refuse } = await signInPending();
		// A browser moves the focus of a button that gets disabled to the page; jsdom keeps it on
		// the button (and can't blur a disabled one), so move it to the page by way of the dialog
		expect(doc.activeElement).toBe(submit);
		dialog()!.focus();
		dialog()!.blur();
		expect(doc.activeElement).toBe(doc.body);

		refuse();
		await waitFor(() => expect(shown()).toContain('Invalid username or password'));
		await waitFor(() => expect(doc.activeElement).toBe(password));
		await fireEvent.keyDown(password, { key: 'Escape' });
		expect(dialog()).toBeNull();
	});

	it('leaves the focus in a field that kept it after a refused password (F18.7)', async () => {
		const { doc, refuse } = await signInPending();
		const user = doc.querySelector<HTMLInputElement>('#sign-in-username')!;
		user.focus(); // Enter in the username field submits and keeps the focus there
		refuse();
		await waitFor(() => expect(shown()).toContain('Invalid username or password'));
		await tick(); // the failure's focus step runs after the error is shown
		expect(doc.activeElement).toBe(user);
	});

	it('leaves the focus alone when the dialog was closed before the sign-in failed (F18.7)', async () => {
		const { doc, password, refuse } = await signInPending();
		await fireEvent.keyDown(password, { key: 'Escape' });
		expect(dialog()).toBeNull();
		expect(doc.activeElement).toBe(button('Sign in'));

		refuse();
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(doc.activeElement).toBe(button('Sign in'));
		// The failure has been handled: the dialog opened again shows its error, and the focus
		// goes to its first field as on any opening, not to the password field
		await fireEvent.click(button('Sign in')!);
		expect(shown()).toContain('Invalid username or password');
		await tick();
		expect(doc.activeElement).toBe(doc.querySelector('#sign-in-username'));
	});

	// The error as a screen reader gets it: the live regions that hold it, and the fields' links
	const fields = () =>
		['#sign-in-username', '#sign-in-password'].map(
			(id) => container.ownerDocument.querySelector<HTMLInputElement>(id)!
		);
	const announcing = (text: string) =>
		Array.from(
			container.ownerDocument.querySelectorAll('[role="alert"], [role="status"], [aria-live]')
		).filter((region) => region.textContent?.includes(text));
	function describedBy(field: HTMLElement) {
		const ids = field.getAttribute('aria-describedby')?.split(/\s+/) ?? [];
		return ids.map((id) => container.ownerDocument.getElementById(id)?.textContent ?? '').join(' ');
	}

	it('announces a refused password once and marks both fields with it (F18.9)', async () => {
		await signInAnswered(401, 'Invalid username or password');
		await waitFor(() => expect(shown()).toContain('Invalid username or password'));

		const regions = announcing('Invalid username or password');
		expect(regions).toHaveLength(1);
		expect(regions[0].getAttribute('role')).toBe('alert');
		for (const field of fields()) {
			expect(field.getAttribute('aria-invalid')).toBe('true');
			expect(describedBy(field)).toContain('Invalid username or password');
		}
	});

	it('announces the error again for each failed sign-in (F18.9)', async () => {
		await signInAnswered(401, 'Invalid username or password');
		await waitFor(() => expect(announcing('Invalid username or password')).toHaveLength(1));
		const first = announcing('Invalid username or password')[0];

		// A new attempt clears the error while it runs; its failure inserts a new alert, which a
		// screen reader announces (an unchanged one would stay silent)
		await fireEvent.submit(fields()[1].form!);
		await waitFor(() => {
			const regions = announcing('Invalid username or password');
			expect(regions).toHaveLength(1);
			expect(regions[0]).not.toBe(first);
		});
		expect(first.isConnected).toBe(false);
	});

	it('announces an unavailable sign-in service without marking the fields invalid (F18.9)', async () => {
		await signInAnswered(503, 'The sign-in service is not available. Please try again later.');
		await waitFor(() => expect(shown()).toContain('The sign-in service is not available'));

		expect(announcing('The sign-in service is not available')).toHaveLength(1);
		for (const field of fields()) {
			expect(field.getAttribute('aria-invalid')).toBeNull();
			expect(describedBy(field)).toContain('The sign-in service is not available');
		}
	});

	it('leaves the fields unmarked before a sign-in fails (F18.9)', async () => {
		const { refuse } = await signInPending();
		for (const field of fields()) {
			expect(field.getAttribute('aria-invalid')).toBeNull();
			expect(field.getAttribute('aria-describedby')).toBeNull();
		}
		expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
		refuse();
		await waitFor(() => expect(announcing('Invalid username or password')).toHaveLength(1));
	});

	/** Closes the dialog with Escape and opens it again from the header. */
	async function reopen() {
		await fireEvent.keyDown(fields()[1], { key: 'Escape' });
		expect(dialog()).toBeNull();
		await fireEvent.click(button('Sign in')!);
		await tick();
	}
	const errorShown = () => container.ownerDocument.getElementById('sign-in-error');

	it('does not announce a failure again when the dialog is opened again (F18.9)', async () => {
		const { refuse } = await signInPending();
		refuse();
		await waitFor(() => expect(announcing('Invalid username or password')).toHaveLength(1));

		await reopen();
		expect(errorShown()?.textContent).toContain('Invalid username or password');
		expect(errorShown()!.getAttribute('role')).toBeNull();
		expect(announcing('Invalid username or password')).toHaveLength(0);
		for (const field of fields()) {
			expect(field.getAttribute('aria-invalid')).toBe('true');
			expect(describedBy(field)).toContain('Invalid username or password');
		}
	});

	it('announces a failure that came while the dialog was closed once it is opened (F18.9)', async () => {
		const { refuse } = await signInPending();
		await fireEvent.keyDown(fields()[1], { key: 'Escape' });
		refuse();
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(dialog()).toBeNull();

		await fireEvent.click(button('Sign in')!);
		await tick();
		expect(announcing('Invalid username or password')).toHaveLength(1);
		expect(errorShown()!.getAttribute('role')).toBe('alert');

		await reopen();
		expect(errorShown()?.textContent).toContain('Invalid username or password');
		expect(announcing('Invalid username or password')).toHaveLength(0);
	});

	it('still shows the Keycloak hint for a refused password', async () => {
		publicEnv.PUBLIC_USE_KEYCLOAK = 'true';
		await signInAnswered(401, 'Invalid username or password');
		await waitFor(() =>
			expect(shown()).toContain('If you forgot your password, use the "Manage account" link below.')
		);
	});
});

describe('forced sign-out (FE-04)', () => {
	it('clears everything of the session when an API call gets a 401', async () => {
		await openSignedIn();
		fillSession();

		window.dispatchEvent(new CustomEvent('sindit:unauthorized'));

		await waitFor(() => expect(button('Sign in')).not.toBeNull());
		expectNothingOfTheSession();
		await waitFor(() => expect(calls('logout')).toHaveLength(1));
		await waitFor(() => expect(toastTitles()).toEqual(['Signed out']));
	});

	it('loads the workspace of whoever signs in next', async () => {
		await openSignedIn();
		fillSession();
		window.dispatchEvent(new CustomEvent('sindit:unauthorized'));
		await waitFor(() => expect(button('Sign in')).not.toBeNull());

		// Another user signs in in the same tab; their active workspace is B
		activeWorkspace = 'ws-b';
		await signInAs('user-b', 'not-a-real-password');

		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-b'));
		expect(get(states.nodesState.visualizableNodes)).toEqual([]);
	});

	it('offers the next user an empty sign-in form', async () => {
		await openSignedIn();
		window.dispatchEvent(new CustomEvent('sindit:unauthorized'));
		await waitFor(() => expect(button('Sign in')).not.toBeNull());
		await signInAs('user-b', 'not-a-real-password');

		window.dispatchEvent(new CustomEvent('sindit:unauthorized'));
		await waitFor(() => expect(button('Sign in')).not.toBeNull());
		await fireEvent.click(button('Sign in')!);

		const doc = container.ownerDocument;
		expect(doc.querySelector<HTMLInputElement>('#sign-in-username')!.value).toBe('');
		expect(doc.querySelector<HTMLInputElement>('#sign-in-password')!.value).toBe('');
	});

	it('does not sign the next user out for a 401 to the previous sign-in', async () => {
		await openSignedIn();
		let answer!: (r: Response) => void;
		slowAnswer = new Promise<Response>((r) => (answer = r));
		const request = authenticatedFetch('/api/proxy?endpoint=kg/slow').catch((e) => e);

		// User A is signed out and user B signs in before A's request is answered
		window.dispatchEvent(new CustomEvent('sindit:unauthorized'));
		await waitFor(() => expect(button('Sign in')).not.toBeNull());
		activeWorkspace = 'ws-b';
		await signInAs('user-b', 'not-a-real-password');
		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-b'));
		fillSession();
		answer(new Response(null, { status: 401 }));
		await request;
		await new Promise((r) => setTimeout(r, 10));

		expect(button('Account')).not.toBeNull();
		expect(get(selectedWorkspace)).toBe('ws-b');
		expect(get(states.nodesState.visualizableNodes)).toHaveLength(1);
		expect(calls('logout')).toHaveLength(1);
	});

	it('keeps the session when the backend is only unreachable (502)', async () => {
		await openSignedIn();
		fillSession();

		const response = await authenticatedFetch('/api/proxy?endpoint=kg/unavailable');

		expect(response.status).toBe(502);
		expect(button('Account')).not.toBeNull();
		expect(get(states.nodesState.visualizableNodes)).toHaveLength(1);
		expect(get(selectedWorkspace)).toBe('ws-a');
		expect(calls('logout')).toHaveLength(0);
	});

	it('stops listening for forced sign-outs when the layout is destroyed', async () => {
		await openSignedIn();
		cleanup();

		window.dispatchEvent(new CustomEvent('sindit:unauthorized'));
		await new Promise((r) => setTimeout(r, 10));

		expect(calls('logout')).toHaveLength(0);
	});
});

describe('Log Out (FE-04)', () => {
	it('clears everything of the session', async () => {
		await openSignedIn();
		fillSession();

		await fireEvent.click(button('Account')!);
		const logOut = Array.from(container.ownerDocument.querySelectorAll('button')).find(
			(b) => b.textContent?.trim() === 'Log Out'
		)!;
		await fireEvent.click(logOut);

		await waitFor(() => expect(button('Sign in')).not.toBeNull());
		expectNothingOfTheSession();
		await waitFor(() => expect(toastTitles()).toEqual(['Signed out']));
		expect(calls('logout')).toHaveLength(1);
		expect(container.ownerDocument.querySelector('[role="dialog"]')).toBeNull();
	});
});

describe('account dialog (F10.3)', () => {
	const doc = () => container.ownerDocument;
	const dialog = () => doc().querySelector<HTMLElement>('[role="dialog"]');
	const inDialog = (text: string) =>
		Array.from(dialog()!.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)!;

	async function openAccount() {
		await openSignedIn();
		(doc().activeElement as HTMLElement | null)?.blur(); // a click may not focus it (Safari)
		await fireEvent.click(button('Account')!);
		expect(dialog()).not.toBeNull();
	}

	it('is a labelled modal dialog that starts at its Close button', async () => {
		await openAccount();
		expect(dialog()!.getAttribute('aria-modal')).toBe('true');
		const title = doc().getElementById(dialog()!.getAttribute('aria-labelledby')!);
		expect(title?.textContent?.trim()).toBe('Account');
		expect(doc().activeElement?.getAttribute('aria-label')).toBe('Close');
		expect(dialog()!.parentElement!.getAttribute('role')).toBe('presentation');
		expect(dialog()!.parentElement!.hasAttribute('tabindex')).toBe(false);
	});

	it('stays open for clicks inside it outside its buttons', async () => {
		await openAccount();
		await fireEvent.click(dialog()!);
		await fireEvent.click(doc().getElementById('account-title')!);
		await fireEvent.click(Array.from(dialog()!.querySelectorAll('span')).at(-1)!);
		expect(dialog()).not.toBeNull();
		expect(calls('logout')).toHaveLength(0);
	});

	it('still closes with Escape after a click on its text', async () => {
		await openAccount();
		// A browser focuses the nearest focusable ancestor of the clicked text: the dialog
		expect(dialog()!.getAttribute('tabindex')).toBe('-1');
		dialog()!.focus();
		expect(doc().activeElement).toBe(dialog());
		await fireEvent.keyDown(dialog()!, { key: 'Escape' });
		expect(dialog()).toBeNull();
		expect(doc().activeElement).toBe(button('Account'));
	});

	it('keeps Tab and Shift+Tab inside it after a click on its text', async () => {
		await openAccount();
		const close = dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!;
		dialog()!.focus();
		await fireEvent.keyDown(dialog()!, { key: 'Tab', code: 'Tab', shiftKey: true });
		expect(doc().activeElement).toBe(inDialog('Log Out'));
		dialog()!.focus();
		await fireEvent.keyDown(dialog()!, { key: 'Tab', code: 'Tab' });
		expect(doc().activeElement).toBe(close);
	});

	it('closes with Escape, a click outside it and its Close button', async () => {
		await openAccount();
		await fireEvent.keyDown(doc().activeElement!, { key: 'Escape' });
		expect(dialog()).toBeNull();

		await fireEvent.click(button('Account')!);
		await fireEvent.click(dialog()!.parentElement!); // the backdrop
		expect(dialog()).toBeNull();

		await fireEvent.click(button('Account')!);
		await fireEvent.click(dialog()!.querySelector('button[aria-label="Close"]')!);
		expect(dialog()).toBeNull();
		expect(button('Account')).not.toBeNull(); // still signed in
		expect(calls('logout')).toHaveLength(0);
	});

	it('keeps the focus inside it and gives it back to the Account button', async () => {
		await openAccount();
		const close = dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!;
		const logOut = inDialog('Log Out');
		await fireEvent.keyDown(close, { key: 'Tab', code: 'Tab', shiftKey: true });
		expect(doc().activeElement).toBe(logOut);
		await fireEvent.keyDown(logOut, { key: 'Tab', code: 'Tab' });
		expect(doc().activeElement).toBe(close);

		await fireEvent.keyDown(close, { key: 'Escape' });
		expect(dialog()).toBeNull();
		expect(doc().activeElement).toBe(button('Account'));

		await fireEvent.click(button('Account')!);
		await fireEvent.click(dialog()!.parentElement!);
		expect(doc().activeElement).toBe(button('Account'));
	});
});

describe('writes in a new session (FE-05)', () => {
	const write = () => authenticatedFetch('/api/proxy?endpoint=kg/node', { method: 'POST' });

	it('refuses writes in a restored session until a lookup names the workspace', async () => {
		// Reloaded with no saved marker (e.g. during a switch); the lookup fails
		lookupFails = true;
		localStorage.setItem(STORAGE_KEY, storedProfile({ username: 'user-a' }));
		({ container } = render(LayoutHarness, {
			props: { onStates: (s: SessionStates) => (states = s) }
		}));
		await waitFor(() => expect(button('Account')).not.toBeNull());
		await waitFor(() => expect(calls('ws/get')).toHaveLength(2));
		await new Promise((r) => setTimeout(r, 0));

		await expect(write()).rejects.toBeInstanceOf(WorkspaceSwitchRunningError);
		expect(calls('kg/node')).toHaveLength(0);
		expect(get(selectedWorkspace)).toBe('');
	});

	it('allows writes once the lookup names the workspace, also after a new sign-in', async () => {
		await openSignedIn();
		await write();
		expect(calls('kg/node')).toHaveLength(1);

		window.dispatchEvent(new CustomEvent('sindit:unauthorized'));
		await waitFor(() => expect(button('Sign in')).not.toBeNull());
		activeWorkspace = 'ws-b';
		await signInAs('user-b', 'not-a-real-password');
		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-b'));

		await write();
		expect(calls('kg/node')).toHaveLength(2);
	});

	it('refuses writes after a sign-in whose lookup failed', async () => {
		await openSignedIn();
		window.dispatchEvent(new CustomEvent('sindit:unauthorized'));
		await waitFor(() => expect(button('Sign in')).not.toBeNull());
		lookupFails = true;
		const lookups = calls('ws/get').length;
		await signInAs('user-b', 'not-a-real-password');
		await waitFor(() => expect(calls('ws/get').length).toBeGreaterThan(lookups));
		await new Promise((r) => setTimeout(r, 0));

		await expect(write()).rejects.toBeInstanceOf(WorkspaceSwitchRunningError);
		expect(calls('kg/node')).toHaveLength(0);
	});
});
