<script lang="ts">
	import Toast from './toast.svelte';

	import { getToastState } from './states/toast-state.svelte';

	const toastState = getToastState();
	const toasts = toastState.toasts;

	$: errors = $toasts.filter((toast) => toast.logLevel === 'error');
	$: others = $toasts.filter((toast) => toast.logLevel !== 'error');
</script>

<!-- Above every dialog and its backdrop (Skeleton's modals: z-[999]; the layout's: z-[120]).
	The two live regions stay mounted, so screen readers announce each message added to them:
	an error at once, any other when they are idle (F8.3) -->
<div class="fixed right-6 top-28 flex flex-col gap-2 z-[1000]">
	<div role="alert" class="flex flex-col gap-2">
		{#each errors as toast (toast.id)}
			<Toast {toast} />
		{/each}
	</div>
	<div role="status" class="flex flex-col gap-2">
		{#each others as toast (toast.id)}
			<Toast {toast} />
		{/each}
	</div>
</div>
