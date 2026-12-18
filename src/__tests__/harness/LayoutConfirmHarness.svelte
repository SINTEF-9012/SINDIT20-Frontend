<script lang="ts">
	// The root layout with a page that opens a confirmation dialog.
	import Layout from '../../routes/+layout.svelte';
	import ConfirmProbe from './ConfirmProbe.svelte';

	export let title: string;
	export let message: string;
</script>

<Layout>
	<ConfirmProbe {title} {message} />
</Layout>
