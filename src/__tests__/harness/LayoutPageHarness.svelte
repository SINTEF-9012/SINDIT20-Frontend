<script lang="ts">
	// The root layout around a page component (a route's own, or a stand-in), with the layout's
	// data. A navigation sets both together, as SvelteKit does.
	import type { ComponentType } from 'svelte';
	import Layout from '../../routes/+layout.svelte';

	export let page: ComponentType;
	export let data: { signInRequired: boolean };
</script>

<Layout {data}>
	<svelte:component this={page} />
</Layout>
