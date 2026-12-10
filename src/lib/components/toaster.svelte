<script lang="ts">
	import Toast from './toast.svelte';

	import { getToastState } from './states/toast-state.svelte';

	const toastState = getToastState();
	const toasts = toastState.toasts;
</script>

<!-- Above every dialog and its backdrop (Skeleton's modals: z-[999]; the layout's: z-[120]) -->
<div class="fixed right-6 top-28 flex flex-col gap-2 z-[1000]">
	{#each $toasts as toast (toast.id)}
		<Toast {toast} />
	{/each}
</div>
