<script lang="ts">
	// Opens a modal component with the given settings and the states the root layout normally
	// sets, and hands the states to the test. The modal is shown while the modal store has it.
	import type { AnyComponent } from './component';
	import {
		initializeStores,
		getModalStore,
		Modal,
		type ModalSettings,
		type ModalStore
	} from '@skeletonlabs/skeleton';
	import { setToastState } from '$lib/components/states/toast-state.svelte';
	import { setNodesState } from '$lib/components/states/nodes-state.svelte';
	import { setConnectionsState } from '$lib/components/states/connections.svelte';
	import { setPropertiesState } from '$lib/components/states/properties.svelte';
	import { setLinksState } from '$lib/components/states/links-state.svelte';
	import { setDataspacesState } from '$lib/components/states/dataspace-state.svelte';

	export let modal: AnyComponent;
	export let settings: ModalSettings;
	// Shows the modal in Skeleton's Modal, as the root layout does (backdrop, Escape)
	export let skeletonModal = false;
	export let onStates: (states: {
		toastState: ReturnType<typeof setToastState>;
		nodesState: ReturnType<typeof setNodesState>;
		connectionsState: ReturnType<typeof setConnectionsState>;
		dataspacesState: ReturnType<typeof setDataspacesState>;
		modalStore: ModalStore;
	}) => void;

	// What Skeleton's modal passes in (its default Cancel label)
	const parent = { buttonTextCancel: 'Cancel' };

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

{#if skeletonModal}
	<Modal transitions={false} components={{ [String(settings.component)]: { ref: modal } }} />
{:else if $modalStore[0]}
	<svelte:component this={modal} {parent} />
{/if}
