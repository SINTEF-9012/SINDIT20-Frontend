<script lang="ts">
	// The error page inside the app's layout (F18.3): the status, a short message and a way back
	// to the start page. It shows what SvelteKit hands it and calls nothing itself.
	import { page } from '$app/stores';

	$: status = $page.status;
	$: notFound = status === 404;
	$: title = notFound ? 'Page not found' : 'Something went wrong';
	$: message = notFound
		? "This page doesn't exist or isn't available here."
		: $page.error?.message || 'The page could not be shown.';
</script>

<!-- Named in the title too, so screen readers announce it after a client-side navigation -->
<svelte:head><title>{status}: {title}</title></svelte:head>

<div class="flex-1 flex items-center justify-center px-8 py-16 bg-slate-50 dark:bg-slate-900">
	<div class="max-w-xl text-center">
		<p class="text-6xl md:text-7xl font-bold text-blue-700 dark:text-blue-300">{status}</p>
		<h1 class="mt-4 text-2xl md:text-3xl font-semibold text-gray-900 dark:text-white">
			{title}
		</h1>
		<p class="mt-4 text-lg text-gray-700 dark:text-gray-200">{message}</p>
		<a href="/" class="btn bg-primary-700 text-white mt-8">Go to the start page</a>
	</div>
</div>
