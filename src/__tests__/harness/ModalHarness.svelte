<script lang="ts">
	// Opens a modal component with the given settings and the states the root layout normally
	// sets, and hands the states to the test. The modal is shown while the modal store has it.
	import type { ComponentType, SvelteComponent } from 'svelte';
	import {
		initializeStores,
		getModalStore,
		type ModalSettings,
		type ModalStore
	} from '@skeletonlabs/skeleton';
	import { setToastState } from '$lib/components/states/toast-state.svelte';
	import { setNodesState } from '$lib/components/states/nodes-state.svelte';
	import { setConnectionsState } from '$lib/components/states/connections.svelte';
	import { setPropertiesState } from '$lib/components/states/properties.svelte';
	import { setLinksState } from '$lib/components/states/links-state.svelte';
	import { setDataspacesState } from '$lib/components/states/dataspace-state.svelte';

	export let modal: ComponentType;
	export let settings: ModalSettings;
	export let onStates: (states: {
		toastState: ReturnType<typeof setToastState>;
		nodesState: ReturnType<typeof setNodesState>;
		connectionsState: ReturnType<typeof setConnectionsState>;
		dataspacesState: ReturnType<typeof setDataspacesState>;
		modalStore: ModalStore;
	}) => void;

	// The modal component Skeleton passes in; the modals don't use it
	const parent = undefined as unknown as SvelteComponent;

	initializeStores();
	const toastState = setToastState();
	const nodesState = setNodesState();
	const connectionsState = setConnectionsState();
	setPropertiesState();
	setLinksState();
	const dataspacesState = setDataspacesState();
	const modalStore = getModalStore();
	onStates({ toastState, nodesState, connectionsState, dataspacesState, modalStore });
	modalStore.trigger(settings);
</script>

{#if $modalStore[0]}
	<svelte:component this={modal} {parent} />
{/if}
