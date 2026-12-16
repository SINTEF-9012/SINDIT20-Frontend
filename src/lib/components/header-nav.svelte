<script lang="ts">
	// The header's page links. The root layout shows one copy on wide screens, between the logo
	// and the controls, and one on narrow screens, on its own row after the controls: the copy
	// shown is the one in the DOM where it is seen, so Tab follows the visual order (F14.6).
	// `data-header-nav` marks both for `keepHeaderNavFocus` ($lib/header-nav-focus).
	import {
		BriefcaseIcon,
		LinkIcon,
		Share2Icon,
		InfoIcon,
		GlobeIcon,
		KeyIcon
	} from 'svelte-feather-icons';
	import { page } from '$app/stores';

	export let authenticated: boolean;
	let className = '';
	export { className as class };
</script>

<nav
	data-header-nav
	class="{className} gap-1 text-sm text-gray-600 dark:text-gray-400 overflow-x-auto hide-scrollbar"
>
	{#if authenticated}
		<a
			href="/workspaces"
			class="flex items-center gap-2 py-4 px-3 rounded-md transition-all duration-200 focus:outline-none whitespace-nowrap hover:text-black hover:bg-gray-100 dark:hover:text-white dark:hover:bg-slate-800
			{$page?.url?.pathname?.startsWith('/workspaces') ? 'text-black dark:text-white' : ''}"
		>
			<BriefcaseIcon class="w-4 h-4" />
			Workspaces
		</a>
		<a
			href="/connections"
			class="flex items-center gap-2 py-4 px-3 rounded-md transition-all duration-200 focus:outline-none whitespace-nowrap hover:text-black hover:bg-gray-100 dark:hover:text-white dark:hover:bg-slate-800
			{$page?.url?.pathname?.startsWith('/connections') ? 'text-black dark:text-white' : ''}"
		>
			<LinkIcon class="w-4 h-4" />
			Connections
		</a>
		<a
			href="/canvas"
			class="flex items-center gap-2 py-4 px-3 rounded-md transition-all duration-200 focus:outline-none whitespace-nowrap hover:text-black hover:bg-gray-100 dark:hover:text-white dark:hover:bg-slate-800
			{$page?.url?.pathname?.startsWith('/canvas') ? 'text-black dark:text-white' : ''}"
		>
			<Share2Icon class="w-4 h-4" />
			Knowledge Graph
		</a>
		<a
			href="/dataspaces"
			class="flex items-center gap-2 py-4 px-3 rounded-md transition-all duration-200 focus:outline-none whitespace-nowrap hover:text-black hover:bg-gray-100 dark:hover:text-white dark:hover:bg-slate-800
			{$page?.url?.pathname?.startsWith('/dataspaces') ? 'text-black dark:text-white' : ''}"
		>
			<GlobeIcon class="w-4 h-4" />
			Dataspaces
		</a>
		<a
			href="/vault"
			class="flex items-center gap-2 py-4 px-3 rounded-md transition-all duration-200 focus:outline-none whitespace-nowrap hover:text-black hover:bg-gray-100 dark:hover:text-white dark:hover:bg-slate-800
			{$page?.url?.pathname?.startsWith('/vault') ? 'text-black dark:text-white' : ''}"
		>
			<KeyIcon class="w-4 h-4" />
			Vault
		</a>
	{/if}
	<a
		href="/about"
		class="flex items-center gap-2 py-4 px-3 rounded-md transition-all duration-200 focus:outline-none whitespace-nowrap hover:text-black hover:bg-gray-100 dark:hover:text-white dark:hover:bg-slate-800
			{$page?.url?.pathname?.startsWith('/about') ? 'text-black dark:text-white' : ''}"
	>
		<InfoIcon class="w-4 h-4" />
		About
	</a>
</nav>

<style>
	.hide-scrollbar::-webkit-scrollbar {
		display: none;
	}
	.hide-scrollbar {
		-ms-overflow-style: none;
		scrollbar-width: none;
	}
</style>
