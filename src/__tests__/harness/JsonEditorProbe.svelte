<script lang="ts">
	// Stands in for svelte-jsoneditor's JSONEditor: shows the document it was given as text.
	export let content: { json?: unknown; text?: string } | undefined = undefined;
</script>

<pre data-testid="inspector">{JSON.stringify(content?.json ?? null)}</pre>
