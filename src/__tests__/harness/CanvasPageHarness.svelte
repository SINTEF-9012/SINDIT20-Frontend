<script lang="ts">
	// Gives the canvas page the contexts the root layout normally sets, and hands the
	// states to the test.
	import { initializeStores } from '@skeletonlabs/skeleton';
	import { setToastState } from '$lib/components/states/toast-state.svelte';
	import { setNodesState } from '$lib/components/states/nodes-state.svelte';
	import { setConnectionsState } from '$lib/components/states/connections.svelte';
	import { setPropertiesState } from '$lib/components/states/properties.svelte';
	import { setLinksState } from '$lib/components/states/links-state.svelte';
	import { setDataspacesState } from '$lib/components/states/dataspace-state.svelte';
	import { setAuthState } from '$lib/components/states/auth.svelte';
	import CanvasPage from '../../routes/canvas/+page.svelte';

	export let onStates: (states: {
		nodesState: ReturnType<typeof setNodesState>;
		linksState: ReturnType<typeof setLinksState>;
		propertiesState: ReturnType<typeof setPropertiesState>;
		connectionsState: ReturnType<typeof setConnectionsState>;
		dataspacesState: ReturnType<typeof setDataspacesState>;
		toastState: ReturnType<typeof setToastState>;
		authState: ReturnType<typeof setAuthState>;
	}) => void;

	initializeStores();
	const toastState = setToastState();
	const nodesState = setNodesState();
	const connectionsState = setConnectionsState();
	const propertiesState = setPropertiesState();
	const linksState = setLinksState();
	const dataspacesState = setDataspacesState();
	// Signed out unless the test sets a user (`authState.user`)
	const authState = setAuthState();
	onStates({
		nodesState,
		linksState,
		propertiesState,
		connectionsState,
		dataspacesState,
		toastState,
		authState
	});
</script>

<CanvasPage />
