import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { KIT_STATE_MODULE, svelte4ServerState } from '../../vite-plugins/svelte4-server-state';

// F15.1: the built server of 0.4.0 answered every page with 500 ("$state is not defined") because
// SvelteKit's Svelte-4 check fails in the server build. The plugin sets the check to true there;
// these tests fail when the installed SvelteKit no longer has the check the plugin rewrites.

type Result = { code: string; map: null } | undefined;
type Hooks = {
	configResolved: (config: { build: { ssr: boolean } }) => void;
	buildStart: () => void;
	transform: (code: string, id: string, options?: { ssr?: boolean }) => Result;
	buildEnd: (error?: Error) => void;
};

const require = createRequire(import.meta.url);
const kitDir = path.dirname(require.resolve('@sveltejs/kit/package.json'));
const kitStatePath = path.join(kitDir, 'src/runtime/client/state.svelte.js');
// Vite's module ids use forward slashes on every platform.
const kitStateId = kitStatePath.split(path.sep).join('/');
const kitState = readFileSync(kitStatePath, 'utf8');

function serverBuild(): Hooks {
	const hooks = svelte4ServerState() as unknown as Hooks;
	hooks.configResolved({ build: { ssr: true } });
	hooks.buildStart();
	return hooks;
}

describe('svelte4ServerState', () => {
	it("sets the installed SvelteKit's Svelte-4 check to true in the server build", () => {
		expect(kitStateId.endsWith(KIT_STATE_MODULE)).toBe(true);
		const build = serverBuild();
		const result = build.transform(kitState, kitStateId, { ssr: true });
		expect(result?.code).toContain('const is_legacy = true;');
		expect(result?.code).not.toContain('onMount.toString()');
		expect(result?.code.split('\n')).toHaveLength(kitState.split('\n').length);
		expect(() => build.buildEnd()).not.toThrow();
	});

	it('leaves the browser build and other modules unchanged', () => {
		const build = serverBuild();
		expect(build.transform(kitState, kitStateId, { ssr: false })).toBeUndefined();
		expect(
			build.transform(kitState, '/app/src/lib/state.svelte.js', { ssr: true })
		).toBeUndefined();
	});

	it("fails the build when SvelteKit's check changed", () => {
		const changed = kitState.replace(/const is_legacy\s*=[^;]+;/, 'const is_legacy = detect();');
		expect(changed).not.toBe(kitState);
		const build = serverBuild();
		expect(() => build.transform(changed, kitStateId, { ssr: true })).toThrow(
			/svelte4-server-state/
		);
	});

	it('fails the server build when the module was never patched (moved or renamed)', () => {
		const build = serverBuild();
		expect(() => build.buildEnd()).toThrow(/patched .* 0 times/);
	});

	it('does not require the module in the browser build', () => {
		const hooks = svelte4ServerState() as unknown as Hooks;
		hooks.configResolved({ build: { ssr: false } });
		hooks.buildStart();
		expect(() => hooks.buildEnd()).not.toThrow();
	});
});
