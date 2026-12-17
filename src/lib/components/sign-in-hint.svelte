<script lang="ts">
	// Shown by the root layout instead of a page that needs a sign-in, while signed out (F14.8).
	// Its button opens the header's sign-in dialog.
	import { LogInIcon } from 'svelte-feather-icons';

	export let onSignIn: (opener: HTMLElement) => void;
</script>

<div class="flex-1 bg-slate-50 dark:bg-slate-900 px-6 py-16" data-sign-in-hint>
	<div
		class="bg-white dark:bg-slate-800 rounded-2xl shadow-lg border border-slate-200 dark:border-slate-700 p-12 max-w-md mx-auto text-center"
	>
		<h1 class="text-xl font-semibold text-slate-700 dark:text-slate-300 mb-2">Sign in required</h1>
		<p class="text-slate-500 dark:text-slate-400 mb-6">
			This page shows the data of your account. Sign in to see it.
		</p>
		<button
			type="button"
			class="inline-flex items-center gap-2 px-6 py-3 rounded-xl font-medium text-white bg-blue-600 hover:bg-blue-700 transition-all duration-200"
			on:click={(e) => onSignIn(e.currentTarget)}
		>
			<LogInIcon class="w-4 h-4" />
			Sign in
		</button>
	</div>
</div>
