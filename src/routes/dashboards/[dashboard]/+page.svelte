<script lang="ts">
	import { page } from '$app/stores';
</script>

<svelte:head><title>{$page.params.dashboard} – Dashboards – SINDIT</title></svelte:head>

<div>
	<h1 class="text-4xl">{$page.params.dashboard}</h1>
	<br />
	<div>
		<h2>Dashboard content</h2>
	</div>
</div>
