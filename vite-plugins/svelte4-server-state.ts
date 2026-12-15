import type { Plugin } from 'vite';

/**
 * Makes SvelteKit's built server run on Svelte 4 (remove with the Svelte 5 migration).
 *
 * SvelteKit 2.12+ decides in `src/runtime/client/state.svelte.js` whether it runs on Svelte 4
 * ("legacy") from `onMount.toString()`. In the server build Svelte 4's `onMount` prints as
 * `function onMount() {\n}`, so the check says Svelte 5, and the runes branch (`$state.raw`)
 * runs: every page answered 500 with "$state is not defined" (0.4.0). Rollup up to 4.64.5
 * dropped that branch as unused, which hid the problem. This plugin sets the check to `true`
 * for the server build, and fails the build if SvelteKit's code no longer matches.
 */
export const KIT_STATE_MODULE = '@sveltejs/kit/src/runtime/client/state.svelte.js';
const LEGACY_CHECK = /const is_legacy =[^;]+;/g;

export function svelte4ServerState(): Plugin {
	return {
		name: 'svelte4-server-state',
		apply: 'build',
		enforce: 'pre',
		transform(code, id, options) {
			if (!options?.ssr || !id.split('?')[0].endsWith(KIT_STATE_MODULE)) return;
			const matches = code.match(LEGACY_CHECK) ?? [];
			if (matches.length !== 1) {
				throw new Error(
					`svelte4-server-state: expected one "const is_legacy = …;" in ${KIT_STATE_MODULE}, ` +
						`found ${matches.length}. SvelteKit changed: check the built server (npm run test:smoke).`
				);
			}
			// Keep the line count, so the source map of the rest of the module stays right.
			const patched = code.replace(
				LEGACY_CHECK,
				(check) => 'const is_legacy = true;' + '\n'.repeat(check.split('\n').length - 1)
			);
			return { code: patched, map: null };
		}
	};
}
