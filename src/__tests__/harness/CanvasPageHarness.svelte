<script lang="ts">
	// Gives the canvas page the contexts the root layout normally sets, and hands the
	// states to the test.
	import { initializeStores } from '@skeletonlabs/skeleton';
	import { setToastState } from '$lib/components/states/toast-state.svelte';
	import { setNodesState } from '$lib/components/states/nodes-state.svelte';
	import { setConnectionsState } from '$lib/components/states/connections.svelte';
	import { setPropertiesState } from '$lib/components/states/properties.svelte';
	import { setLinksState } from '$lib/components/states/links-state.svelte';
	import CanvasPage from '../../routes/canvas/+page.svelte';

	export let onStates: (states: {
		nodesState: ReturnType<typeof setNodesState>;
		linksState: ReturnType<typeof setLinksState>;
		propertiesState: ReturnType<typeof setPropertiesState>;
	}) => void;

	initializeStores();
	setToastState();
	const nodesState = setNodesState();
	setConnectionsState();
	const propertiesState = setPropertiesState();
	const linksState = setLinksState();
	onStates({ nodesState, linksState, propertiesState });
</script>

<CanvasPage />
