<script lang="ts">
	// Gives the canvas's right panel the contexts the root layout normally sets, and hands the
	// states to the test.
	import { setToastState } from '$lib/components/states/toast-state.svelte';
	import { setNodesState } from '$lib/components/states/nodes-state.svelte';
	import { setConnectionsState } from '$lib/components/states/connections.svelte';
	import { setPropertiesState } from '$lib/components/states/properties.svelte';
	import { setLinksState } from '$lib/components/states/links-state.svelte';
	import RightPanel from '../../routes/canvas/RightPanel.svelte';

	export let onStates: (states: {
		nodesState: ReturnType<typeof setNodesState>;
		propertiesState: ReturnType<typeof setPropertiesState>;
		connectionsState: ReturnType<typeof setConnectionsState>;
		linksState: ReturnType<typeof setLinksState>;
		toastState: ReturnType<typeof setToastState>;
	}) => void;

	const toastState = setToastState();
	const nodesState = setNodesState();
	const connectionsState = setConnectionsState();
	const propertiesState = setPropertiesState();
	const linksState = setLinksState();
	onStates({ nodesState, propertiesState, connectionsState, linksState, toastState });
</script>

<RightPanel />
