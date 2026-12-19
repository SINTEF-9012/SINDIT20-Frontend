<script lang="ts">
	// The canvas's help, in its lower right: closed behind a "?" button, open by itself on the
	// browser's first canvas visit until about 10 s have passed or the user works with the graph.
	import { onDestroy, onMount } from 'svelte';
	import { CANVAS_HELP_AUTO_CLOSE_MS, firstCanvasHelpVisit } from '$lib/utils/canvas-help';

	/** The graph's element: a drag, zoom or click in it closes the help opened by itself. */
	export let graph: HTMLElement | undefined = undefined;

	const HELP = [
		{ key: 'Double-click node', desc: 'Pin/unpin node position' },
		{ key: 'Shift + drag', desc: 'Pin node in new position' },
		{ key: 'Drag pinned node', desc: 'Move its pin' },
		{ key: 'Drag unpinned node', desc: 'Move it; it stays unpinned' },
		{ key: 'Click canvas', desc: 'Close side panel' },
		{ key: 'Hover', desc: 'View node/link details (once the graph is still)' }
	];
	// Pointer and touch start every drag and click, the wheel every zoom; a click also comes
	// alone (assistive technology); caught before the graph's own handlers, which stop some
	const GRAPH_EVENTS = ['pointerdown', 'mousedown', 'touchstart', 'wheel', 'click'];

	let open = false;
	let wrapper: HTMLElement;
	let toggleButton: HTMLButtonElement;
	// Set while the help is open by itself (first visit): it closes at the timeout or the first
	// graph interaction; once the user has opened or closed it, it stays as they left it
	let autoCloseTimer: ReturnType<typeof setTimeout> | null = null;

	function stopAutoClose() {
		if (autoCloseTimer) clearTimeout(autoCloseTimer);
		autoCloseTimer = null;
	}

	function close() {
		stopAutoClose();
		if (!open) return;
		// The focus was in the box: keep it on the button instead of losing it with the box
		if (wrapper?.contains(document.activeElement) && document.activeElement !== toggleButton) {
			toggleButton?.focus();
		}
		open = false;
	}

	function toggle() {
		if (open) close();
		else open = true;
	}

	function onGraphInteraction() {
		if (autoCloseTimer) close();
	}

	function onKeydown(event: KeyboardEvent) {
		if (event.key !== 'Escape' || !open) return;
		close();
		// Escape in the help closes only the help, not the side panel too
		event.stopPropagation();
	}

	function onWindowKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape' && open) close();
	}

	let listenedTo: HTMLElement | undefined;
	function listen(target: HTMLElement | undefined) {
		if (target === listenedTo) return;
		for (const type of GRAPH_EVENTS)
			listenedTo?.removeEventListener(type, onGraphInteraction, { capture: true });
		listenedTo = target;
		for (const type of GRAPH_EVENTS)
			listenedTo?.addEventListener(type, onGraphInteraction, { capture: true, passive: true });
	}
	$: listen(graph);

	onMount(() => {
		if (firstCanvasHelpVisit()) {
			open = true;
			autoCloseTimer = setTimeout(close, CANVAS_HELP_AUTO_CLOSE_MS);
		}
	});

	onDestroy(() => {
		stopAutoClose();
		listen(undefined);
	});
</script>

<svelte:window on:keydown={onWindowKeydown} />

<!-- svelte-ignore a11y-no-static-element-interactions -->
<div class="canvas-help" bind:this={wrapper} on:keydown={onKeydown}>
	<!-- Before the box, so reading on after opening reaches the help; shown below it -->
	<button
		type="button"
		class="help-toggle"
		bind:this={toggleButton}
		aria-expanded={open}
		aria-controls="canvas-help"
		aria-label="Canvas help"
		title="Canvas help"
		on:click={toggle}
	>
		?
	</button>
	<div
		id="canvas-help"
		class="graph-help-overlay"
		role="region"
		aria-labelledby="canvas-help-title"
		hidden={!open}
	>
		<div class="help-header">
			<span id="canvas-help-title" class="help-title">Canvas help</span>
			<button type="button" class="help-close" aria-label="Close help" on:click={close}>
				&times;
			</button>
		</div>
		<!-- In a low canvas it scrolls; focusable, so the keyboard can scroll it too (F18.13) -->
		<!-- svelte-ignore a11y-no-noninteractive-tabindex -->
		<div class="help-content" role="group" aria-label="Canvas help instructions" tabindex="0">
			{#each HELP as item}
				<div class="help-item">
					<span class="help-key">{item.key}</span>
					<span class="help-desc">{item.desc}</span>
				</div>
			{/each}
		</div>
	</div>
</div>

<style>
	/* Above the graph (z-index 10), below a load failure's notice (20) */
	.canvas-help {
		position: absolute;
		bottom: 20px;
		right: 20px;
		z-index: 15;
		display: flex;
		flex-direction: column-reverse;
		align-items: flex-end;
		gap: 8px;
		/* In a low canvas the help scrolls instead of leaving it at the top (F18.13) */
		max-height: calc(100% - 40px);
		/* The strip beside the "?" button stays part of the graph */
		pointer-events: none;
	}

	.graph-help-overlay,
	.help-toggle {
		pointer-events: auto;
	}

	.graph-help-overlay {
		background: rgba(15, 23, 42, 0.9);
		padding: 12px;
		border-radius: 8px;
		box-shadow: 0 4px 20px rgba(0, 0, 0, 0.3);
		max-width: 320px;
		display: flex;
		flex-direction: column;
		min-height: 0;
	}

	.graph-help-overlay[hidden] {
		display: none;
	}

	.help-header {
		display: flex;
		justify-content: space-between;
		align-items: center;
		margin-bottom: 8px;
	}

	.help-title {
		font-size: 12px;
		font-weight: 600;
		color: #f8f9fa;
	}

	.help-close {
		color: #cbd5e1;
		font-size: 16px;
		line-height: 1;
		padding: 0 4px;
		border-radius: 4px;
	}

	.help-close:hover,
	.help-close:focus-visible {
		color: #f8f9fa;
		background: rgba(255, 255, 255, 0.15);
	}

	.help-content {
		display: flex;
		flex-direction: column;
		gap: 8px;
		min-height: 0;
		overflow-y: auto;
	}

	.help-content:focus-visible {
		outline: 2px solid #93c5fd;
		outline-offset: 2px;
	}

	.help-item {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 12px;
	}

	.help-key {
		font-size: 12px;
		font-weight: 600;
		color: #f8f9fa;
		background: rgba(255, 255, 255, 0.15);
		padding: 2px 6px;
		border-radius: 4px;
		white-space: nowrap;
	}

	.help-desc {
		font-size: 12px;
		color: #cbd5e1;
		text-align: right;
	}

	.help-toggle {
		flex-shrink: 0;
		width: 28px;
		height: 28px;
		border-radius: 9999px;
		background: rgba(15, 23, 42, 0.75);
		color: #f8f9fa;
		font-size: 14px;
		font-weight: 700;
		box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
	}

	.help-toggle:hover,
	.help-toggle[aria-expanded='true'] {
		background: rgba(15, 23, 42, 0.95);
	}
</style>
