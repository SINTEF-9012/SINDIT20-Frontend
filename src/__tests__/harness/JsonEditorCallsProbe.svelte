<script context="module" lang="ts">
	// What the page asked the editor to do, in order, and an error for select() to fail with
	export const editorProbe = {
		calls: [] as { method: string; arg: unknown }[],
		selectError: null as Error | null
	};
</script>

<script lang="ts">
	// Stands in for svelte-jsoneditor's JSONEditor and records the page's calls to it.
	export let content: { json?: unknown; text?: string } | undefined = undefined;
	const record = (method: string, arg: unknown) => editorProbe.calls.push({ method, arg });
	export const collapse = async (path: unknown) => void record('collapse', path);
	export const expand = async (path: unknown) => void record('expand', path);
	export const scrollTo = async (path: unknown) => void record('scrollTo', path);
	export const select = async (selection: unknown) => {
		record('select', selection);
		if (editorProbe.selectError) throw editorProbe.selectError;
	};
</script>

<pre data-testid="inspector">{JSON.stringify(content?.json ?? null)}</pre>
