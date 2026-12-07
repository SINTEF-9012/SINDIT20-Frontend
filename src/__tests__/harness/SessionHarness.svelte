<script lang="ts">
	// Gives a page (or no page) the states and the session the root layout normally sets, and
	// hands them to the test.
	import type { ComponentType } from 'svelte';
	import { initializeStores, getModalStore, type ModalStore } from '@skeletonlabs/skeleton';
	import { setToastState } from '$lib/components/states/toast-state.svelte';
	import { setNodesState } from '$lib/components/states/nodes-state.svelte';
	import { setConnectionsState } from '$lib/components/states/connections.svelte';
	import { setPropertiesState } from '$lib/components/states/properties.svelte';
	import { setLinksState } from '$lib/components/states/links-state.svelte';
	import { setDataspacesState } from '$lib/components/states/dataspace-state.svelte';
	import { setSessionState, type SessionStates, type SessionState } from '$lib/session-state';

	export let page: ComponentType | null = null;
	export let onStates: (
		states: SessionStates & { session: SessionState; modalStore: ModalStore }
	) => void;

	initializeStores();
	const toastState = setToastState();
	const nodesState = setNodesState();
	const connectionsState = setConnectionsState();
	const propertiesState = setPropertiesState();
	const linksState = setLinksState();
	const dataspacesState = setDataspacesState();
	const states = {
		nodesState,
		propertiesState,
		connectionsState,
		linksState,
		dataspacesState,
		toastState
	};
	const session = setSessionState(states);
	onStates({ ...states, session, modalStore: getModalStore() });
</script>

{#if page}
	<svelte:component this={page} />
{/if}
