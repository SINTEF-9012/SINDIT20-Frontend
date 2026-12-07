<script lang="ts">
	// The root layout with a page that hands the layout's states to the test.
	import Layout from '../../routes/+layout.svelte';
	import LayoutProbe from './LayoutProbe.svelte';
	import type { SessionStates } from '$lib/session-state';

	export let onStates: (states: SessionStates) => void;
</script>

<Layout>
	<LayoutProbe {onStates} />
</Layout>
