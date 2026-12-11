<script lang="ts">
	// Renders a component with the Skeleton stores (drawer, modal, toast) the root layout sets.
	import type { ComponentType } from 'svelte';
	import { initializeStores } from '@skeletonlabs/skeleton';

	export let component: ComponentType;

	initializeStores();
</script>

<svelte:component this={component} />
