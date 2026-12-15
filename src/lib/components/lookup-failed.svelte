<script lang="ts">
	// A suggestion list that could not be loaded (F10.1): said quietly under its field, with why
	// and that the value can still be typed; the form stays usable
	export let id: string;
	// What could not be loaded, e.g. "Vault paths"
	export let what: string;
	// Why (`lookupFailureText`)
	export let reason: string;
	// What can be typed instead, e.g. "a path"
	export let typed: string;

	// The reason as a sentence: a status ("The request failed (500)") has no full stop
	$: sentence = /[.!?]$/.test(reason.trim()) ? reason.trim() : `${reason.trim()}.`;
</script>

<p {id} class="mt-1 text-xs text-slate-500 dark:text-slate-400">
	{what} could not be loaded. {sentence} You can still type {typed}.
</p>
