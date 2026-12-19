<script lang="ts">
	import '../app.postcss';
	import { Avatar } from '@skeletonlabs/skeleton';
	import { LightSwitch, focusTrap } from '@skeletonlabs/skeleton';
	import { initializeStores, getModalStore, Modal } from '@skeletonlabs/skeleton';
	import Toaster from '$lib/components/toaster.svelte';
	import { setToastState, getToastState } from '$lib/components/states/toast-state.svelte';
	import { setNodesState, getNodesState } from '$lib/components/states/nodes-state.svelte';
	import {
		setConnectionsState,
		getConnectionsState
	} from '$lib/components/states/connections.svelte';
	import { setPropertiesState, getPropertiesState } from '$lib/components/states/properties.svelte';
	import { setLinksState, getLinksState } from '$lib/components/states/links-state.svelte';
	import { setDataspacesState } from '$lib/components/states/dataspace-state.svelte';
	import type { ModalComponent } from '@skeletonlabs/skeleton';
	import {
		backendHealth,
		isBackendRunning,
		isWorkspaceSelected,
		selectedWorkspace
	} from '$lib/stores';
	import { getCurrentWorkspace, checkBackendRunningStatus } from '$lib/utils';
	import { onDestroy, onMount, tick } from 'svelte';
	import { goto } from '$app/navigation';
	import {
		setAuthState,
		getAuthState,
		storedProfileUsername
	} from '$lib/components/states/auth.svelte';
	import {
		setSessionState,
		currentScope,
		isCurrentScope,
		isCurrentOrTabScope,
		setWorkspaceUnconfirmed,
		endLogin
	} from '$lib/session-state';
	import { clearTabWorkspace, tabWorkspaceUri } from '$lib/tab-workspace';
	import { loadPage, reloadPage } from '$lib/reload-page';
	import { storedPinsSignIn } from '$lib/utils/canvas-pins';
	import { get } from 'svelte/store';
	import { BriefcaseIcon, LogInIcon, MenuIcon, XIcon } from 'svelte-feather-icons';
	import HeaderNav from '$lib/components/header-nav.svelte';
	import { WIDE_HEADER_QUERY, MENU_HEADER_QUERY, keepHeaderNavFocus } from '$lib/header-nav-focus';
	import { env } from '$env/dynamic/public';
	import { browser } from '$app/environment';
	import SignInHint from '$lib/components/sign-in-hint.svelte';
	import type { LayoutData } from './$types';

	// From +layout.ts: whether the page needs a sign-in (F14.8)
	export let data: LayoutData = { signInRequired: false };

	// Version from package.json (injected at build time)
	const APP_VERSION = __APP_VERSION__;

	// Keycloak configuration
	const useKeycloak = env.PUBLIC_USE_KEYCLOAK === 'true';
	const keycloakAccountUrl = env.PUBLIC_KEYCLOAK_ACCOUNT_URL;

	// Poll backend health every 10 seconds
	let healthCheckInterval: ReturnType<typeof setInterval> | null = null;

	// Initialize Stores
	initializeStores();

	// Initialize Toast State
	setToastState();
	const toastState = getToastState();

	// Initialize Nodes State
	setNodesState();
	const nodesState = getNodesState();

	// Initialize Connections State
	setConnectionsState();
	const connectionsState = getConnectionsState();

	// Initialize Properties State
	setPropertiesState();
	const propertiesState = getPropertiesState();

	// Initialize Links State
	setLinksState();
	const linksState = getLinksState();

	// Initialize Dataspaces State
	const dataspacesState = setDataspacesState();

	// Initialize Auth State
	setAuthState();
	const authState = getAuthState();

	// Svelte store references for reactivity
	const authUser = authState.user;
	const isAuthenticated = authState.isAuthenticated;
	const authError = authState.error;
	const credentialsRefused = authState.credentialsRefused;

	const modalStore = getModalStore();

	// Sign-out and workspace switch clear every user- and workspace-scoped state (FE-04)
	const session = setSessionState(
		{ nodesState, propertiesState, connectionsState, linksState, dataspacesState, toastState },
		() => {
			// Modals may show or act on the previous session's or workspace's data
			modalStore.clear();
		}
	);

	// Modals
	import CreateNewConnection from '$lib/modals/create-new-connection.svelte';
	import UpdateConnection from '$lib/modals/update-connection.svelte';
	import CreateNewDataspace from '$lib/modals/create-new-dataspace.svelte';
	import UpdateDataspace from '$lib/modals/update-dataspace.svelte';
	import CreateNew from '$lib/modals/create-new.svelte';
	import { returnFocusOnDestroy, tabFromDialog } from '$lib/utils/focus';
	import PublishToDataspace from '$lib/modals/publish-to-dataspace.svelte';

	const modalRegistry: Record<string, ModalComponent> = {
		createNewConnection: { ref: CreateNewConnection },
		updateConnection: { ref: UpdateConnection },
		createNewDataspace: { ref: CreateNewDataspace },
		updateDataspace: { ref: UpdateDataspace },
		createNew: { ref: CreateNew },
		publishToDataspace: { ref: PublishToDataspace }
	};

	let hasLoadedWorkspace = false;

	// Reactive statement: Load workspace info when backend is ready and authenticated
	$: if ($isBackendRunning && $isAuthenticated && !hasLoadedWorkspace) {
		const scope = currentScope();
		getCurrentWorkspace().then((workspace) => {
			// Not if the session ended meanwhile: the next one loads its own workspace (a lookup
			// that gave the tab its first workspace starts a new scope itself)
			if (isCurrentScope(scope) || workspace.name) hasLoadedWorkspace = true;
		});
	}

	// Forced sign-out when an API call gets a 401 (e.g. after a backend restart). Transient
	// failures (502, 504, network) don't come here and keep the session (F1.4b).
	function handleUnauthorized() {
		endSession();
		authState.signOut();
	}

	// The backend refused the tab's workspace (X-Workspace): it was deleted, or another account
	// signed in in this browser. The tab falls back to the account's default workspace: its
	// data is cleared and writes wait until the lookup names the default (X-06).
	function handleWorkspaceRefused(event: Event) {
		const uri = (event as CustomEvent<{ uri?: string }>).detail?.uri;
		// Only once per workspace: other requests refused with it come here too
		if (!uri || tabWorkspaceUri() !== uri) return;
		// The browser's sign-in is no longer the one this tab started with (another tab signed
		// in or out)
		if (authState.pinsSignIn !== storedPinsSignIn()) {
			reloadForOtherSignIn();
			return;
		}
		const name = get(selectedWorkspace);
		clearTabWorkspace();
		session.reset('workspace');
		selectedWorkspace.set('');
		isWorkspaceSelected.set(false);
		setWorkspaceUnconfirmed(true);
		// One message on the tab's next request and after a reload (F17.6): it names the refused
		// workspace if the tab knows it (not after a reload: the tab keeps only its URI) and the
		// one the tab moved to, once the lookup has named it. None if this session's scope ended
		// meanwhile (a sign-out, another sign-in, a switch); the lookup's own new scope for the
		// tab's first workspace doesn't count
		const scope = currentScope();
		const gone = `${name ? `The workspace "${name}"` : 'The workspace of this tab'} is no longer available (deleted, or another account signed in).`;
		getCurrentWorkspace().then((fallback) => {
			if (!isCurrentOrTabScope(scope)) return;
			toastState.add(
				'Workspace not available',
				fallback.name
					? `${gone} This tab now uses "${fallback.name}".`
					: `${gone} Your default workspace could not be confirmed yet.`,
				'error'
			);
		});
	}

	// Another tab signed in or out: what this tab shows, also on its own pages, belongs to the
	// earlier sign-in, so the page is loaded again for the current one, starting at its default
	// workspace, or (signed out) the start page is (F10.5, owner decision 2026-12-14: a reload,
	// not a notice). Answers still on their way, a 401 too, no longer sign anyone out, and no
	// request is sent until the page goes, not by the pages loading again for the new scope
	// (`endLogin`) nor by the health check (F16.1). Once: the page is going away.
	let reloading = false;
	function reloadForOtherSignIn() {
		if (reloading) return;
		reloading = true;
		endLogin();
		if (healthCheckInterval) clearInterval(healthCheckInterval);
		healthCheckInterval = null;
		clearTabWorkspace();
		session.reset('workspace');
		if (storedProfileUsername() === null) loadPage('/');
		else reloadPage();
	}
	const stopWatchingOtherTabs = authState.watchOtherTabs(reloadForOtherSignIn);

	// The page left for another tab's sign-in, shown again from the browser's back-forward cache:
	// it sends nothing (F16.1), so it is loaded again for the browser's current sign-in
	function onPageShow(event: PageTransitionEvent) {
		if (event.persisted && reloading) reloadPage();
	}

	// Clears the previous session's data, so whoever signs in next starts empty; that
	// includes the sign-in form, which must not offer the previous account's credentials
	function endSession() {
		session.reset('sign-out');
		hasLoadedWorkspace = false;
		signInEmail = '';
		signInPassword = '';
		signInError = '';
		signInRefused = false;
		signInNotice = '';
		signInLoading = false;
		showSignInModal = false;
		showLogoutModal = false;
	}

	// Crossing the header's breakpoint swaps its two navs; focus in one goes to the other (F14.6)
	let wideHeader: MediaQueryList | null = null;
	const onHeaderBreakpoint = () => {
		keepHeaderNavFocus(document, headerFocus());
		if (document.activeElement !== document.body) headerBlurred = null;
	};
	// The header control the browser blurred without a new target: as the window crossed a
	// breakpoint and hid it, often before the media query's change event (F19.3)
	let headerBlurred: Element | null = null;
	/** The element with the focus, or the header control just blurred and hidden. */
	function headerFocus(): Element | null {
		const active = document.activeElement;
		if (active && active !== document.body) return active;
		return headerBlurred && headerBlurred.getClientRects().length === 0 ? headerBlurred : null;
	}

	// Below 500 px the header is one row: the narrow navigation's links lie behind the Menu
	// button, which opens them as a list over the page, below the header (F19.3). Escape, a link,
	// a click or the focus elsewhere closes the list; Escape gives the focus back to the button.
	const MENU_ID = 'header-menu';
	let menuOpen = false;
	let menuButton: HTMLButtonElement | null = null;
	let menuHeader: MediaQueryList | null = null;
	const menuNav = () => document.getElementById(MENU_ID);
	const inMenu = (target: EventTarget | null) =>
		target instanceof Node && (!!menuButton?.contains(target) || !!menuNav()?.contains(target));
	function closeMenu(returnFocus = false) {
		menuOpen = false;
		if (returnFocus) menuButton?.focus();
	}
	function onHeaderKeydown(event: KeyboardEvent) {
		if (event.key !== 'Escape' || !menuOpen) return;
		closeMenu(inMenu(document.activeElement));
		// Only the list closes, not a side panel of the page too
		event.stopPropagation();
	}
	function onHeaderClick(event: MouseEvent) {
		const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
		if (menuOpen && link && menuNav()?.contains(link)) closeMenu();
	}
	// Tab past the last link: the list doesn't stay open over the page the focus went to
	function onHeaderFocusout(event: FocusEvent) {
		headerBlurred = event.relatedTarget ? null : (event.target as Element);
		if (menuOpen && event.relatedTarget && !inMenu(event.relatedTarget)) closeMenu();
	}
	// Caught on the way down (capture), as the canvas's nodes and edges stop their clicks; the path
	// as dispatched, as the button's icon, the click's target, is replaced as it opens the list
	function onWindowClick(event: MouseEvent) {
		// A click elsewhere took the focus away, not a breakpoint
		headerBlurred = null;
		if (menuOpen && !event.composedPath().some((node) => node === menuButton || node === menuNav()))
			closeMenu();
	}
	// The window crosses 500 px: the list closes. A header link that had the focus (of either nav:
	// from a wide window the `xl` handler finds its narrow copy hidden) hands it to the Menu button;
	// the Menu button, hidden now, to the first link of the nav shown
	function onMenuBreakpoint() {
		const active = headerFocus();
		const fromLink = !!active?.closest('nav[data-header-nav]');
		const fromMenu = !!menuButton && active === menuButton;
		menuOpen = false;
		if (menuHeader?.matches) {
			if (fromLink) menuButton?.focus();
		} else if (fromMenu) {
			const navs = Array.from(document.querySelectorAll('nav[data-header-nav]'));
			const shown = wideHeader?.matches ? navs.find((nav) => nav.id !== MENU_ID) : menuNav();
			shown?.querySelector<HTMLElement>('a[href]')?.focus();
		}
		if (document.activeElement !== document.body) headerBlurred = null;
	}
	// Focused on opening, also where a click doesn't focus a button (Safari), so Escape reaches the
	// header and not the page
	function toggleMenu() {
		menuOpen = !menuOpen;
		if (menuOpen) menuButton?.focus();
	}
	$: narrowNavClass = `flex w-full px-1 sm:px-6 xl:hidden bg-white dark:bg-slate-900 ${
		menuOpen
			? 'max-[499px]:absolute max-[499px]:top-full max-[499px]:inset-x-0 max-[499px]:flex-col max-[499px]:flex-nowrap max-[499px]:max-h-[calc(100vh-3.5rem)] max-[499px]:supports-[height:100dvh]:max-h-[calc(100dvh-3.5rem)] max-[499px]:overflow-y-auto max-[499px]:px-3 max-[499px]:py-2 max-[499px]:border-b max-[499px]:border-gray-200 max-[499px]:dark:border-slate-800 max-[499px]:shadow-lg'
			: 'max-[499px]:hidden'
	}`;

	onMount(async () => {
		// Check backend health initially
		checkBackendRunningStatus();

		// Start periodic health check
		healthCheckInterval = setInterval(() => {
			checkBackendRunningStatus();
		}, 10000); // Check every 10 seconds

		window.addEventListener('sindit:unauthorized', handleUnauthorized);
		window.addEventListener('sindit:workspace-refused', handleWorkspaceRefused);
		window.addEventListener('pageshow', onPageShow);
		wideHeader = window.matchMedia(WIDE_HEADER_QUERY);
		wideHeader.addEventListener('change', onHeaderBreakpoint);
		menuHeader = window.matchMedia(MENU_HEADER_QUERY);
		menuHeader.addEventListener('change', onMenuBreakpoint);

		// The profile stored before this version counted as signed out (F11.5, owner decision
		// 2026-12-14): the start page with the sign-in dialog, saying why
		if (authState.signInAfterUpdate) {
			signInNotice = SIGN_IN_AFTER_UPDATE;
			showSignInModal = true;
			// Released at the start page only; if the navigation fails, the start page is loaded
			// (the notice goes then: the profile is already removed)
			if (holdPage)
				Promise.resolve(goto('/', { replaceState: true })).then(
					() => {
						if (window.location.pathname === '/') holdPage = false;
						else loadPage('/');
					},
					() => loadPage('/')
				);
		}
	});

	onDestroy(() => {
		// Clear health check interval
		if (healthCheckInterval) {
			clearInterval(healthCheckInterval);
		}
		if (typeof window !== 'undefined') {
			window.removeEventListener('sindit:unauthorized', handleUnauthorized);
			window.removeEventListener('sindit:workspace-refused', handleWorkspaceRefused);
			window.removeEventListener('pageshow', onPageShow);
			wideHeader?.removeEventListener('change', onHeaderBreakpoint);
			menuHeader?.removeEventListener('change', onMenuBreakpoint);
		}
		stopWatchingOtherTabs();
		toastState.destroy();
		nodesState.destroy();
		connectionsState.destroy();
		propertiesState.destroy();
		linksState.destroy();
	});

	let showSignInModal = false;
	// The button that opened the sign-in dialog; it gets the focus back when the dialog closes
	let signInOpener: HTMLElement | null = null;
	let showLogoutModal = false;
	// The button that opened the account dialog; it gets the focus back when the dialog closes
	let accountOpener: HTMLElement | null = null;
	let signInEmail = '';
	let signInPassword = '';
	let signInError = '';
	// The shown error says the username or password was refused: both fields are marked
	// invalid (F18.9); other failures (the sign-in service down) are no fault of the fields
	let signInRefused = false;
	// Whether the shown error has been announced: it is an alert only the first time the dialog
	// shows it, so closing and opening the dialog again doesn't announce the same failure (F18.9)
	let signInErrorAnnounced = false;
	let signInLoading = false;
	// The dialog's password field: a failed sign-in puts the focus back there (F18.7)
	let signInPasswordField: HTMLInputElement | null = null;
	// Why the sign-in dialog opened by itself, shown in it until a sign-in succeeds
	const SIGN_IN_AFTER_UPDATE =
		'SINDIT was updated, so this browser needs a new sign-in. Please sign in again.';
	let signInNotice = '';
	// Not the page the tab was loaded at while it goes to the start page: that page would already
	// send its requests for a sign-in the tab no longer shows (F11.5)
	let holdPage = authState.signInAfterUpdate && window.location.pathname !== '/';
	// Signed out, a page that shows the account's data is not shown, so it sends nothing the proxy
	// refuses; a hint to sign in is (F14.8). A restored profile counts as signed in, so the page
	// loads while the session check runs, as before. The server renders the page as before.
	$: signInFirst = browser && !$authUser && !!data?.signInRequired;

	function openSignIn(opener: HTMLElement) {
		signInOpener = opener;
		showSignInModal = true;
	}

	// Use $authError, $authLoading, $isAuthenticated for reactivity

	// The error's role is set as it is inserted, never changed while it is shown: an alert the
	// first time a failure is shown, a plain description of the fields after that (F18.9)
	function announceOnce(node: HTMLElement) {
		if (signInErrorAnnounced) return;
		node.setAttribute('role', 'alert');
		signInErrorAnnounced = true;
	}

	function handleSignInSubmit() {
		// The page is going away for another tab's sign-in: no sign-in of its own (F16.1)
		if (reloading) return;
		signInError = '';
		signInRefused = false;
		signInLoading = true;

		authState.signIn(signInEmail, signInPassword).then(() => {
			signInLoading = false;
			if ($isAuthenticated) {
				// The password is not kept once it has been used
				signInPassword = '';
				signInNotice = '';
				holdPage = false;
				showSignInModal = false;
				goto('/workspaces');
			} else {
				// Auth failed - check the error from the store
				let errorMessage = $authError || 'Sign-in failed';

				// Add helpful guidance when Keycloak refused the username or password (not when
				// the sign-in service is down)
				if (useKeycloak && $credentialsRefused) {
					errorMessage =
						'Invalid username or password. If you forgot your password, use the "Manage account" link below.';
				}

				signInErrorAnnounced = false;
				signInError = errorMessage;
				signInRefused = $credentialsRefused;
				// The disabled submit button lost the focus to the page: back into the dialog, so
				// Escape and Tab work and the password can be typed again. A field that kept the
				// focus keeps it; a dialog closed meanwhile takes none (F18.7)
				tick().then(() => {
					const dialog = signInPasswordField?.closest('[role="dialog"]');
					if (dialog && !dialog.contains(document.activeElement)) signInPasswordField?.focus();
				});
			}
		});
	}

	function handleLogout() {
		// The page is going away for another tab's sign-in: its sign-out would remove that one's
		// profile and end its session (F16.1)
		if (reloading) return;
		endSession();
		authState.signOut();
		showLogoutModal = false;
		goto('/');
	}
