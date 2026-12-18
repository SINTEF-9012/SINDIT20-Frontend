<script lang="ts">
	// Stands in for a page: opens a confirmation dialog through the root layout's modal store.
	import { onMount } from 'svelte';
	import { getModalStore } from '@skeletonlabs/skeleton';
	import { confirmDialog } from '$lib/utils/confirm';

	export let title: string;
	export let message: string;

	const modalStore = getModalStore();
	onMount(() => modalStore.trigger(confirmDialog(title, message, 'Delete', () => {})));
</script>
