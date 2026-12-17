<script lang="ts">
	// Stands in for a page: says whether the layout showed (mounted) it.
	import { onMount } from 'svelte';

	onMount(() => {
		document.body.dataset.pageMounted = 'true';
	});
</script>

<p>Page content</p>
