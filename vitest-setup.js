import { vi } from 'vitest';

// The public environment the tests run with. Fixed here, so `npm test` needs no `.env` and a
// local `.env` or shell variables don't change the results. Tests that read
// `process.env.PUBLIC_SINDIT_BACKEND_*` get the same values as `$env/dynamic/public`.
const TEST_PUBLIC_ENV = {
	PUBLIC_SINDIT_BACKEND_API: 'http://localhost:9017',
	PUBLIC_SINDIT_BACKEND_API_BASE_URI: 'http://'
};
Object.assign(process.env, TEST_PUBLIC_ENV);

// Define SvelteKit globals that are normally set by the framework
global.__SVELTEKIT_DEV__ = false;
global.__SVELTEKIT_APP_VERSION_FILE__ = '';
global.__SVELTEKIT_APP_VERSION_POLL_INTERVAL__ = 0;

// Mock SvelteKit stores
vi.mock('$app/stores', () => ({
	page: {
		subscribe: vi.fn(() => () => {}),
		set: vi.fn(),
		update: vi.fn()
	},
	navigating: {
		subscribe: vi.fn(() => () => {}),
		set: vi.fn(),
		update: vi.fn()
	},
	updated: {
		subscribe: vi.fn(() => () => {}),
		set: vi.fn(),
		update: vi.fn()
	}
}));

// Mock SvelteKit navigation
vi.mock('$app/navigation', () => ({
	goto: vi.fn(),
	invalidate: vi.fn(),
	invalidateAll: vi.fn(),
	preloadData: vi.fn(),
	preloadCode: vi.fn(),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn(),
	pushState: vi.fn(),
	replaceState: vi.fn()
}));

vi.mock('$env/dynamic/public', () => ({
	env: { ...TEST_PUBLIC_ENV }
}));

global.window = global.window || {};
global.window.matchMedia =
	global.window.matchMedia ||
	function () {
		return {
			matches: false,
			addListener: function () {}, // Use addListener for older environments
			removeListener: function () {}, // Use removeListener
			addEventListener: function (type, listener) {
				// Fallback for addEventListener
				if (type === 'change') this.addListener(listener);
			},
			removeEventListener: function (type, listener) {
				// Fallback for removeEventListener
				if (type === 'change') this.removeListener(listener);
			},
			dispatchEvent: function () {}
		};
	};

// jsdom has no Web Animations API, and Svelte 5 runs transitions (Skeleton's modal fade and fly)
// through element.animate(). This stand-in finishes an animation after its duration, as a
// browser does, without computing any styles.
if (typeof Element !== 'undefined' && !Element.prototype.animate) {
	Element.prototype.animate = function (_keyframes, options) {
		const duration = Number(typeof options === 'number' ? options : (options?.duration ?? 0)) || 0;
		const animation = {
			effect: {},
			playState: 'running',
			currentTime: 0,
			onfinish: null,
			oncancel: null,
			cancel() {
				clearTimeout(timer);
				animation.playState = 'idle';
				animation.oncancel?.();
			},
			finish() {
				clearTimeout(timer);
				animation.currentTime = duration;
				animation.playState = 'finished';
				animation.onfinish?.();
			}
		};
		const timer = setTimeout(() => animation.finish(), duration);
		return animation;
	};
	Element.prototype.getAnimations = function () {
		return [];
	};
}
