<script lang="ts">
	// The header's page links. The root layout shows one copy on wide screens, between the logo
	// and the controls, and one on narrower ones, on its own row after the controls: the copy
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
	/** The narrow copy: its links wrap onto more rows, each row lower (F18.13). */
	export let wrap = false;
	/** The narrow copy's id: below 500 px the Menu button shows and hides it (F19.3). */
	export let id: string | undefined = undefined;
	let className = '';
	export { className as class };

	$: linkClass = `flex items-center gap-2 ${wrap ? 'py-2 px-2' : 'py-4 px-3'} rounded-md transition-all duration-200 focus:outline-none whitespace-nowrap hover:text-black hover:bg-gray-100 dark:hover:text-white dark:hover:bg-slate-800`;
	const current = (pathname: string | undefined, href: string) =>
		pathname?.startsWith(href) ? 'text-black dark:text-white' : '';
</script>

<nav
	{id}
	data-header-nav
	class="{className} {wrap
		? 'flex-wrap pb-1'
		: 'overflow-x-auto hide-scrollbar'} gap-1 text-sm text-gray-600 dark:text-gray-400"
>
	{#if authenticated}
		<a href="/workspaces" class="{linkClass} {current($page?.url?.pathname, '/workspaces')}">
			<BriefcaseIcon class="w-4 h-4" />
			Workspaces
		</a>
		<a href="/connections" class="{linkClass} {current($page?.url?.pathname, '/connections')}">
			<LinkIcon class="w-4 h-4" />
			Connections
		</a>
		<a href="/canvas" class="{linkClass} {current($page?.url?.pathname, '/canvas')}">
			<Share2Icon class="w-4 h-4" />
			Knowledge Graph
		</a>
		<a href="/dataspaces" class="{linkClass} {current($page?.url?.pathname, '/dataspaces')}">
			<GlobeIcon class="w-4 h-4" />
			Dataspaces
		</a>
		<a href="/vault" class="{linkClass} {current($page?.url?.pathname, '/vault')}">
			<KeyIcon class="w-4 h-4" />
			Vault
		</a>
	{/if}
	<a href="/about" class="{linkClass} {current($page?.url?.pathname, '/about')}">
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
