<script lang="ts">
	// Gives a page (or no page) the states and the session the root layout normally sets, and
	// hands them to the test.
	import type { AnyComponent } from './component';
	import {
		initializeStores,
		getModalStore,
		Modal,
		type ModalComponent,
		type ModalStore
	} from '@skeletonlabs/skeleton';
	import { setToastState } from '$lib/components/states/toast-state.svelte';
	import { setNodesState } from '$lib/components/states/nodes-state.svelte';
	import { setConnectionsState } from '$lib/components/states/connections.svelte';
	import { setPropertiesState } from '$lib/components/states/properties.svelte';
	import { setLinksState } from '$lib/components/states/links-state.svelte';
	import { setDataspacesState } from '$lib/components/states/dataspace-state.svelte';
	import { setSessionState, type SessionStates, type SessionState } from '$lib/session-state';
	import { setAuthState } from '$lib/components/states/auth.svelte';

	export let page: AnyComponent | null = null;
	// Shows the dialogs the page opens in Skeleton's Modal, as the root layout does (backdrop)
	export let modals: Record<string, ModalComponent> | null = null;
	export let onStates: (
		states: SessionStates & {
			session: SessionState;
			modalStore: ModalStore;
			authState: ReturnType<typeof setAuthState>;
		}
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
	// Signed out unless the test sets a user; pages read the browser's sign-in from it
	const authState = setAuthState();
	onStates({ ...states, session, modalStore: getModalStore(), authState });
</script>

{#if page}
	<svelte:component this={page} />
{/if}
{#if modals}
	<Modal transitions={false} components={modals} />
{/if}
