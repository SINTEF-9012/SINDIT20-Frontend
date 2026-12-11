<script lang="ts">
	// Stands in for a page: reads the states the root layout set and hands them to the test.
	import { getToastState } from '$lib/components/states/toast-state.svelte';
	import { getNodesState } from '$lib/components/states/nodes-state.svelte';
	import { getConnectionsState } from '$lib/components/states/connections.svelte';
	import { getPropertiesState } from '$lib/components/states/properties.svelte';
	import { getLinksState } from '$lib/components/states/links-state.svelte';
	import { getDataspacesState } from '$lib/components/states/dataspace-state.svelte';
	import type { SessionStates } from '$lib/session-state';

	export let onStates: (states: SessionStates) => void;

	onStates({
		nodesState: getNodesState(),
		propertiesState: getPropertiesState(),
		connectionsState: getConnectionsState(),
		linksState: getLinksState(),
		dataspacesState: getDataspacesState(),
		toastState: getToastState()
	});
</script>
