import { purgeCss } from 'vite-plugin-tailwind-purgecss';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vitest/config';
import { svelteTesting } from '@testing-library/svelte/vite';
import path from 'path';
import pkg from './package.json';
import { svelte4ServerState } from './vite-plugins/svelte4-server-state';

export default defineConfig({
	plugins: [svelte4ServerState(), sveltekit(), purgeCss(), svelteTesting()],
	define: {
		__APP_VERSION__: JSON.stringify(pkg.version)
	},
	server: {
		host: '0.0.0.0', // Allow external connections
		strictPort: true,
		port: 5173 // Change to your preferred port
	},
	resolve: {
		alias: {
			$app: path.resolve(__dirname, 'src/$app'),
			$lib: path.resolve(__dirname, 'src/lib'),
			$apis: path.resolve(__dirname, 'src/apis')
		}
	},
	test: {
		environment: 'jsdom',
		setupFiles: ['./vitest-setup.js'],
		coverage: {
			provider: 'v8',
			include: ['src/**/*.svelte', 'src/**/*.ts'],
			exclude: ['src/__tests__/**'],
			reporter: ['lcov', 'cobertura', 'text'],
			reportsDirectory: './coverage'
		}
	}
});
