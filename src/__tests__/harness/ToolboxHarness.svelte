<script lang="ts">
	// The canvas's tools with the states they read (F18.12)
	import { setNodesState } from '$lib/components/states/nodes-state.svelte';
	import { setLinksState } from '$lib/components/states/links-state.svelte';
	import ToolboxSidebar from '../../routes/canvas/ToolboxSidebar.svelte';

	export let onCollapse: (() => void) | undefined = undefined;

	setNodesState();
	setLinksState();
</script>

<ToolboxSidebar {onCollapse} />
