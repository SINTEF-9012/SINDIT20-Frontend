<script lang="ts">
	// Stands in for the canvas's RightPanel (F19.1): open, its actions are 64 px high
	import { rightPanelState } from '$lib/stores';

	export let actionsHeight = 0;
	$: actionsHeight = $rightPanelState.type !== null ? 64 : 0;
</script>
