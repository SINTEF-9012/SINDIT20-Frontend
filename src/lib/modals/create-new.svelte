<script lang="ts">
	import { getModalStore } from '@skeletonlabs/skeleton';
	import { get } from 'svelte/store';
	import { focusOnMount } from '$lib/utils/focus';

	/** Skeleton's modal passes its settings in; this dialog takes the Cancel label from them */
	export let parent: { buttonTextCancel: string };

	const modalStore = getModalStore();

	let workspaceName = '';

	// The opener names what is created: the heading is its `title` (also the dialog's name), the
	// field, placeholder and button come from its meta. Without them: a workspace (F11.4)
	const heading: string = $modalStore[0]?.title || 'New Workspace';
	const nameLabel: string = $modalStore[0]?.meta?.nameLabel || 'Workspace Name';
	const submitLabel: string = $modalStore[0]?.meta?.submitLabel || 'Create Workspace';
	const placeholder: string = $modalStore[0]?.meta?.placeholder || 'my-workspace';

	// The opener may check the name (e.g. against the names in use): a message keeps the
	// dialog from submitting it (FE-36)
	const validate: ((name: string) => string) | undefined = $modalStore[0]?.meta?.validate;
	// Raised to run the check again for the same name (after the opener refused it)
	let recheck = 0;
	// (`recheck >= 0` is always true: it makes the check depend on it)
	$: nameError =
		recheck >= 0 && validate && workspaceName.trim() ? validate(workspaceName.trim()) : '';
	$: isFormValid = workspaceName.trim().length > 0 && !nameError;

	let submitting = false;

	// The opener's response may answer (also later, as a promise) false when it did nothing:
	// the form then stays open for another try, with its check run again (FE-36)
	async function handleCreate() {
		if (!isFormValid || submitting) return;
		const settings = $modalStore[0];
		submitting = true;
		let outcome: unknown;
		try {
			outcome = await settings?.response?.({ name: workspaceName.trim() });
		} finally {
			submitting = false;
		}
		if (outcome === false) {
			recheck += 1;
			return;
		}
		// Not another dialog opened meanwhile (e.g. after a sign-out closed this one)
		if (get(modalStore)[0] === settings) modalStore.close();
	}

	function handleCancel() {
		modalStore.close();
	}

	// Escape cancels as the Cancel button does. Listened for on the window ahead of Skeleton's own
	// Escape handler (capture) and kept from it: that would call the opener's response with `false`
	// (it expects a name), or close the next queued dialog too.
	function handleKeydown(event: KeyboardEvent) {
		if (event.key !== 'Escape') return;
		event.stopPropagation();
		handleCancel();
	}
</script>

<svelte:window on:keydown|capture={handleKeydown} />

{#if $modalStore[0]}
	<!-- Skeleton's modal is the dialog (named by the opener's `title`); this is its content -->
	<div
		class="bg-white dark:bg-slate-800 rounded-2xl shadow-xl border border-slate-200 dark:border-slate-700 p-8 w-full max-w-md mx-auto"
	>
		<!-- Enter in the name field submits the form -->
		<form on:submit|preventDefault={handleCreate}>
			<h2 class="text-2xl font-bold text-slate-900 dark:text-slate-100 mb-6">{heading}</h2>

			<div class="space-y-4">
				<div>
					<label
						for="ws-name"
						class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
					>
						{nameLabel} <span class="text-red-600 dark:text-red-400">*</span>
					</label>
					<input
						id="ws-name"
						name="ws-name"
						type="text"
						bind:value={workspaceName}
						{placeholder}
						use:focusOnMount
						class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
						aria-invalid={nameError ? 'true' : undefined}
						aria-describedby={nameError ? 'ws-name-error' : undefined}
					/>
					{#if nameError}
						<p id="ws-name-error" class="mt-1 text-sm text-red-600 dark:text-red-400" role="alert">
							{nameError}
						</p>
					{/if}
				</div>
			</div>

			<div class="flex justify-end gap-3 mt-8">
				<button
					type="button"
					on:click={handleCancel}
					class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 transition-colors"
				>
					{parent.buttonTextCancel}
				</button>
				<button
					type="submit"
					disabled={!isFormValid || submitting}
					class="px-4 py-2 rounded-xl text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
				>
					{submitting ? 'Creating…' : submitLabel}
				</button>
			</div>
		</form>
	</div>
{/if}
