// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import svelteConfig from '../../svelte.config.js';
import viteConfig from '../../vite.config';

describe('build configuration', () => {
	it('has no $app alias, which pointed at a missing src/$app; $lib and $apis stay', () => {
		const kitAlias: Record<string, string> = svelteConfig.kit?.alias ?? {};
		expect(kitAlias).not.toHaveProperty(['$app/*']);
		expect(kitAlias['$lib/*']).toBe('src/lib/*');
		expect(kitAlias['$apis/*']).toBe('src/apis/*');
		const viteAlias = (viteConfig.resolve?.alias ?? {}) as Record<string, string>;
		expect(viteAlias).not.toHaveProperty(['$app']);
		expect(viteAlias.$lib).toBe(resolve(process.cwd(), 'src/lib'));
		expect(viteAlias.$apis).toBe(resolve(process.cwd(), 'src/apis'));
	});

	it("resolves $app modules to SvelteKit's own", async () => {
		// Not mocked in vitest-setup.js ($app/navigation and $app/stores are), so this is the real module.
		const env = await import('$app/environment');
		expect(typeof env.browser).toBe('boolean');
	});

	it('lists @eslint/js, which eslint.config.js imports, in package.json', () => {
		const pkg = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8'));
		expect(pkg.devDependencies['@eslint/js']).toBeDefined();
	});
});
