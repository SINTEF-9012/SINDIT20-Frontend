import type { Plugin } from 'vite';

/**
 * Makes SvelteKit's built server run on Svelte 4 (remove with the Svelte 5 migration).
 *
 * SvelteKit 2.12+ decides in `src/runtime/client/state.svelte.js` whether it runs on Svelte 4
 * ("legacy") from `onMount.toString()`. In the server build Svelte 4's `onMount` prints as
 * `function onMount() {\n}`, so the check says Svelte 5, and the runes branch (`$state.raw`)
 * runs: every page answered 500 with "$state is not defined" (0.4.0). Rollup up to 4.64.5
 * dropped that branch as unused, which hid the problem. This plugin sets the check to `true`
 * in the server build, and fails the build if SvelteKit's module or check is not the one it
 * knows.
 */
export const KIT_STATE_MODULE = '@sveltejs/kit/src/runtime/client/state.svelte.js';
// SvelteKit's check, as in 2.22.0 to 2.70.4 (whitespace may differ).
const LEGACY_CHECK =
	/const is_legacy\s*=\s*onMount\.toString\(\)\.includes\((['"])\$\$\1\)\s*\|\|\s*\/function \\w\+\\\(\\\) \\\{\\\}\/\.test\(onMount\.toString\(\)\);/g;

function fail(reason: string): never {
	throw new Error(
		`svelte4-server-state: ${reason}. SvelteKit changed: check the built server (npm run test:smoke) ` +
			'and update vite-plugins/svelte4-server-state.ts.'
	);
}

export function svelte4ServerState(): Plugin {
	let ssrBuild = false;
	let patched = 0;
	return {
		name: 'svelte4-server-state',
		apply: 'build',
		enforce: 'pre',
		configResolved(config) {
			ssrBuild = Boolean(config.build.ssr);
		},
		buildStart() {
			patched = 0;
		},
		transform(code, id, options) {
			if (!options?.ssr || !id.split('?')[0].endsWith(KIT_STATE_MODULE)) return;
			const matches = code.match(LEGACY_CHECK) ?? [];
			if (matches.length !== 1) {
				fail(
					`expected SvelteKit's Svelte-4 check once in ${KIT_STATE_MODULE}, found it ${matches.length} times`
				);
			}
			patched += 1;
			// Keep the line count, so the source map of the rest of the module stays right.
			const out = code.replace(
				LEGACY_CHECK,
				(check) => 'const is_legacy = true;' + '\n'.repeat(check.split('\n').length - 1)
			);
			return { code: out, map: null };
		},
		buildEnd(error) {
			if (!error && ssrBuild && patched !== 1) {
				fail(`the server build patched ${KIT_STATE_MODULE} ${patched} times, expected once`);
			}
		}
	};
}
