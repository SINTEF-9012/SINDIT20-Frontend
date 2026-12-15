import adapter from '@sveltejs/adapter-node';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	extensions: ['.svelte'],
	// Consult https://kit.svelte.dev/docs/integrations#preprocessors
	// for more information about preprocessors
	preprocess: [vitePreprocess()],

	kit: {
		// adapter-node builds a Node server (`node build`), as the Dockerfile runs it.
		// See https://kit.svelte.dev/docs/adapter-node for its settings.
		adapter: adapter(),
		alias: {
			'$app/*': 'src/$app/*',
			'$apis/*': 'src/apis/*',
			'$lib/*': 'src/lib/*'
		}
	}
};
export default config;
