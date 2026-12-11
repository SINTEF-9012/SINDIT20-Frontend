<script lang="ts">
	// A load that failed (FE-26): said as an error, with a way to try again, instead of the
	// page's "nothing here yet" state.
	export let message: string;
	// Why it failed (F9.1): the backend's reason, that it is unavailable, or the status
	export let reason = '';
	export let retry: (() => void) | null = null;
	export let retrying = false;
</script>

<div
	class="flex flex-col sm:flex-row items-center gap-3 rounded-xl border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-900/30 px-4 py-3 text-red-800 dark:text-red-200 shadow"
	role="alert"
>
	<p class="flex-1 text-sm">
		<!-- The space is in the expression: Svelte trims it at the start of an {#if} block (F9.5) -->
		{message}{reason ? ` ${reason}` : ''}
	</p>
	{#if retry}
		<button
			type="button"
			class="px-4 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-sm font-medium"
			on:click={retry}
			disabled={retrying}
		>
			{retrying ? 'Retrying…' : 'Retry'}
		</button>
	{/if}
</div>
