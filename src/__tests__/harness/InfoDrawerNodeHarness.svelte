<script lang="ts">
	// Gives the node drawer the stores and states the root layout normally sets, and hands the
	// states to the test before the drawer is created.
	import { initializeStores } from '@skeletonlabs/skeleton';
	import { setToastState } from '$lib/components/states/toast-state.svelte';
	import { setNodesState } from '$lib/components/states/nodes-state.svelte';
	import { setPropertiesState } from '$lib/components/states/properties.svelte';
	import InfoDrawerNode from '$lib/components/info-drawer-node.svelte';

	export let onStates: (states: {
		nodesState: ReturnType<typeof setNodesState>;
		propertiesState: ReturnType<typeof setPropertiesState>;
	}) => void;

	initializeStores();
	setToastState();
	const nodesState = setNodesState();
	const propertiesState = setPropertiesState();
	onStates({ nodesState, propertiesState });
</script>

<InfoDrawerNode />
