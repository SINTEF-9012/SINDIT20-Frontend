<script lang="ts">
	// Renders a component with the Skeleton stores (drawer, modal, toast) the root layout sets.
	import type { AnyComponent } from './component';
	import { initializeStores } from '@skeletonlabs/skeleton';

	export let component: AnyComponent;

	initializeStores();
</script>

<svelte:component this={component} />
