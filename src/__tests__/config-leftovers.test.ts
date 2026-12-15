// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import svelteConfig from '../../svelte.config.js';
import viteConfig from '../../vite.config';

describe('build configuration', () => {
	it('has no $app alias, which pointed at a missing src/$app; $lib and $apis stay', () => {
		const kitAlias = svelteConfig.kit?.alias ?? {};
		expect(Object.keys(kitAlias).sort()).toEqual(['$apis/*', '$lib/*']);
		const viteAlias = (viteConfig.resolve?.alias ?? {}) as Record<string, string>;
		expect(Object.keys(viteAlias).sort()).toEqual(['$apis', '$lib']);
	});

	it("resolves $app modules to SvelteKit's own", async () => {
		const env = await import('$app/environment');
		expect(typeof env.browser).toBe('boolean');
		const nav = await import('$app/navigation');
		expect(typeof nav.goto).toBe('function');
	});

	it('lists @eslint/js, which eslint.config.js imports, in package.json', () => {
		const pkg = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8'));
		expect(pkg.devDependencies['@eslint/js']).toBeDefined();
	});
});
