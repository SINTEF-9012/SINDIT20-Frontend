import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { KIT_STATE_MODULE, svelte4ServerState } from '../../vite-plugins/svelte4-server-state';

// F15.1: the built server of 0.4.0 answered every page with 500 ("$state is not defined") because
// SvelteKit's Svelte-4 check fails in the server build. The plugin sets the check to true there;
// these tests fail when the installed SvelteKit no longer has the check the plugin rewrites.

type Transform = (
	code: string,
	id: string,
	options?: { ssr?: boolean }
) => { code: string; map: null } | undefined;

const transform = svelte4ServerState().transform as unknown as Transform;
const require = createRequire(import.meta.url);
const kitDir = path.dirname(require.resolve('@sveltejs/kit/package.json'));
const kitStatePath = path.join(kitDir, 'src/runtime/client/state.svelte.js');
const kitStateId = `/app/node_modules/${KIT_STATE_MODULE}`;

describe('svelte4ServerState', () => {
	it("sets the installed SvelteKit's Svelte-4 check to true in the server build", () => {
		const code = readFileSync(kitStatePath, 'utf8');
		const result = transform(code, kitStatePath, { ssr: true });
		expect(result?.code).toContain('const is_legacy = true;');
		expect(result?.code).not.toContain('onMount.toString()');
		expect(result?.code.split('\n')).toHaveLength(code.split('\n').length);
	});

	it('leaves the browser build and other modules unchanged', () => {
		const code = readFileSync(kitStatePath, 'utf8');
		expect(transform(code, kitStatePath, { ssr: false })).toBeUndefined();
		expect(transform(code, '/app/src/lib/state.svelte.js', { ssr: true })).toBeUndefined();
	});

	it('fails the build when SvelteKit no longer has the check', () => {
		expect(() => transform('export let page;', kitStateId, { ssr: true })).toThrow(
			/svelte4-server-state/
		);
	});
});
