<script lang="ts">
	// The root layout around a page component (a route's own, or a stand-in).
	import type { ComponentType } from 'svelte';
	import Layout from '../../routes/+layout.svelte';

	export let page: ComponentType;
</script>

<Layout>
	<svelte:component this={page} />
</Layout>