</script>

<svelte:window on:click|capture={onWindowClick} />

<!-- Toaster for messages-->
<Toaster />

<!-- Modals. Confirmation dialogs take the theme's text colours (F17.5, F17.8). -->
<Modal components={modalRegistry} />

<!-- App Layout with Modern Design -->
<!-- The visible height (dvh) where the browser knows it, so the footer below the page stays in view
     when a phone's browser shows its address bar (F18.13) -->
<div
	class="h-screen supports-[height:100dvh]:h-dvh flex flex-col bg-white dark:bg-slate-900 overflow-hidden"
>
	<!-- Header -->
	<!-- Escape and clicks reach the header from the Menu button and the links, which take the focus.
	     Below 500 px it lies over the footer, so the open list does too (F19.3) -->
	<!-- svelte-ignore a11y-no-static-element-interactions -->
	<header
		class="sticky top-0 z-50 max-[499px]:z-[60] bg-white dark:bg-slate-900 border-b border-gray-200 dark:border-slate-800 px-0 flex flex-wrap xl:flex-nowrap items-center justify-between pt-3 max-[499px]:py-2 xl:pt-0 xl:h-20"
		on:keydown={onHeaderKeydown}
		on:click={onHeaderClick}
		on:focusout={onHeaderFocusout}
	>
		<!-- Left: Logo. In dark mode inverted and turned back to its hues: light blue and teal (F18.2) -->
		<a
			href="/"
			class="flex items-center gap-2 flex-shrink-0 min-w-0 px-3 max-[499px]:pr-0 sm:px-8"
			aria-label="Sindit Home"
		>
			<img
				src="/logo/sindit_logo_bg_removed.png"
				alt="Sindit Logo"
				class="max-h-8 w-auto block dark:invert dark:hue-rotate-180"
			/>
		</a>
		<!-- Center: Navigation Tabs (wide screens: from 1280 px the logo, the links and the controls
		     fit on one row, F18.13) -->
		<HeaderNav authenticated={$isAuthenticated} class="hidden xl:flex" />
		<!-- Right: LightSwitch, and the Avatar or the Sign in button; closer together below 500 px, where
		     they share the row with the Menu button (F19.3) -->
		<div class="flex items-center gap-2 sm:gap-4 flex-shrink-0 px-3 max-[499px]:pl-0 sm:px-8">
			<div
				class="p-2 max-[499px]:p-1 rounded-md hover:bg-gray-100 dark:hover:bg-slate-800 transition-colors duration-200"
			>
				<LightSwitch class="text-gray-500 dark:text-gray-400" />
			</div>
			{#if $isAuthenticated}
				<button
					class="focus:outline-none"
					aria-label="Account"
					on:click={(e) => {
						accountOpener = e.currentTarget;
						showLogoutModal = true;
					}}
				>
					<Avatar
						initials={$authUser
							? ($authUser.full_name || $authUser.username || 'U')[0].toUpperCase()
							: 'U'}
						background="bg-gradient-to-r from-gray-600 to-gray-800 text-white"
						fill="fill-white"
						border="border border-gray-200 dark:border-slate-700"
						rounded="rounded-full"
						width="w-8"
						class="hover:ring-2 hover:ring-gray-200 dark:hover:ring-slate-700 transition-all duration-200"
					/>
				</button>
			{:else}
				<!-- Visible text, not an avatar: a new user doesn't guess that the "U" opens the sign-in (F14.5) -->
				<button
					class="flex items-center gap-2 py-2 px-3 max-[499px]:px-2 rounded-md text-sm font-medium whitespace-nowrap border border-gray-200 dark:border-slate-700 text-gray-700 dark:text-gray-300 hover:text-black hover:bg-gray-100 dark:hover:text-white dark:hover:bg-slate-800 transition-all duration-200"
					aria-label="Sign in"
					on:click={(e) => openSignIn(e.currentTarget)}
				>
					<LogInIcon class="w-4 h-4" />
					Sign in
				</button>
			{/if}
			<!-- Below 500 px: the page links, after the controls as on screen (F19.3) -->
			<button
				bind:this={menuButton}
				class="hidden max-[499px]:inline-flex items-center justify-center p-2 rounded-md border border-gray-200 dark:border-slate-700 text-gray-600 dark:text-gray-400 hover:text-black hover:bg-gray-100 dark:hover:text-white dark:hover:bg-slate-800 transition-all duration-200"
				aria-label="Menu"
				aria-expanded={menuOpen}
				aria-controls={MENU_ID}
				on:click={toggleMenu}
			>
				{#if menuOpen}
					<XIcon class="w-5 h-5" />
				{:else}
					<MenuIcon class="w-5 h-5" />
				{/if}
			</button>
		</div>
		<!-- Narrow screens: the navigation on its own row, after the controls in the DOM as on
		     screen, so Tab follows what is seen; CSS order would move it only visually (F14.6).
		     Its links wrap onto more rows where they don't fit on one (F18.13). Below 500 px the Menu
		     button shows them as a list over the page (F19.3) -->
		<HeaderNav authenticated={$isAuthenticated} wrap id={MENU_ID} class={narrowNavClass} />
	</header>

	<!-- Page Content -->
	<!-- Main Content Area -->
	<main class="flex-1 min-h-0 flex flex-col overflow-y-auto">
		{#if holdPage}
			<!-- Nothing: the start page comes (F11.5) -->
		{:else if signInFirst}
			<SignInHint onSignIn={openSignIn} />
		{:else}
			<slot />
		{/if}
	</main>

	<!-- Footer with workspace and backend status. Below the page, not over it, so the page keeps
	     the room above it however tall the footer gets; its items wrap in narrow windows (F18.13).
	     Below 500 px one row of smaller items: the workspace name is cut shorter and the backend
	     status is a word, its whole text read out and in its tooltip (F19.3) -->
	<footer
		class="flex-shrink-0 flex flex-wrap max-[499px]:flex-nowrap items-center justify-between gap-2 px-3 sm:px-8 py-2 max-[499px]:py-1.5 sm:py-4 bg-white dark:bg-slate-900 border-t border-gray-200 dark:border-slate-800 z-50"
	>
		<div class="flex items-center gap-4 min-w-0 max-w-full">
			{#if $selectedWorkspace}
				<div
					class="flex items-center gap-3 max-[499px]:gap-2 min-w-0 max-w-full text-sm px-3 max-[499px]:px-2 py-2 max-[499px]:py-1 rounded-lg bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400 border border-blue-200 dark:border-blue-800"
				>
					<BriefcaseIcon class="w-4 h-4 flex-shrink-0" />
					<button
						on:click={() => goto('/canvas')}
						class="font-medium hover:underline transition-all duration-200 truncate min-w-0"
						title={$selectedWorkspace}
					>
						{$selectedWorkspace}
					</button>
				</div>
			{/if}
		</div>
		<div
			class="flex-shrink-0 flex items-center gap-3 text-sm px-3 max-[499px]:px-2 py-2 max-[499px]:py-1 rounded-lg bg-gray-50 dark:bg-gray-800/40 text-gray-700 dark:text-gray-300 border border-gray-200 dark:border-gray-700"
		>
			<span class="font-medium">v{APP_VERSION}</span>
		</div>
		<div class="flex-shrink-0 flex items-center gap-4">
			{#if $isBackendRunning}
				<div
					class="flex items-center gap-3 max-[499px]:gap-2 text-sm px-3 max-[499px]:px-2 py-2 max-[499px]:py-1 rounded-lg bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-400 border border-green-200 dark:border-green-800"
					title="Backend Healthy"
				>
					<div class="w-2.5 h-2.5 flex-shrink-0 bg-green-500 rounded-full"></div>
					<span class="font-medium max-[499px]:sr-only">Backend Healthy</span>
					<span class="font-medium hidden max-[499px]:inline" aria-hidden="true">Healthy</span>
				</div>
			{:else if $backendHealth === 'not-ready'}
				<div
					class="flex items-center gap-3 max-[499px]:gap-2 text-sm px-3 max-[499px]:px-2 py-2 max-[499px]:py-1 rounded-lg bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800"
					title="Backend not ready: database unavailable"
				>
					<div class="w-2.5 h-2.5 flex-shrink-0 bg-amber-500 rounded-full"></div>
					<span class="font-medium max-[499px]:sr-only"
						>Backend not ready: database unavailable</span
					>
					<span class="font-medium hidden max-[499px]:inline" aria-hidden="true">Not ready</span>
				</div>
			{:else}
				<div
					class="flex items-center gap-3 max-[499px]:gap-2 text-sm px-3 max-[499px]:px-2 py-2 max-[499px]:py-1 rounded-lg bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400 border border-red-200 dark:border-red-800"
					title="Backend offline"
				>
					<div class="w-2.5 h-2.5 flex-shrink-0 bg-red-500 rounded-full"></div>
					<span class="font-medium max-[499px]:sr-only">Backend offline</span>
					<span class="font-medium hidden max-[499px]:inline" aria-hidden="true">Offline</span>
				</div>
			{/if}
		</div>
	</footer>
</div>

<!-- Sign-in Modal -->
{#if showSignInModal && !$isAuthenticated}
	<!-- The backdrop closes the dialog on a click outside it; Escape closes it from any of its fields.
	     The dialog takes the focus of a click on its text (tabindex -1), so Escape still reaches the backdrop -->
	<div
		class="fixed inset-0 z-[120] flex items-center justify-center bg-black/40 backdrop-blur-sm animate-fade-in"
		role="presentation"
		on:click|self={() => (showSignInModal = false)}
		on:keydown={(e) => e.key === 'Escape' && (showSignInModal = false)}
	>
		<div
			class="bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-700 rounded-2xl shadow-2xl p-8 w-96 max-w-full flex flex-col gap-5 relative focus:outline-none"
			role="dialog"
			aria-modal="true"
			aria-labelledby="sign-in-title"
			tabindex="-1"
			use:returnFocusOnDestroy={signInOpener}
			use:focusTrap={true}
			use:tabFromDialog
		>
			<button
				class="absolute top-4 right-4 text-slate-500 hover:text-red-500"
				on:click={() => (showSignInModal = false)}
				aria-label="Close"
			>
				<svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"
					><path
						stroke-linecap="round"
						stroke-linejoin="round"
						stroke-width="2"
						d="M6 18L18 6M6 6l12 12"
					/></svg
				>
			</button>
			<h2 id="sign-in-title" class="text-2xl font-bold text-blue-700 dark:text-blue-200 mb-2">
				Sign In
			</h2>
			{#if signInNotice}
				<p class="text-sm text-blue-900 dark:text-blue-100" role="status">{signInNotice}</p>
			{/if}
			<form on:submit|preventDefault={handleSignInSubmit} class="flex flex-col gap-4">
				<label for="sign-in-username" class="text-sm font-medium text-blue-900 dark:text-blue-100"
					>Username</label
				>
				<input
					id="sign-in-username"
					name="username"
					class="input"
					type="text"
					placeholder="Username"
					bind:value={signInEmail}
					required
					autocomplete="username"
					aria-invalid={signInRefused || undefined}
					aria-describedby={signInError ? 'sign-in-error' : undefined}
					data-focusindex="0"
				/>
				<label for="sign-in-password" class="text-sm font-medium text-blue-900 dark:text-blue-100"
					>Password</label
				>
				<input
					id="sign-in-password"
					name="password"
					class="input"
					type="password"
					placeholder="Password"
					bind:value={signInPassword}
					bind:this={signInPasswordField}
					required
					autocomplete="current-password"
					aria-invalid={signInRefused || undefined}
					aria-describedby={signInError ? 'sign-in-error' : undefined}
				/>
				<!-- Inserted with its text for each failure, so a screen reader announces it once (F18.9) -->
				{#if signInError}
					<div
						id="sign-in-error"
						class="text-red-600 dark:text-red-400 text-sm font-medium"
						use:announceOnce
					>
						{signInError}
					</div>
				{/if}
				<button
					class="btn bg-primary-700 text-white w-full mt-2"
					type="submit"
					disabled={signInLoading}
				>
					{#if signInLoading}
						<svg
							class="animate-spin h-5 w-5 mr-3 text-white inline-block"
							xmlns="http://www.w3.org/2000/svg"
							fill="none"
							viewBox="0 0 24 24"
						>
							<circle
								class="opacity-25"
								cx="12"
								cy="12"
								r="10"
								stroke="currentColor"
								stroke-width="4"
							></circle>
							<path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path>
						</svg>
					{/if}
					Sign In
				</button>
			</form>
			{#if useKeycloak && keycloakAccountUrl}
				<div class="text-center text-sm text-gray-600 dark:text-gray-400">
					<a
						href={keycloakAccountUrl}
						target="_blank"
						rel="noopener noreferrer"
						class="text-blue-600 dark:text-blue-400 hover:underline"
					>
						Forgot password? Manage account
					</a>
				</div>
			{/if}
		</div>
		<style>
			.animate-fade-in {
				animation: fadeIn 0.2s;
			}
			@keyframes fadeIn {
				from {
					opacity: 0;
					transform: translateY(20px);
				}
				to {
					opacity: 1;
					transform: none;
				}
			}
			.input {
				color: #1e293b;
				background: #f8fafc;
				border: 1px solid #cbd5e1;
			}
			.dark .input {
				color: #f1f5f9;
				background: #1e293b;
				border: 1px solid #334155;
			}
			/* #475569: Skeleton brightens a focused input by 5 % */
			.input::placeholder {
				color: #475569;
				opacity: 1;
			}
			.dark .input::placeholder {
				color: #94a3b8;
				opacity: 1;
			}
		</style>
	</div>
{/if}

<!-- Logout Modal -->
{#if showLogoutModal && $isAuthenticated}
	<!-- The backdrop closes the dialog on a click outside it; Escape closes it from any of its controls.
	     The dialog takes the focus of a click on its text (tabindex -1), so Escape still reaches the backdrop -->
	<div
		class="fixed inset-0 z-[120] flex items-center justify-center bg-black/40 backdrop-blur-sm animate-fade-in"
		role="presentation"
		on:click|self={() => (showLogoutModal = false)}
		on:keydown={(e) => e.key === 'Escape' && (showLogoutModal = false)}
	>
		<div
			class="bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-700 rounded-2xl shadow-2xl p-8 w-80 max-w-full flex flex-col gap-5 relative focus:outline-none"
			role="dialog"
			aria-modal="true"
			aria-labelledby="account-title"
			tabindex="-1"
			use:returnFocusOnDestroy={accountOpener}
			use:focusTrap={true}
			use:tabFromDialog
		>
			<button
				class="absolute top-4 right-4 text-slate-500 hover:text-red-500"
				on:click={() => (showLogoutModal = false)}
				aria-label="Close"
			>
				<svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"
					><path
						stroke-linecap="round"
						stroke-linejoin="round"
						stroke-width="2"
						d="M6 18L18 6M6 6l12 12"
					/></svg
				>
			</button>
			<h2 id="account-title" class="text-xl font-bold text-blue-700 dark:text-blue-200 mb-2">
				Account
			</h2>
			<div class="text-blue-900 dark:text-blue-100 mb-4 flex flex-col gap-1">
				{#if $authUser?.full_name}
					<span class="font-semibold text-base">{$authUser.full_name}</span>
				{/if}
				<span class="text-sm text-slate-500 dark:text-slate-400"
					>Username: {$authUser?.username}</span
				>
				{#if $authUser?.email}
					<span class="text-sm text-slate-500 dark:text-slate-400">Email: {$authUser.email}</span>
				{/if}
			</div>
			{#if useKeycloak && keycloakAccountUrl}
				<a
					href={keycloakAccountUrl}
					target="_blank"
					rel="noopener noreferrer"
					class="w-full mb-2 inline-flex items-center justify-center px-4 py-2.5 rounded-lg font-medium transition-all duration-200 bg-transparent text-blue-700 dark:text-blue-300 border-2 border-blue-700 dark:border-blue-300 hover:bg-blue-50 dark:hover:bg-blue-900/30"
				>
					Manage Account
				</a>
			{/if}
			<button class="btn bg-primary-700 text-white w-full" on:click={handleLogout}>Log Out</button>
		</div>
		<style>
			.animate-fade-in {
				animation: fadeIn 0.2s;
			}
			@keyframes fadeIn {
				from {
					opacity: 0;
					transform: translateY(20px);
				}
				to {
					opacity: 1;
					transform: none;
				}
			}
		</style>
	</div>
{/if}
