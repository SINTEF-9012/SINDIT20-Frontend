<script context="module" lang="ts">
	// The workspace whose graph the app's stores hold (or held: a reset empties them), kept
	// across visits of the canvas: a failed load keeps only that workspace's graph (FE-26)
	let storedGraphWorkspace: string | null = null;
</script>

<script lang="ts">
	import { onDestroy, onMount, tick } from 'svelte';
	import type { VisualizableNode } from '$lib/types';
	import { getNodesState } from '$lib/components/states/nodes-state.svelte';
	import { getLinksState } from '$lib/components/states/links-state.svelte';
	import { getPropertiesState } from '$lib/components/states/properties.svelte';
	import { getConnectionsState } from '$lib/components/states/connections.svelte';
	import { createLinkMode, selectedNodes } from '$lib/stores';
	import RightPanel from './RightPanel.svelte';
	import { rightPanelState } from '$lib/stores';
	import { get } from 'svelte/store';
	import { JSONEditor, Mode, createValueSelection } from 'svelte-jsoneditor';
	import { logger } from '$lib/utils/logger';
	import { modeCurrent } from '@skeletonlabs/skeleton';
	import {
		backendNodesData,
		selectedWorkspace,
		canvasDataLoadedForWorkspace,
		kgRefreshTrigger,
		kgRefreshLoaded,
		nodeClasses
	} from '$lib/stores';
	import {
		getNodeIdFromBackendUri,
		addNodesToStates,
		getCurrentWorkspace,
		workspaceLookupFailure,
		workspaceLookupRunning
	} from '$lib/utils';
	import { isVisualizablePropertyType } from '$lib/utils/validators';
	import {
		getAllNodes as getNodesBackendQuery,
		getAllRelationships,
		getNodesByClass
	} from '$apis/sindit-backend/kg';
	import { AuthError, StaleResponseError, loadFailureText } from '$lib/errors';
	import {
		backendDataWithLiveValues,
		createLivePoller,
		fetchLiveValues,
		LIVE_VALUES_INTERVAL_MS,
		LIVE_VALUES_PAGE_SIZE,
		withLiveValues,
		type LivePoller
	} from '$lib/utils/live-values';
	import {
		currentScope,
		isCurrentScope,
		sessionScope,
		workspaceSwitching
	} from '$lib/session-state';
	import ToolboxSidebar from './ToolboxSidebar.svelte';
	import {
		panelsThatFit,
		rightPanelsOverlay,
		TOOLBOX_COLLAPSED_WIDTH,
		TOOLBOX_WIDTH
	} from '$lib/utils/canvas-panels';
	import CanvasHelp from './CanvasHelp.svelte';
	import LoadError from '$lib/components/load-error.svelte';
	import {
		renderTooltip,
		nodeTooltipContent,
		linkTooltipContent,
		tooltipPosition
	} from '$lib/utils/canvas-tooltip';
	import {
		createRedrawScheduler,
		drawableLinks,
		graphSnapshot,
		keepDrawnPositions,
		simulationWasRunning,
		storedPin,
		withDrawnPositions,
		type RedrawKind
	} from '$lib/utils/canvas-redraw';
	import {
		pinsOf,
		readStoredPins,
		storedPinsSignIn,
		withStoredPins,
		writeStoredPins
	} from '$lib/utils/canvas-pins';
	import {
		canvasLayoutBounds,
		centringStrengths,
		fitBounds
	} from '$lib/utils/canvas-layout-bounds';
	import {
		collisionRadius,
		LABEL_LINE_HEIGHT,
		layoutArea,
		nodeBox,
		nodeLabelLines
	} from '$lib/utils/canvas-node-box';
	import { getAuthState, storedProfileUsername } from '$lib/components/states/auth.svelte';
	import * as d3 from 'd3';

	// Define types for D3 visualization
	interface D3Node extends d3.SimulationNodeDatum {
		id: string;
		name: string;
		type: string;
		x?: number;
		y?: number;
		position?: { x: number; y: number };
		isPinned?: boolean; // Track if node is deliberately pinned
		pin?: { fx: number; fy: number } | null; // where the user pinned it (a fixed layout moves fx/fy)
		description?: string; // For tooltips
		nodeType: string; // Original node type (PropertyCollection, AbstractAsset, etc.)
		originalNode: VisualizableNode; // Store full original node data for tooltips
		labelWidth?: number; // the drawn label's width (0: not measurable), for its collision radius
	}

	interface D3Link extends d3.SimulationLinkDatum<D3Node> {
		id: string;
		source: string | D3Node;
		target: string | D3Node;
		weight: number;
		label?: string;
		curvature: number; // perpendicular offset for parallel links
		relType: string; // relationship type for per-type color
	}

	const zoomSpeed = 0.001;
	const maxZoom = 6;
	const minZoom = 0.01;

	let canvasRef: HTMLCanvasElement;
	let canvasContent: HTMLDivElement;
	let svgContainer: HTMLDivElement; // Add this declaration for the svgContainer
	let initialMousePosition = { x: 0, y: 0 };
	let isMouseDragging = false;
	let zoomLevel = 1;
	let panOffset = { x: 0, y: 0 };

	let nodesState = getNodesState();
	$: visualizableNodes = nodesState.visualizableNodes;

	let linksState = getLinksState();
	$: explicitLinks = linksState.links;
	$: relationships = linksState.relationships;

	let propertiesState = getPropertiesState();
	let connectionsState = getConnectionsState();

	// Make implicit links reactive to visualizable nodes changes and relationships
	$: implicitLinks =
		$visualizableNodes.length > 0 ? nodesState.generateImplicitLinks($relationships) : [];
	$: allLinks = [...$explicitLinks, ...implicitLinks];

	// Redraw the D3 graph when its nodes or links change (compared by id and data, not count),
	// including when it becomes empty; not while a load or refresh is still filling the stores.
	let redrawForDataChange: (kind: Exclude<RedrawKind, 'none'>) => void = () => {};
	const redrawScheduler = createRedrawScheduler({
		delayMs: 100,
		redraw: (kind) => redrawForDataChange(kind)
	});
	$: redrawScheduler.update(
		graphSnapshot($visualizableNodes, drawableLinks(allLinks, $visualizableNodes)),
		// Kept only while the drawing belongs to the current session scope: after a sign-out
		// or switch the old drawing is redrawn from the cleared stores at once
		isLoadingGraph && drawnScope === $sessionScope
	);

	let selectedNodesIds: string[] = [];

	// Layout type selection - load from localStorage if available
	let layoutType: 'force' | 'tree' | 'radial' | 'circular' | 'grid' =
		(typeof localStorage !== 'undefined' &&
			(localStorage.getItem('canvasLayoutType') as typeof layoutType | null)) ||
		'force';

	// The layout drawn now (null until the graph is first laid out), and where the force layout
	// last had each node: a switch from a fixed layout back to force starts from there
	let drawnLayout: typeof layoutType | null = null;
	let savedForcePositions: Map<string, { x: number; y: number }> = new Map();

	// Store reference to SVG for updating node selection visuals (must be declared before subscriptions)
	let svgElement: d3.Selection<SVGSVGElement, unknown, null, undefined> | null = null;
	// Reference to JSONEditor instance (must be declared before subscriptions)
	let jsonEditor: JSONEditor | null = null;
	// The element around it, to reach the mode it shows
	let jsonEditorElement: HTMLElement | null = null;
	// The scroll to a selection, which waits a moment for the editor to render it
	let inspectorScroll: ReturnType<typeof setTimeout> | undefined;

	// The panels that leave the canvas room in this window: in a narrow one the inspector starts
	// hidden and the tools collapsed (F18.12)
	let windowWidth = typeof window !== 'undefined' ? window.innerWidth : 0;
	let panelsFit = panelsThatFit(windowWidth);

	// JSON Editor state (must be declared before subscriptions)
	let showJSONEditor = panelsFit.inspector;

	// Subscriptions, released when the page is destroyed (FE-25)
	// When createLinkMode is set, open the right panel immediately
	const unsubscribeLinkMode = createLinkMode.subscribe((value) => {
		if (value) {
			createLinkMode.set(false);
			rightPanelState.set({ type: 'relationship', mode: 'create' });
		}
	});
	const unsubscribeSelection = selectedNodes.subscribe((value) => {
		selectedNodesIds = value;
		// Update visual highlighting when selection changes
		updateNodeSelectionVisuals();
		// Navigate to selected node in JSON editor
		navigateToNodeInEditor(value);
	});
	// Loading (FE-05, FE-06). One loader fills the stores, for the first load and for
	// refreshes; a request while it runs queues one more run after it, so the last request
	// ends in the latest state. A run writes nothing once its page is destroyed, the session
	// scope (sign-out, workspace switch) or the workspace changed, or a newer run took over.
	// Declared before the subscriptions below, which may request a load.
	let canvasDestroyed = false;
	let isLoadingGraph = false; // a load or refresh is filling the stores
	let drawnScope = currentScope(); // the session scope the drawn graph belongs to
	let drawnWorkspace: string | null = null; // the workspace whose graph is drawn
	// The signed-in user, whose pins the browser keeps per workspace
	const authState = getAuthState();
	const authUser = authState.user;

	/**
	 * The user whose pins may be stored: the page's user while the browser still holds that
	 * sign-in (a sign-out in another tab ends it and removes its pins; a sign-in there starts
	 * another, even for the same user)
	 */
	function pinsUser(): string | null {
		const user = get(authUser)?.username;
		if (!user || user !== storedProfileUsername()) return null;
		const signIn = authState.pinsSignIn;
		return signIn !== null && signIn === storedPinsSignIn() ? user : null;
	}

	/**
	 * Stores the drawn graph's pins in the browser after the user pins, unpins or releases a
	 * node; not once the drawing belongs to an earlier session scope or another workspace.
	 * Stored pins of nodes not drawn stay (a load that confirms them gone drops them).
	 */
	function saveDrawnPins() {
		const user = pinsUser();
		const workspace = get(selectedWorkspace);
		if (!simulation || !user || !workspace) return;
		if (drawnScope !== currentScope() || drawnWorkspace !== workspace) return;
		const pins = readStoredPins(user, workspace);
		for (const d of simulation.nodes()) {
			if (d.isPinned && d.pin) pins.set(d.id, d.pin);
			else pins.delete(d.id);
		}
		writeStoredPins(user, workspace, pins);
	}
	// Requests waiting for the running load, each noted with the session scope and workspace
	// it was made in (null: none); one made in an earlier scope or workspace is dropped
	let loadQueued: string | null = null; // a load, due if the workspace isn't loaded yet
	let refreshQueued: string | null = null; // a reload of the stored graph
	let loadRun = 0; // the loop that owns the queue
	let loadRunKey = ''; // the session scope and workspace its current run started in
	// What the last load of this scope failed to fetch (FE-26): shown instead of the empty
	// state, above the graph kept from before; cleared by a load that succeeds
	let loadError: string | null = null;

	// Live values (F8.2, decision 25): while the canvas is open and the tab visible, the
	// streaming properties' values are read again every few seconds and updated in place in
	// the stores and the inspector; nothing is reloaded or redrawn (the redraw scheduler
	// leaves values out). A load replaces the values: a read started before it is dropped.
	let livePoller: LivePoller | null = null;
	let liveValuesEpoch = 0; // counts the loads started
	let liveValuesFailed = false; // the last read failed: a quiet notice, never a sign-out
	let liveValuesReason = ''; // why it failed (F10.1)
	// Shows the drawn node's tooltip again when its values changed (set by the D3 setup)
	let refreshTooltip: (changed: Set<string>) => void = () => {};

	// The browser's sign-in is still the one this page started with (another tab's sign-in or
	// sign-out replaces the cookies the proxy reads)
	const sameSignIn = () => authState.pinsSignIn === storedPinsSignIn();

	async function pollLiveValues() {
		const workspace = get(selectedWorkspace);
		// Not while a load or a switch runs (they bring the values), nor with the stores holding
		// another workspace's graph; a sign-out clears the workspace
		if (canvasDestroyed || !workspace || storedGraphWorkspace !== workspace) return;
		if (isLoadingGraph || get(workspaceSwitching) || get(workspaceLookupRunning)) return;
		if (!sameSignIn()) return;
		const wanted = new Set(
			get(nodesState.visualizableNodes)
				.filter((n) => n.nodeType === 'StreamingProperty')
				.map((n) => n.id)
		);
		if (wanted.size === 0) {
			liveValuesFailed = false; // nothing left to read
			return;
		}
		const scope = currentScope();
		const epoch = liveValuesEpoch;
		// The answer belongs to this page, the session scope, the sign-in, the workspace and the
		// graph loaded; and the tab is still visible
		const current = () =>
			!canvasDestroyed &&
			isCurrentScope(scope) &&
			sameSignIn() &&
			get(selectedWorkspace) === workspace &&
			storedGraphWorkspace === workspace &&
			epoch === liveValuesEpoch &&
			!isLoadingGraph &&
			document.visibilityState !== 'hidden';
		try {
			// One request (depth 0: the values, not the related nodes); a next page is asked for
			// only while the read is still current
			const values = await fetchLiveValues(
				(skip, limit) => getNodesByClass(nodeClasses.StreamingProperty, 0, skip, limit),
				wanted,
				current,
				LIVE_VALUES_PAGE_SIZE
			);
			if (!values || !current()) return;
			liveValuesFailed = false;
			const { nodes, changed } = withLiveValues(get(nodesState.visualizableNodes), values.byId);
			if (changed.size > 0) nodesState.visualizableNodes.set(nodes);
			// The inspector's copies on their own: a load may have read a nested copy older than
			// the property's own entry
			const data = get(backendNodesData);
			const updated = backendDataWithLiveValues(data, values.byUri);
			if (updated !== data) backendNodesData.set(updated);
			if (changed.size > 0) refreshTooltip(changed);
		} catch (error) {
			// A 401 signs out as any request's does (authenticatedFetch); an answer of an
			// earlier scope says nothing about this one
			if (!current() || error instanceof AuthError || error instanceof StaleResponseError) {
				return;
			}
			console.warn('Live values could not be read:', error);
			liveValuesReason = loadFailureText(error);
			liveValuesFailed = true;
		}
	}

	// A new session scope (sign-out, workspace switch) redraws the graph from the stores at
	// once, once the reset that started it has cleared them: nothing of the previous session
	// or workspace stays drawn and clickable while the next one loads (FE-04)
	const unsubscribeScope = sessionScope.subscribe((scope) => {
		if (scope === drawnScope) return;
		savedForcePositions = new Map(); // they belong to the previous session or workspace
		loadError = null; // so does a failed load
		liveValuesFailed = false; // and a failed read of the live values
		void Promise.resolve().then(() => {
			if (!canvasDestroyed && currentScope() !== drawnScope) redrawForDataChange('nodes');
		});
	});

	// Reload full KG when RightPanel signals a mutation (create/update/delete). The value
	// the trigger holds when the page opens was requested before it: not a request to it.
	let seenRefreshRequest = get(kgRefreshTrigger);
	const unsubscribeRefreshTrigger = kgRefreshTrigger.subscribe((val) => {
		if (val === seenRefreshRequest) return;
		seenRefreshRequest = val;
		if (val > 0) refreshData();
	});
	$: content = {
		text: undefined, // can be used to pass a stringified JSON document instead
		json: $backendNodesData
	};
	// The class svelte-jsoneditor's dark theme (imported in the styles below) styles
	let darkMode = '';
	$: darkMode = $modeCurrent === false ? 'jse-theme-dark' : '';

	async function handleCanvasClick(_event: MouseEvent): Promise<void> {
		// Canvas click — close panel if open
		const panelState = get(rightPanelState);
		if (panelState.type !== null) {
			rightPanelState.set({ type: null, mode: 'create' });
		}
	}

	function handleKeyDown(event: KeyboardEvent): void {
		if (event.key === 'Escape') {
			const panelState = get(rightPanelState);
			if (panelState.type !== null) {
				rightPanelState.set({ type: null, mode: 'create' });
			}
		}
	}

	function handleMouseWheel(event: WheelEvent): void {
		// Handle zoom in or out
		event.preventDefault();
		const canvas = canvasRef;
		const rect = canvas.getBoundingClientRect();
		const mouseX = event.clientX - rect.left;
		const mouseY = event.clientY - rect.top;
		const mouseOriginX = mouseX / zoomLevel;
		const mouseOriginY = mouseY / zoomLevel;

		const zoomDelta = event.deltaY * zoomSpeed;
		const newZoomLevel = Math.max(minZoom, Math.min(maxZoom, zoomLevel + zoomDelta));
		const scaleFactor = newZoomLevel / zoomLevel;

		// Update zoom level
		zoomLevel = newZoomLevel;

		// Apply the zoom transformation
		applyZoom(mouseOriginX, mouseOriginY, scaleFactor);
	}

	function applyZoom(_originX: number, _originY: number, _scaleFactor: number): void {
		const canvas = canvasRef;
		const context = canvas.getContext('2d');

		// Clear the canvas
		context?.clearRect(0, 0, canvas.width, canvas.height);

		// Apply the zoom transformation to the canvas
		context?.setTransform(zoomLevel, 0, 0, zoomLevel, 0, 0);

		// Apply the combined transform (pan + zoom) to the nodes container
		canvasContent.style.transform = `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoomLevel})`;
	}

	function handleMouseDown(event: MouseEvent): void {
		// Save the initial mouse position - start dragging state
		initialMousePosition = { x: event.clientX, y: event.clientY };
		isMouseDragging = true;
	}

	function handleMouseUp(): void {
		// end dragging state
		isMouseDragging = false;
	}

	function handleMouseMove(event: MouseEvent): void {
		// Handle dragging the canvas
		if (!isMouseDragging) return;

		const deltaX = event.clientX - initialMousePosition.x;
		const deltaY = event.clientY - initialMousePosition.y;

		// Update pan offset instead of directly moving nodes
		panOffset.x += deltaX;
		panOffset.y += deltaY;

		// Apply the transform with current pan and zoom
		canvasContent.style.transform = `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoomLevel})`;

		initialMousePosition = { x: event.clientX, y: event.clientY };

		const canvas = canvasRef;
		const context = canvas.getContext('2d');
		context?.clearRect(0, 0, canvas.width, canvas.height);
	}

	// Function to fit graph to view - declared here so it's accessible to button click handlers
	let fitGraphToView = () => {};
	// Fit the view again when the force layout settles, if a node is outside it (F18.4): the fit
	// 300 ms after a load or a new set of nodes comes before the nodes have spread
	let fitWhenSettled = false;

	// Function to release all pinned nodes - declared here to be accessible to button click handlers
	// (its button is commented out in the markup below)
	// eslint-disable-next-line @typescript-eslint/no-unused-vars
	let releaseAllPinnedNodes = () => {};

	// Function to update graph - declared here so it's accessible to layout switcher
	let updateGraphFunction: (
		keepPositions?: boolean,
		forceStart?: Map<string, { x: number; y: number }>
	) => void = () => {};

	// A layout chosen while data was loading, applied once it has loaded
	let layoutDeferred = false;
	function applyDeferredLayout() {
		if (!layoutDeferred) return;
		layoutDeferred = false;
		// After the stores' changes have reached the page: if they bring a new set of nodes,
		// the redraw that is now due applies a fixed layout itself
		tick().then(() => {
			if (layoutType !== 'force' && redrawScheduler.pending() !== 'none') {
				// The redraw that is due applies it; if that redraw is cancelled (the stores
				// return to the drawn graph), apply it here once the redraw would have run
				layoutAwaitingRedraw = true;
				if (layoutFallback) clearTimeout(layoutFallback);
				layoutFallback = setTimeout(() => {
					layoutFallback = null;
					if (layoutAwaitingRedraw) applyLayout();
				}, 150);
				return;
			}
			applyLayout();
		});
	}
	let layoutAwaitingRedraw = false;
	let layoutFallback: ReturnType<typeof setTimeout> | null = null;

	/**
	 * Applies the chosen layout. A user's choice places every node; a fixed layout applied
	 * again for a redraw (`keepPins`: a load, new nodes) leaves the nodes the user pinned
	 * where they were pinned.
	 */
	function applyLayout(keepPins = false) {
		if (canvasDestroyed) return;
		// This choice supersedes one waiting for a redraw (applyDeferredLayout's fallback)
		layoutAwaitingRedraw = false;
		if (layoutFallback) {
			clearTimeout(layoutFallback);
			layoutFallback = null;
		}
		if (isLoadingGraph) {
			// The drawn nodes are what a refresh restores positions and pins from: switch the
			// layout once the loaded data is in the stores
			layoutDeferred = true;
			return;
		}
		if (layoutType === 'force') {
			// For force layout, just refresh the graph to get natural layout; coming from a
			// fixed layout, the nodes start where the force layout had them, not at the fixed
			// layout's places (stored as their positions)
			const fromFixedLayout = drawnLayout !== null && drawnLayout !== 'force';
			drawnLayout = 'force';
			if (updateGraphFunction) {
				updateGraphFunction(false, fromFixedLayout ? savedForcePositions : undefined);
				// Fit view after refresh completes
				setTimeout(() => fitGraphToView(), 300);
				fitWhenSettled = true;
			}
			return;
		}

		if (!simulation) {
			console.log('No simulation available');
			return;
		}

		const containerWidth = svgContainer?.clientWidth || 1000;
		const containerHeight = svgContainer?.clientHeight || 800;

		// Get the actual nodes from the simulation
		const nodes = simulation.nodes() as D3Node[];

		// Leaving the force layout: remember where it had the nodes
		if (drawnLayout === 'force') {
			savedForcePositions = new Map(
				nodes.filter((n) => n.x != null && n.y != null).map((n) => [n.id, { x: n.x!, y: n.y! }])
			);
		}
		drawnLayout = layoutType;

		if (nodes.length === 0) {
			console.log('No nodes in simulation');
			return;
		}

		// Stop current simulation
		simulation.stop();

		// Apply the selected layout
		switch (layoutType) {
			case 'tree':
				applyTreeLayout(nodes, containerWidth, containerHeight);
				break;
			case 'radial':
				applyRadialLayout(nodes, containerWidth, containerHeight);
				break;
			case 'circular':
				applyCircularLayout(nodes, containerWidth, containerHeight);
				break;
			case 'grid':
				applyGridLayout(nodes, containerWidth, containerHeight);
				break;
		}
		if (keepPins) {
			for (const node of nodes) {
				if (!node.isPinned || !node.pin) continue;
				node.x = node.fx = node.pin.fx;
				node.y = node.fy = node.pin.fy;
			}
		}

		// For fixed layouts, use lower alpha and faster decay since positions are predetermined
		simulation.alpha(0.3).alphaDecay(0.05).velocityDecay(0.45).restart();

		// Fit view to new layout after a short delay to let simulation settle
		setTimeout(() => fitGraphToView(), 300);
	}

	function applyTreeLayout(nodes: D3Node[], width: number, height: number) {
		// Simple tree layout - organize by node type vertically
		const nodesByType = new Map<string, D3Node[]>();
		nodes.forEach((node) => {
			const type = node.type || 'unknown';
			if (!nodesByType.has(type)) nodesByType.set(type, []);
			nodesByType.get(type)!.push(node);
		});

		const types = Array.from(nodesByType.keys());
		const layerHeight = height / (types.length + 1);

		types.forEach((type, typeIndex) => {
			const typeNodes = nodesByType.get(type)!;
			const nodeWidth = width / (typeNodes.length + 1);
			typeNodes.forEach((node, nodeIndex) => {
				node.x = nodeWidth * (nodeIndex + 1);
				node.y = layerHeight * (typeIndex + 1);
				node.fx = node.x;
				node.fy = node.y;
			});
		});
	}

	function applyRadialLayout(nodes: D3Node[], width: number, height: number) {
		const centerX = width / 2;
		const centerY = height / 2;
		const radius = Math.min(width, height) * 0.4;

		nodes.forEach((node, i) => {
			const angle = (i / nodes.length) * 2 * Math.PI;
			node.x = centerX + radius * Math.cos(angle);
			node.y = centerY + radius * Math.sin(angle);
			node.fx = node.x;
			node.fy = node.y;
		});
	}

	function applyCircularLayout(nodes: D3Node[], width: number, height: number) {
		const centerX = width / 2;
		const centerY = height / 2;
		const radius = Math.min(width, height) * 0.35;

		nodes.forEach((node, i) => {
			const angle = (i / nodes.length) * 2 * Math.PI - Math.PI / 2;
			node.x = centerX + radius * Math.cos(angle);
			node.y = centerY + radius * Math.sin(angle);
			node.fx = node.x;
			node.fy = node.y;
		});
	}

	function applyGridLayout(nodes: D3Node[], width: number, height: number) {
		const cols = Math.ceil(Math.sqrt(nodes.length));
		const rows = Math.ceil(nodes.length / cols);
		const cellWidth = width / (cols + 1);
		const cellHeight = height / (rows + 1);

		nodes.forEach((node, i) => {
			const col = i % cols;
			const row = Math.floor(i / cols);
			node.x = cellWidth * (col + 1);
			node.y = cellHeight * (row + 1);
			node.fx = node.x;
			node.fy = node.y;
		});
	}

	// Reload the graph from the backend (after a change, or the Refresh button)
	function refreshData() {
		requestLoad('refresh');
	}

	// Load the graph of the selected workspace (first visit, workspace not loaded yet)
	function loadCanvasData() {
		requestLoad('load');
	}

	function loadKey() {
		return `${currentScope()}\n${get(selectedWorkspace)}`;
	}

	function requestLoad(kind: 'load' | 'refresh') {
		if (canvasDestroyed) return;
		if (kind === 'refresh') refreshQueued = loadKey();
		else loadQueued = loadKey();
		// A run started in an earlier session scope or workspace writes nothing more: the new
		// request doesn't wait for its answers
		if (!isLoadingGraph || loadRunKey !== loadKey()) void runLoads();
	}

	async function runLoads() {
		const run = ++loadRun;
		isLoadingGraph = true;
		let first = true;
		let lastKey: string | null = null; // the scope and workspace the last run loaded
		try {
			while (run === loadRun && !canvasDestroyed && (refreshQueued || loadQueued)) {
				const key = loadKey();
				const refresh = refreshQueued === key;
				const load = loadQueued === key;
				refreshQueued = null;
				loadQueued = null;
				// Nothing to load without a workspace; a load queued behind another run is due
				// only if that one was for another scope or workspace and the workspace shown
				// isn't loaded (a run that failed is not repeated on its own)
				const due =
					!!get(selectedWorkspace) &&
					(refresh ||
						(load &&
							(first ||
								(key !== lastKey &&
									get(canvasDataLoadedForWorkspace) !== get(selectedWorkspace)))));
				first = false;
				if (due) {
					lastKey = key;
					await loadGraph(run, refresh);
				}
			}
		} finally {
			if (run === loadRun) {
				isLoadingGraph = false;
				applyDeferredLayout();
			}
		}
	}

	/**
	 * One load: fetch the graph, then replace the stores' contents with it. A failed fetch
	 * keeps the graph of this workspace the stores hold and shows an error instead (FE-26).
	 */
	async function loadGraph(run: number, refresh: boolean) {
		loadRunKey = loadKey();
		liveValuesEpoch++; // a live value read before the load is older than its answer
		const scope = currentScope();
		const workspace = get(selectedWorkspace);
		// The refresh requests the loaded graph will include
		const revision = get(kgRefreshTrigger);
		// The answers belong to this page, this run, the session scope and the workspace
		const current = () =>
			!canvasDestroyed &&
			run === loadRun &&
			isCurrentScope(scope) &&
			get(selectedWorkspace) === workspace;
		// The stores may hold another workspace's graph without a reset in between (a switch
		// made in another tab, found here): that one goes at once, not kept on a failure
		if (storedGraphWorkspace !== workspace) {
			nodesState.deleteAllNodes();
			propertiesState.deleteAllProperties();
			connectionsState.deleteAllConnections();
			linksState.setRelationships([]);
			backendNodesData.set([]);
			const dropped = storedGraphWorkspace !== null;
			storedGraphWorkspace = workspace;
			// Nor drawn, selected or open in the panel while this one loads (a redraw is
			// otherwise held until the load ends)
			if (dropped) {
				selectedNodes.set([]);
				rightPanelState.set({ type: null, mode: 'create' });
				void Promise.resolve().then(() => {
					if (!canvasDestroyed && current()) redrawForDataChange('nodes');
				});
			}
		}
		try {
			// Not loaded until this run completes: if the page closes meanwhile, the next visit
			// loads the workspace again instead of showing it half filled
			canvasDataLoadedForWorkspace.set('');

			const nodes = await getNodesBackendQuery();
			if (!current()) return;
			// The stored graph is replaced only once the new one is ready; the relationships
			// stay until theirs have arrived (nothing is redrawn while the stores fill)
			const { failedProperties, failureReason } = await addNodesToStates(
				nodes,
				nodesState,
				propertiesState,
				connectionsState,
				current,
				() => {
					nodesState.deleteAllNodes();
					propertiesState.deleteAllProperties();
					connectionsState.deleteAllConnections();
				}
			);
			if (!current()) return;
			// Nothing is redrawn while a refresh runs, so the simulation still holds the drawn
			// nodes, with any move or pin made meanwhile: those go into the refilled store
			const drawn = refresh && simulation ? simulation.nodes() : [];
			// The pins the user stored in the browser (a reload keeps them), for the nodes not
			// drawn (a refresh after a failed first load draws none)
			const user = pinsUser();
			const stored = user ? readStoredPins(user, workspace) : new Map();
			for (const d of drawn) stored.delete(d.id);
			nodesState.visualizableNodes.update((loaded) =>
				withDrawnPositions(withStoredPins(loaded, stored), drawn)
			);
			if (user) {
				// The entry follows the loaded graph: pins of nodes that are gone are dropped, but
				// only once the graph loaded in full (a node whose data failed may come back)
				const loaded = get(nodesState.visualizableNodes);
				const pins = pinsOf(loaded);
				if (failedProperties > 0) {
					const loadedIds = new Set(loaded.map((n) => n.id));
					for (const [id, pin] of readStoredPins(user, workspace)) {
						if (!loadedIds.has(id)) pins.set(id, pin);
					}
				}
				writeStoredPins(user, workspace, pins);
			}
			// The selection keeps only nodes the loaded graph holds (one deleted with an asset
			// goes, BE-72); a partial load keeps it whole, as a node it left out may come back
			if (failedProperties === 0) {
				const loadedIds = new Set(get(nodesState.visualizableNodes).map((n) => n.id));
				const selection = get(selectedNodes);
				const kept = selection.filter((id) => loadedIds.has(id));
				if (kept.length !== selection.length) selectedNodes.set(kept);
			}

			// Fetch relationships after nodes are loaded
			let relationships: Awaited<ReturnType<typeof getAllRelationships>> = [];
			let relationshipsLoaded = true;
			let relationshipsReason = '';
			try {
				relationships = (await getAllRelationships()) || [];
			} catch (relError) {
				relationshipsLoaded = false;
				relationshipsReason = loadFailureText(relError);
				if (current()) {
					console.warn('Error loading relationships:', relError);
				}
			}
			if (!current()) return;
			// Relationships that failed to load keep the ones loaded before (FE-26)
			if (relationshipsLoaded) linksState.setRelationships(relationships);

			// Update JSON editor content after data refresh
			if (refresh && jsonEditor) {
				content = {
					text: undefined,
					json: $backendNodesData
				};
			}

			// Mark that data has been loaded for this workspace, so the reactive loader
			// doesn't load it again; not if a part failed to load, so the next visit (or a
			// refresh) loads it again
			const missing = [
				failedProperties > 0
					? `Some properties could not be loaded. ${failureReason ?? ''}`.trim()
					: '',
				relationshipsLoaded
					? ''
					: `The relationships could not be loaded; links may be missing or out of date. ${relationshipsReason}`
			].filter(Boolean);
			if (missing.length > 0) {
				loadError = missing.join(' ');
				return;
			}
			loadError = null;
			canvasDataLoadedForWorkspace.set(workspace);
			kgRefreshLoaded.set(revision);

			// A fixed layout is applied again by the redraw when the set of nodes changed
			// (redrawForDataChange); otherwise the nodes stay where they are
		} catch (error) {
			if (current()) {
				console.error(
					refresh ? 'Error refreshing workspace data:' : 'Error loading canvas data:',
					error
				);
				// Why it failed (F9.1): the backend's reason, that it is unavailable, or the status
				loadError = `The knowledge graph could not be loaded. ${loadFailureText(error)}`;
				if (get(nodesState.visualizableNodes).length > 0) {
					loadError += ' The graph shown is from the last load that succeeded.';
				}
			}
		}
	}

	function inspectorShowsTable() {
		return Boolean(jsonEditorElement?.querySelector('.jse-table-mode'));
	}

	// The items the inspector shows: the editor's document, which its sort (a table header, the
	// tree's sort) or an edit may have reordered; the loaded nodes if it holds none
	function inspectorItems(): unknown[] {
		try {
			const shown = typeof jsonEditor?.get === 'function' ? jsonEditor.get() : undefined;
			const json = shown && 'json' in shown ? shown.json : shown && JSON.parse(shown.text);
			if (Array.isArray(json)) return json;
		} catch {
			// text that isn't JSON (being edited in text mode)
		}
		return $backendNodesData;
	}

	// svelte-jsoneditor mounts the mode it switches to anew, with the selection the editor
	// held: show the graph's selection as that mode shows one. A tree mounted with the whole
	// document expands all of it (under 10 KB): collapse it to the root first, as on first load.
	async function handleInspectorModeChange(mode: Mode) {
		// a scroll waiting for the mode shown before would open its path in this one
		clearTimeout(inspectorScroll);
		if (mode === Mode.text) return;
		if (mode === Mode.tree) {
			await showTreeAsOnFirstLoad();
		} else if (selectedNodesIds.length > 0) {
			navigateToNodeInEditor(selectedNodesIds, false);
		}
	}

	// The tree with the top level only, and the path to the graph's selection open
	async function showTreeAsOnFirstLoad() {
		clearTimeout(inspectorScroll);
		// (the tests' stand-ins for the editor have no collapse)
		if (typeof jsonEditor?.collapse === 'function') {
			try {
				await jsonEditor.collapse([], true);
				await jsonEditor.expand([]);
			} catch (error) {
				logger.error('Could not collapse the Data Inspector', error);
			}
		}
		if (selectedNodesIds.length > 0) {
			// the tree has just been collapsed: no need to collapse each item again
			navigateToNodeInEditor(selectedNodesIds, false);
		}
	}

	// On a full load the inspector mounts empty, so it opens with the top level only. Mounted on
	// a graph the stores already hold (the canvas opened again in the app, the inspector shown
	// again), it would expand all of it: show it as a switch to the tree does (F18.6).
	// Once per editor; the reference goes with the editor, so a closed inspector's is released.
	let preparedInspector: JSONEditor | null = null;
	$: if (!jsonEditor) {
		preparedInspector = null;
	} else if (jsonEditor !== preparedInspector) {
		preparedInspector = jsonEditor;
		void showTreeAsOnFirstLoad();
	}

	// Function to navigate to selected node in JSON editor
	function navigateToNodeInEditor(selectedNodeIds: string[], collapseOthers = true) {
		// A scroll to the selection before would undo this one (or open a deselected node)
		clearTimeout(inspectorScroll);
		// Skip if editor is hidden or not initialized
		if (!showJSONEditor) {
			return;
		}

		if (!jsonEditor) {
			// Editor should be visible but not initialized yet - this is temporary during mounting
			return;
		}

		if (selectedNodeIds.length === 0) {
			// Nothing selected in the graph: nothing selected in the inspector either.
			// svelte-jsoneditor 2.4's modes ignore select(undefined), and it has no call that
			// clears a selection; its tree and table modes clear theirs on Escape, so send the
			// shown mode one (not bubbling, so nothing else on the page sees it). select(undefined)
			// still clears the editor's own copy, which a mode shown later starts from.
			jsonEditorElement
				?.querySelector('.jse-tree-mode, .jse-table-mode')
				?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
			if (jsonEditor.select) {
				jsonEditor.select(undefined).catch((error: unknown) => {
					logger.error('Could not clear the selection in the Data Inspector', error);
				});
			}
			return;
		}

		try {
			// Get the first selected node ID
			const selectedId = selectedNodeIds[0];

			// Find the node in the document the inspector shows
			const items = inspectorItems();
			const nodeIndex = items.findIndex((entry) => {
				// an edit in the inspector can leave entries that aren't nodes
				const uri = (entry as { uri?: unknown } | null)?.uri;
				if (typeof uri !== 'string') return false;
				// Match by URI without the backend base URL
				return getNodeIdFromBackendUri(uri) === selectedId || uri === selectedId;
			});

			if (nodeIndex !== -1) {
				// svelte-jsoneditor's paths hold array indices as strings; its selection matches
				// them with ===, so a number would select nothing
				const path = [String(nodeIndex)];
				// The table mode highlights a selected cell only, not a row: select the row's
				// uri, a column every node has (the table finds its columns in a sample of rows)
				const table = inspectorShowsTable();
				if (table) path.push('uri');

				// First, collapse all other nodes to clean up the view (tree mode only)
				if (jsonEditor.collapse && !table && collapseOthers) {
					try {
						// Collapse each item in the array except the one we want to expand
						for (let i = 0; i < items.length; i++) {
							if (i !== nodeIndex) {
								jsonEditor.collapse([String(i)]).catch(() => {});
							}
						}
					} catch {
						// Collapse not supported in this mode
					}
				}

				// Expand the specific path to make it visible
				if (jsonEditor.expand && !table) {
					jsonEditor.expand(path).catch(() => {});
				}

				// Select the node to highlight it
				if (jsonEditor.select) {
					jsonEditor.select(createValueSelection(path)).catch((error: unknown) => {
						logger.error('Could not select the node in the Data Inspector', error, { path });
					});
				}

				// Finally scroll to it with a small delay to ensure DOM is updated. In the table, to
				// the row: scrolled to the uri cell, the table would also scroll sideways to it and
				// hide the first columns (F17.7); svelte-jsoneditor's table scrolls to a row's path
				// vertically only (it finds no cell for it)
				const target = table ? path.slice(0, 1) : path;
				inspectorScroll = setTimeout(() => {
					// The editor is gone if the page (or the inspector) closed meanwhile
					if (jsonEditor?.scrollTo) {
						jsonEditor.scrollTo(target).catch(() => {});
					}
				}, 100);
			}
		} catch {
			// Silently fail - editor might be in an incompatible state
		}
	}

	// Function to update node selection visuals in D3
	function updateNodeSelectionVisuals() {
		if (!svgElement) return; // SVG not initialized yet

		// Update stroke width and color for all nodes based on selection state
		svgElement
			.selectAll<SVGCircleElement, D3Node>('.node-circle')
			.attr('stroke-width', (d: D3Node) => (selectedNodesIds.includes(d.id) ? 5 : 1.5))
			.attr('stroke', (d: D3Node) => (selectedNodesIds.includes(d.id) ? '#ffd700' : '#ffffff'))
			.attr('stroke-opacity', (d: D3Node) => (selectedNodesIds.includes(d.id) ? 1 : 0.6));
	}

	function toggleJSONEditor() {
		showJSONEditor = !showJSONEditor;
		if (!showJSONEditor) {
			const canvasEl = document.querySelector('.canvas-container') as HTMLElement;
			if (canvasEl) {
				canvasEl.style.width = '100%';
			}
		}
	}

	let showToolbox = true;
	// Edit Node's actions lie over the expanded tools in a narrow window (F19.1)
	let editActionsHeight = 0;
	let isToolboxCollapsed = !panelsFit.toolbox;

	// A panel closes when the window narrows past the width it needs; one opened again in the
	// narrow window stays open (F18.12)
	function fitPanelsToWindow(width: number) {
		const fit = panelsThatFit(width);
		if (panelsFit.inspector && !fit.inspector && showJSONEditor) toggleJSONEditor();
		if (panelsFit.toolbox && !fit.toolbox) isToolboxCollapsed = true;
		panelsFit = fit;
	}
	$: fitPanelsToWindow(windowWidth);
	// Below the width the expanded tools need, the panels lie over the canvas, which keeps its
	// size; each closes with its own button (F18.12, owner decision on !118)
	$: narrow = !panelsFit.toolbox;
	// The inspector and Edit Node also lie over it where, beside it, they would get too little room
	$: overlayRight = rightPanelsOverlay(
		windowWidth,
		!showToolbox ? 0 : isToolboxCollapsed ? TOOLBOX_COLLAPSED_WIDTH : TOOLBOX_WIDTH,
		Number(showJSONEditor) + Number($rightPanelState.type !== null)
	);

	function toggleToolbox() {
		showToolbox = !showToolbox;
	}

	function toggleToolboxCollapsed() {
		isToolboxCollapsed = !isToolboxCollapsed;
	}

	// Save layout type to localStorage when it changes
	$: if (typeof localStorage !== 'undefined' && layoutType) {
		localStorage.setItem('canvasLayoutType', layoutType);
	}

	// Reactive statement: Load data only when workspace changes or data hasn't been loaded yet
	$: if ($selectedWorkspace && $canvasDataLoadedForWorkspace !== $selectedWorkspace) {
		loadCanvasData();
	}

	onMount(() => {
		const canvas = canvasRef;

		// Set the canvas size to match the parent container
		const parent = canvas.parentElement;
		const { width, height } = parent ? parent.getBoundingClientRect() : { width: 100, height: 100 };
		canvas.width = width;
		canvas.height = height;

		canvas.addEventListener('mousedown', handleMouseDown);
		window.addEventListener('mouseup', handleMouseUp);
		window.addEventListener('mousemove', handleMouseMove);
		canvas.addEventListener('click', handleCanvasClick);
		canvas.addEventListener('wheel', handleMouseWheel);

		// Ensure data is loaded if we have a workspace
		// Check both the flag and if nodes actually exist in the store
		const hasNodes = $visualizableNodes.length > 0;
		if ($selectedWorkspace && (!hasNodes || $canvasDataLoadedForWorkspace !== $selectedWorkspace)) {
			loadCanvasData();
		} else if ($selectedWorkspace && get(kgRefreshLoaded) !== get(kgRefreshTrigger)) {
			// A change made while no canvas was open (e.g. a save that finished after the page
			// closed) asked for a refresh nobody ran
			refreshData();
		}

		// Initialize D3 force simulation - runs on every mount
		// Data loading is cached, so this won't reload data unless workspace changed
		initializeD3ForceGraph();

		livePoller = createLivePoller(pollLiveValues, LIVE_VALUES_INTERVAL_MS);
	});

	// Wrap a node label into at most two <tspan> lines, cut with "…" (the tooltip shows it whole)
	function wrapNodeLabel(textEl: SVGTextElement, name: string) {
		const lineHeight = LABEL_LINE_HEIGHT;
		const el = d3.select(textEl);
		el.selectAll('tspan').remove();
		const lines = nodeLabelLines(name);

		const n = lines.length;
		const firstDy = 5 - ((n - 1) * lineHeight) / 2;
		lines.forEach((line, i) => {
			el.append('tspan')
				.attr('x', 0)
				.attr('dy', i === 0 ? firstDy : lineHeight)
				.text(line);
		});
	}

	// The drawn label's width; 0 where the browser can't measure it (canvas-node-box estimates it)
	function labelWidth(textEl: SVGTextElement): number {
		try {
			return textEl.getBBox().width;
		} catch {
			return 0;
		}
	}

	// The centring forces' weakest pull; a larger graph gets a stronger one (F18.8)
	const BASE_CENTRING = { x: 0.03, y: 0.04 };
	// An asset's radius in the layout's bounds (the most common node)
	const ASSET_BOUNDS_RADIUS = 34;

	// The box around the node's shape and label (F18.4)
	function nodeCollisionRadius(d: D3Node) {
		return collisionRadius(d.type, nodeLabelLines(d.name || 'Unnamed'), d.labelWidth);
	}

	// Initialize D3 force simulation
	function initializeD3ForceGraph() {
		// Define stability tracking variables
		let isStable = false;
		let lastAlpha = 1;
		let stableFrameCount = 0;
		let positionStabilityCount = 0;
		let lastPositions = new Map<string, { x: number; y: number }>();
		let lastUpdateTime = Date.now();
		const MAX_STABLE_FRAMES = 20; // Reduced frames needed to determine stability
		const POSITION_CHANGE_THRESHOLD = 1; // Smaller threshold for position changes (in pixels)
		const UPDATE_THROTTLE = 100; // Minimum ms between store updates
		// The room the drawn nodes need (canvas-node-box); larger than the drawing area, the
		// layout's bounds grow and the view is fitted again once the layout settles (F18.4)
		let layoutMinArea = 0;
		// Declare nodes and links at function scope so they're accessible to all nested functions
		let nodes: D3Node[] = [];
		let links: D3Link[] = [];

		// Create SVG container for the D3 graph
		const svg = d3
			.select(svgContainer)
			.append('svg')
			.attr('width', '100%')
			.attr('height', '100%')
			.attr('class', 'd3-force-graph');

		// Store SVG reference for updating node selection visuals
		svgElement = svg;

		// Add arrowhead marker defs — one per relationship type, all bright for dark mode
		const defs = svg.append('defs');
		const REL_COLORS: Record<string, string> = {
			consistsOf: '#60a5fa', // blue-400
			partOf: '#a78bfa', // violet-400
			connectedTo: '#34d399', // emerald-400
			dependsOn: '#f87171', // red-400
			monitors: '#fbbf24', // amber-400
			controls: '#fb923c', // orange-400
			derivedFrom: '#38bdf8', // sky-400
			simulates: '#c084fc', // purple-400
			uses: '#4ade80', // green-400
			communicatesWith: '#f472b6', // pink-400
			isTypeOf: '#e2e8f0', // slate-200
			_structural: '#64748b', // slate-500 — dashed structural links
			_default: '#94a3b8' // slate-400 (fallback)
		};
		Object.entries(REL_COLORS).forEach(([relType, color]) => {
			defs
				.append('marker')
				.attr('id', `arrow-${relType}`)
				.attr('viewBox', '0 0 10 10')
				.attr('refX', 10)
				.attr('refY', 5)
				.attr('markerUnits', 'userSpaceOnUse')
				.attr('markerWidth', 10)
				.attr('markerHeight', 10)
				.attr('orient', 'auto')
				.append('path')
				.attr('d', 'M 0 0 L 10 5 L 0 10 z')
				.attr('fill', color);
		});

		// The node whose tooltip shows (null: none or a link's)
		let tooltipNode: D3Node | null = null;
		// A drawn node with the store's data: values change without a redraw (live values)
		const withStoredData = (d: D3Node): D3Node => {
			const stored = get(nodesState.visualizableNodes).find((n) => n.id === d.id);
			if (stored) d.originalNode = stored;
			return d;
		};
		refreshTooltip = (changed) => {
			if (!tooltipNode || !changed.has(tooltipNode.id)) return;
			renderTooltip(
				tooltip.node() as HTMLDivElement,
				nodeTooltipContent(withStoredData(tooltipNode))
			);
		};

		// Add tooltip container for node and link interactions
		const tooltip = d3
			.select(svgContainer)
			.append('div')
			.attr('class', 'graph-tooltip')
			.style('opacity', 0)
			.style('position', 'absolute')
			.style('z-index', '999')
			.style('background', 'rgba(15, 23, 42, 0.9)')
			.style('color', 'white')
			.style('padding', '8px 12px')
			.style('border-radius', '6px')
			.style('font-size', '12px')
			.style('box-shadow', '0 4px 14px rgba(0, 0, 0, 0.3)')
			.style('pointer-events', 'none')
			.style('max-width', '280px')
			.style('transition', 'opacity 0.2s ease');

		// Next to the pointer, inside the canvas, which clips it (F18.4)
		function placeTooltip(x: number, y: number) {
			const el = tooltip.node() as HTMLDivElement;
			const { left, top } = tooltipPosition(
				x,
				y,
				el.offsetWidth,
				el.offsetHeight,
				svgContainer.clientWidth,
				svgContainer.clientHeight
			);
			tooltip.style('left', `${left}px`).style('top', `${top}px`);
		}

		// Create container group with zoom behavior
		const g = svg.append('g').attr('class', 'graph-container');

		// Whether the user has zoomed or panned since the last fit-to-view (F18.12)
		let viewMovedByUser = false;

		// Add zoom behavior
		const zoom = d3
			.zoom<SVGSVGElement, unknown>()
			.scaleExtent([0.1, 4]) // Allow zooming between 10% and 400%
			.on('zoom', (event: d3.D3ZoomEvent<SVGSVGElement, unknown>) => {
				g.attr('transform', event.transform.toString());
				if (event.sourceEvent) viewMovedByUser = true;

				// Update zoom level for display
				zoomLevel = event.transform.k;
			})
			.filter((event) => {
				// Allow zoom with wheel, and pan with mouse drag
				// Also allow touch events
				return (
					!event.ctrlKey &&
					(event.type === 'wheel' || event.type === 'mousedown' || event.type.startsWith('touch'))
				);
			});

		svg.call(zoom).on('dblclick.zoom', null); // Disable double-click zoom to allow node interaction

		// Create force simulation with optimized parameters
		// The drawing area the centring forces are centred on and sized for (centreForces, F18.8)
		let containerWidth = svg.node()?.clientWidth || 1000;
		let containerHeight = svg.node()?.clientHeight || 800;

		// Create force simulation with stable parameters
		simulation = d3
			.forceSimulation<D3Node>()
			.force(
				'link',
				d3
					.forceLink<D3Node, D3Link>()
					.id((d) => d.id)
					.distance((d) => {
						// Dynamic distance based on node types
						const source = d.source as D3Node;
						const target = d.target as D3Node;

						// KG nodes should have more space
						if (source.type === 'SINDITKG' || target.type === 'SINDITKG') {
							return 400;
						}

						// Asset nodes should have medium space
						if (source.type === 'AbstractAsset' || target.type === 'AbstractAsset') {
							return 320;
						}

						// Default for other node types
						return 280;
					})
					.strength(0.45)
			) // Less strength for more spread out layout
			.force(
				'charge',
				d3
					.forceManyBody<D3Node>()
					.strength((d) => {
						// Adjust repulsion strength based on node type; weak enough that the
						// collision force, not the bounds, decides how close nodes get (F18.4)
						if (d.type === 'SINDITKG') return -680; // Stronger repulsion for KG nodes
						if (d.type === 'AbstractAsset') return -600; // Medium repulsion for Asset nodes
						return -510; // Default repulsion for Property nodes
					})
					.distanceMin(180) // Increased minimum distance for less clustering
					.distanceMax(4000) // Further increased max distance for better spread
					.theta(0.75)
			) // More accurate force calculation for stability
			.force(
				'center',
				d3
					.forceCenter<D3Node>(
						containerWidth / 2 + 20, // Shift right slightly to center between tools tab and data inspector
						containerHeight / 2 - 20 // Shift up slightly to account for footer
					)
					.strength(0.06)
			) // Weaker centering force for more natural spread
			.force(
				'collision',
				d3
					.forceCollide<D3Node>()
					// The box around the node's shape and label (F18.4)
					.radius((d) => nodeCollisionRadius(d))
					.strength(0.9) // Increased strength for better collision avoidance
					.iterations(4)
			) // More iterations for better collision detection
			.force(
				'x',
				d3
					.forceX<D3Node>((d) => {
						// Use different target points based on node type to encourage better distribution
						if (d.type === 'SINDITKG') return containerWidth / 2 + 20;
						if (d.type === 'AbstractAsset') return containerWidth / 2 + 10;
						return containerWidth / 2 - 10;
					})
					.strength(BASE_CENTRING.x)
			) // Weaker x-positioning force; updateGraph sizes it to the graph (F18.8)
			.force(
				'y',
				d3
					.forceY<D3Node>((d) => {
						// Use different target points based on node type to encourage better distribution
						if (d.type === 'SINDITKG') return containerHeight / 2 - 60;
						if (d.type === 'AbstractAsset') return containerHeight / 2 - 30;
						return containerHeight / 2 - 20;
					})
					.strength(BASE_CENTRING.y)
			) // Slightly stronger y-positioning; updateGraph sizes it to the graph (F18.8)
			// Critical parameters for stability and performance
			.alphaDecay(0.02) // Faster decay for quicker stabilization
			.velocityDecay(0.45) // More damping for less jitter and faster stabilization
			.alpha(0.3) // Lower initial energy to converge faster
			.alphaMin(0.001) // Lower minimum alpha for better stabilization
			.alphaTarget(0) // No target energy - allow simulation to come to rest
			.stop(); // Start paused - we'll start it manually

		// Centre the forces on the drawing area and pull the nodes towards it just enough that
		// they fill the layout's bounds evenly instead of crowding on their frame (F18.8): for new
		// nodes, and when the drawing area changes size while the layout runs (the tick clamps
		// to the bounds of its current size). Setting a strength re-reads the x and y targets.
		function centreForces(width: number, height: number) {
			containerWidth = width;
			containerHeight = height;
			const charge = simulation.force<d3.ForceManyBody<D3Node>>('charge')?.strength();
			const centring = centringStrengths(
				canvasLayoutBounds(width, height, ASSET_BOUNDS_RADIUS, layoutMinArea),
				charge ? -d3.sum(nodes, (d, i) => charge(d, i, nodes)) : 0,
				BASE_CENTRING
			);
			simulation.force<d3.ForceX<D3Node>>('x')?.strength(centring.x);
			simulation.force<d3.ForceY<D3Node>>('y')?.strength(centring.y);
			simulation
				.force<d3.ForceCenter<D3Node>>('center')
				?.x(width / 2 + 20)
				.y(height / 2 - 20);
		}

		// Function to update the graph based on changes to nodes and links
		function updateGraph(
			keepPositions = false,
			forceStart?: Map<string, { x: number; y: number }>
		) {
			drawnScope = currentScope();
			drawnWorkspace = storedGraphWorkspace;
			// First ensure all nodes have valid positions
			nodesState.ensureNodePositions();
			const previousNodes = nodes;
			// Only links whose two ends are drawn (an explicit link can outlive its nodes)
			const linksToDraw = drawableLinks(allLinks, $visualizableNodes);

			// A node under the pointer may be about to go: hide its tooltip
			tooltip.interrupt().style('opacity', 0);
			tooltipNode = null;

			// Remove all existing nodes and links
			g.selectAll('.link').remove();
			g.selectAll('.node').remove();

			// Get current nodes and links data
			nodes = $visualizableNodes.map((node) => {
				// Double-check position is valid (fallback if ensureNodePositions missed something)
				if (!node.position || node.position.x === undefined || node.position.y === undefined) {
					console.warn(`Missing position for node ${node.id}, generating random position`);
					node.position = { x: Math.random() * 800 + 100, y: Math.random() * 600 + 100 };
				}

				return {
					id: node.id,
					name:
						node.nodeType === 'AbstractAsset'
							? node.nodeName
							: node.nodeType === 'SINDITKG'
								? node.label
								: isVisualizablePropertyType(node.nodeType) && 'propertyName' in node
									? node.propertyName
									: 'Unknown',
					type: node.nodeType, // Use actual nodeType for color mapping
					position: node.position,
					x: node.position.x,
					y: node.position.y,
					isPinned: storedPin(node) !== null, // Track if node was previously pinned
					pin: storedPin(node),
					description:
						node.nodeType === 'AbstractAsset'
							? node.description
							: node.nodeType === 'StreamingProperty'
								? node.description
								: node.nodeType === 'SINDITKG'
									? `Knowledge Graph - ${node.uri}`
									: 'No description',
					nodeType: node.nodeType,
					originalNode: node
				};
			});
			// Nodes the user pinned (fx/fy kept in the store) stay fixed
			for (const d of nodes) {
				const pin = storedPin(d.originalNode);
				if (pin) {
					d.fx = pin.fx;
					d.fy = pin.fy;
				}
			}
			// A redraw for a data change keeps the nodes already on screen where they are (and pinned)
			if (keepPositions) keepDrawnPositions(nodes, previousNodes);
			// Back to the force layout: nodes not pinned start where it had them, or, if it never
			// placed them, at a random place as on a first load
			if (forceStart) {
				for (const d of nodes) {
					if (d.fx != null || d.fy != null) continue;
					const start = forceStart.get(d.id) ?? {
						x: Math.random() * 800 + 100,
						y: Math.random() * 600 + 100
					};
					d.x = start.x;
					d.y = start.y;
				}
			}
			redrawScheduler.markDrawn(graphSnapshot($visualizableNodes, linksToDraw));

			// Compute curvature so parallel links between the same two nodes don't overlap
			const pairCount = new Map<string, number>();
			linksToDraw.forEach((link) => {
				const key = [link.sourceNodeId, link.targetNodeId].sort().join('--');
				pairCount.set(key, (pairCount.get(key) || 0) + 1);
			});
			const pairAssigned = new Map<string, number>();
			const BASE_CURVE = 50;
			links = linksToDraw.map((link) => {
				const key = [link.sourceNodeId, link.targetNodeId].sort().join('--');
				const n = pairCount.get(key) || 1;
				const idx = pairAssigned.get(key) || 0;
				pairAssigned.set(key, idx + 1);
				const curvature = n === 1 ? 0 : (idx - (n - 1) / 2) * BASE_CURVE;
				// Resolve relationship type — structural links get their own type
				const isStructural =
					link.id.startsWith('asset-property-') ||
					link.id.startsWith('kg-asset-') ||
					link.id.startsWith('collection-property-');
				let relType: string;
				if (isStructural) {
					relType = '_structural';
				} else {
					const rawId = link.id.startsWith('relationship-')
						? link.id.slice('relationship-'.length)
						: link.id;
					const relData = get(linksState.relationships).find((r) => r.id === rawId);
					relType = relData?.relationshipType ?? '_default';
				}
				return {
					source: link.sourceNodeId,
					target: link.targetNodeId,
					weight: link.linkWeight,
					id: link.id,
					label: link.linkDescription || '',
					curvature,
					relType
				};
			});

			// Create link elements
			const linkElements = g
				.selectAll<SVGGElement, D3Link>('.link')
				.data(links)
				.enter()
				.append('g')
				.attr('class', 'link');

			// Add wider transparent path first (for easier hovering)
			linkElements
				.append('path')
				.attr('class', 'link-hover-area')
				.attr('stroke', 'transparent')
				.attr('stroke-width', 10)
				.attr('fill', 'none');

			// Add path for each link
			linkElements
				.append('path')
				.attr('class', 'link-line')
				.attr('fill', 'none')
				.attr('stroke', (d: D3Link) => REL_COLORS[d.relType] ?? REL_COLORS['_default'])
				.attr('stroke-opacity', (d: D3Link) => (d.relType === '_structural' ? 0.55 : 0.85))
				.attr('stroke-width', (d: D3Link) => Math.max(Math.sqrt(d.weight) * 1.2, 1.8))
				.attr('stroke-dasharray', (d: D3Link) => (d.relType === '_structural' ? '6 4' : null))
				.attr(
					'marker-end',
					(d: D3Link) => `url(#arrow-${d.relType in REL_COLORS ? d.relType : '_default'})`
				)
				.on('mouseenter', (event: MouseEvent, d: D3Link) => {
					// Show tooltip with link information
					if (isStable) {
						// Get the source and target nodes for display
						const source =
							typeof d.source === 'string'
								? nodes.find((n) => n.id === d.source)
								: (d.source as D3Node);
						const target =
							typeof d.target === 'string'
								? nodes.find((n) => n.id === d.target)
								: (d.target as D3Node);

						// Look up full relationship data for description
						const rawId = d.id.startsWith('relationship-')
							? d.id.slice('relationship-'.length)
							: d.id;
						const relData = get(linksState.relationships).find((r) => r.id === rawId);

						// Calculate position - midpoint of the link
						const x = event.offsetX;
						const y = event.offsetY;

						// Show tooltip with link information
						tooltipNode = null;
						tooltip
							.call((sel) =>
								renderTooltip(
									sel.node() as HTMLDivElement,
									linkTooltipContent(d.label, source?.name, target?.name, relData)
								)
							)
							.call(() => placeTooltip(x, y))
							.transition()
							.duration(200)
							.style('opacity', 0.95);

						// Highlight the link
						d3.select(event.target as Element)
							.transition()
							.duration(200)
							.attr('stroke-width', Math.max(Math.sqrt(d.weight) * 1.5, 3))
							.attr('stroke-opacity', 1);
					}
				})
				.on('mouseleave', (event: MouseEvent, d: D3Link) => {
					// Hide tooltip
					tooltip.transition().duration(200).style('opacity', 0);

					// Return to normal appearance
					d3.select(event.target as Element)
						.transition()
						.duration(200)
						.attr('stroke-width', Math.max(Math.sqrt(d.weight) * 1.2, 1.8))
						.attr('stroke-opacity', d.relType === '_structural' ? 0.55 : 0.85);
				})
				.on('click', (event: MouseEvent, d: D3Link) => {
					event.stopPropagation();
					// Structural links open the source node's edit form
					if (d.relType === '_structural') {
						const sourceId = typeof d.source === 'string' ? d.source : (d.source as D3Node).id;
						const sourceNode = get(nodesState.visualizableNodes).find((n) => n.id === sourceId);
						if (sourceNode) {
							rightPanelState.set({ type: 'node', mode: 'update', data: sourceNode });
						}
						return;
					}
					// Relationship links open the relationship edit form
					const rawId = d.id.startsWith('relationship-')
						? d.id.slice('relationship-'.length)
						: d.id;
					const allRels = get(linksState.relationships);
					const rel = allRels.find((r) => r.id === rawId);
					if (rel) {
						rightPanelState.set({ type: 'relationship', mode: 'update', data: rel });
					}
				});

			// Add link label background (for better readability)
			linkElements
				.append('rect')
				.attr('class', 'link-label-bg')
				.attr('rx', 4)
				.attr('ry', 4)
				.attr('fill', '#00000090')
				.attr('width', (d: D3Link) => d.label!.length * 6 + 10)
				.attr('height', 18)
				.attr(
					'x',
					(d: D3Link) =>
						((d.source as D3Node).x! + (d.target as D3Node).x!) / 2 -
							(d.label!.length * 6) / 2 -
							5 || 0
				)
				.attr('y', (d: D3Link) => ((d.source as D3Node).y! + (d.target as D3Node).y!) / 2 - 15 || 0)
				.attr('opacity', (d: D3Link) => (d.label ? 0.7 : 0));

			// Add labels to links (optional)
			linkElements
				.append('text')
				.attr('class', 'link-label')
				.attr('text-anchor', 'middle')
				.attr('dy', -5)
				.attr('fill', '#ffffff')
				.attr('font-size', '10px')
				.attr('font-weight', (d: D3Link) => (d.weight >= 3 ? 'bold' : 'normal'))
				.attr('opacity', (d: D3Link) => (d.label ? 0.95 : 0))
				.attr('filter', 'drop-shadow(0 1px 2px rgba(0,0,0,0.5))')
				.text((d: D3Link) => d.label || '');

			// Create node elements
			const nodeElements = g
				.selectAll<SVGGElement, D3Node>('.node')
				.data(nodes)
				.enter()
				.append('g')
				.attr('class', 'node')
				.call(
					d3
						.drag<SVGGElement, D3Node>()
						.on('start', dragStarted)
						.on('drag', dragged)
						.on('end', dragEnded)
				)
				.on('click', (event: MouseEvent, d: D3Node) => {
					// Handle node selection
					event.stopPropagation();

					// Check if node is already selected
					const nodeIndex = selectedNodesIds.indexOf(d.id);

					if (event.ctrlKey || event.metaKey) {
						// Multi-select mode
						if (nodeIndex === -1) {
							selectedNodes.set([...selectedNodesIds, d.id]);
						} else {
							const newSelectedNodes = [...selectedNodesIds];
							newSelectedNodes.splice(nodeIndex, 1);
							selectedNodes.set(newSelectedNodes);
						}
					} else {
						// Single select — open right panel for editing
						selectedNodes.set([d.id]);
						rightPanelState.set({
							type: 'node',
							mode: 'update',
							data: withStoredData(d).originalNode
						});
					}
				})
				// Add hover effects without restarting simulation
				.on('mouseenter', (event: MouseEvent, d: D3Node) => {
					// Only apply hover effects if simulation is stable (not moving)
					if (isStable) {
						// Show tooltip with node information
						tooltipNode = d;
						tooltip
							.call((sel) =>
								renderTooltip(sel.node() as HTMLDivElement, nodeTooltipContent(withStoredData(d)))
							)
							.call(() => placeTooltip(event.offsetX, event.offsetY))
							.transition()
							.duration(200)
							.style('opacity', 0.95);

						// Use static CSS classes instead of D3 transitions to prevent movement
						d3.select(event.target as Element)
							.select('.node-circle')
							.classed('node-hover', true);

						// Highlight connected nodes and links
						highlightConnections(d.id);
					}
				})
				.on('mouseleave', (event: MouseEvent) => {
					// Hide tooltip
					tooltipNode = null;
					tooltip.transition().duration(200).style('opacity', 0);

					// Return to normal appearance using class removal
					d3.select(event.target as Element)
						.select('.node-circle')
						.classed('node-hover', false);

					// Remove highlighting
					resetHighlighting();
				})
				// Double-click to pin/unpin nodes
				.on('dblclick', (event: MouseEvent, d: D3Node) => {
					event.stopPropagation(); // The double-click is the node's

					// Toggle the user's pin, not fx/fy: d3 leaves them undefined on a node it never
					// fixed, and a fixed layout sets them on every node (FE-30). The marker goes on
					// the node's group, not the shape under the pointer
					const nodeElement = d3.select(event.currentTarget as SVGGElement);
					if (d.isPinned) {
						// If pinned, unpin; a fixed layout keeps holding the node where it is
						if ((drawnLayout ?? layoutType) === 'force') {
							d.fx = null;
							d.fy = null;
						}
						d.isPinned = false;
						d.pin = null;

						// Update appearance to show unpinned state
						nodeElement.select('.pin-indicator').remove();
					} else {
						// If not pinned, pin at current position
						d.fx = d.x;
						d.fy = d.y;
						d.isPinned = true;
						d.pin = { fx: d.x!, fy: d.y! };

						// Update appearance to show pinned state
						nodeElement
							.append('text')
							.attr('class', 'pin-indicator')
							.attr('text-anchor', 'middle')
							.attr('dy', -28)
							.text('📌')
							.attr('font-size', '14px')
							.attr('fill', '#ffffff')
							.attr('opacity', 0.8)
							.attr('filter', 'drop-shadow(0 1px 2px rgba(0,0,0,0.5))');
					}

					// Update node in store to persist pin state
					if (d.x !== undefined && d.y !== undefined) {
						const nodeUpdate = {
							x: d.x,
							y: d.y,
							fx: d.isPinned ? d.x : null,
							fy: d.isPinned ? d.y : null
						};

						// Update store position
						nodesState.updateNodePosition(d.id, nodeUpdate);
					}
					saveDrawnPins();
				});

			// Add the main node shape — rounded rect for AbstractAsset, circle for others
			nodeElements.each(function (d: D3Node) {
				const fill = (() => {
					switch (d.type) {
						case 'SINDITKG':
							return '#e74c3c';
						case 'AbstractAsset':
							return '#2ecc71';
						case 'AbstractAssetProperty':
							return '#3498db';
						case 'DatabaseProperty':
							return '#16a085';
						case 'StreamingProperty':
							return '#9b59b6';
						case 'TimeseriesProperty':
							return '#e67e22';
						case 'S3ObjectProperty':
							return '#f39c12';
						case 'PropertyCollection':
							return '#e91e63';
						default:
							return '#95a5a6';
					}
				})();
				if (d.type === 'AbstractAsset') {
					const s = 54; // side length
					d3.select(this)
						.append('rect')
						.attr('class', 'node-circle')
						.attr('x', -s / 2)
						.attr('y', -s / 2)
						.attr('width', s)
						.attr('height', s)
						.attr('rx', 8)
						.attr('ry', 8)
						.attr('fill', fill);
				} else if (d.type === 'PropertyCollection') {
					d3.select(this)
						.append('ellipse')
						.attr('class', 'node-circle')
						.attr('rx', 38)
						.attr('ry', 24)
						.attr('fill', fill);
				} else {
					const r = d.type === 'SINDITKG' ? 36 : 26;
					d3.select(this)
						.append('circle')
						.attr('class', 'node-circle')
						.attr('r', r)
						.attr('fill', fill);
				}
			});
			// The stroke shows the selection, also for a node that stays selected (a redraw,
			// the page opened again)
			updateNodeSelectionVisuals();

			// Add pin indicator for pinned nodes
			nodeElements
				.filter((d: D3Node) => d.isPinned === true)
				.append('text')
				.attr('class', 'pin-indicator')
				.attr('text-anchor', 'middle')
				.attr('dy', -15) // Position above the node
				.attr('font-size', '14px')
				.text('📌');

			// Add text labels for nodes
			nodeElements
				.append('text')
				.attr('text-anchor', 'middle')
				.attr('fill', '#000000')
				.attr('font-size', '12px')
				.attr('font-weight', 'bold')
				.attr('class', 'node-label')
				.each(function (d: D3Node) {
					wrapNodeLabel(this as SVGTextElement, d.name || 'Unnamed');
					d.labelWidth = labelWidth(this as SVGTextElement);
				});
			// .attr('filter', 'drop-shadow(0 1px 2px rgba(0,0,0,0.5))');

			// Update simulation with new nodes and links
			simulation.nodes(nodes);
			layoutMinArea = layoutArea(nodes.map(nodeCollisionRadius));
			centreForces(svg.node()?.clientWidth || 1000, svg.node()?.clientHeight || 800);

			// Configure the link force with the current links
			simulation.force<d3.ForceLink<D3Node, D3Link>>('link')?.links(links);

			// Reset stability tracking for a fresh start
			isStable = false;
			stableFrameCount = 0;
			positionStabilityCount = 0;
			lastPositions.clear();
			lastAlpha = 1;
			lastUpdateTime = Date.now();

			// Start simulation with moderate alpha for quicker stabilization
			simulation.alpha(0.3).restart();

			// Define the tick function to update positions on each simulation step
			function ticked() {
				const currentAlpha = simulation.alpha();
				const currentTime = Date.now();

				// Check for simulation stability using multiple criteria
				if (!isStable) {
					// Alpha-based stability check (simulation energy is decreasing)
					if (Math.abs(lastAlpha - currentAlpha) < 0.0003) {
						stableFrameCount++;
					} else {
						stableFrameCount = 0;
					}

					// Position-based stability check (nodes aren't moving much)
					let allNodesStable = true;

					// Check if positions have stabilized
					if (nodes.length > 0) {
						for (const node of nodes) {
							if (node.x === undefined || node.y === undefined) continue;

							const lastPos = lastPositions.get(node.id);
							if (lastPos) {
								if (
									Math.abs(lastPos.x - node.x) > POSITION_CHANGE_THRESHOLD ||
									Math.abs(lastPos.y - node.y) > POSITION_CHANGE_THRESHOLD
								) {
									allNodesStable = false;
									break;
								}
							} else {
								allNodesStable = false;
							}

							// Update last known position
							lastPositions.set(node.id, { x: node.x, y: node.y });
						}
					} else {
						allNodesStable = false;
					}

					if (allNodesStable) {
						positionStabilityCount++;
					} else {
						positionStabilityCount = 0;
					}

					// Let the simulation run for longer to ensure nodes are visible before stabilizing
					// Only check for stability if we have some nodes to display
					if (
						nodes.length > 0 &&
						(stableFrameCount > MAX_STABLE_FRAMES ||
							positionStabilityCount > MAX_STABLE_FRAMES / 2 ||
							currentAlpha <= simulation.alphaMin())
					) {
						// Before considering the layout stable, ensure nodes have reasonable positions
						let allNodesVisible = true;
						for (const node of nodes) {
							// Check if any node has invalid or default coordinates
							if (node.x === undefined || node.y === undefined || isNaN(node.x) || isNaN(node.y)) {
								allNodesVisible = false;
								console.warn(`Node ${node.id} has invalid position: x=${node.x}, y=${node.y}`);
								node.x = Math.random() * 800 + 100;
								node.y = Math.random() * 600 + 100;
							}
						}

						if (allNodesVisible) {
							isStable = true;

							// Stop the simulation completely to prevent further updates
							simulation.alpha(0).stop();

							// Do one final position update to the store
							for (const node of nodes) {
								nodesState.updateNodePosition(node.id, { x: node.x!, y: node.y! });
							}
							fitIfOutOfView();

							return; // Skip further updates
						} else {
							// If nodes aren't all visible, restart the simulation
							stableFrameCount = 0;
							positionStabilityCount = 0;
							simulation.alpha(0.3).restart();
						}
					}

					lastAlpha = currentAlpha;
				}

				// Keep nodes within the drawing area (canvasLayoutBounds: the tools, inspector, header
				// and footer are outside it, F8.1)
				// Get actual dimensions from the container
				const width = svg.node()?.clientWidth || 1000;
				const height = svg.node()?.clientHeight || 800;
				if (width !== containerWidth || height !== containerHeight) centreForces(width, height);

				// Calculate node radius based on type for more accurate boundary checking
				const getNodeRadius = (d: D3Node) => {
					if (d.type === 'SINDITKG') return 45; // KG nodes
					if (d.type === 'AbstractAsset') return 34; // Asset nodes (rect half-diagonal ≈ 27*√2)
					if (d.type === 'PropertyCollection') return 42; // Ellipse semi-major axis + padding
					return 32; // Property nodes (blue)
				};

				// Build a curved SVG path between two nodes.
				// shortened=true trims the endpoint to the target node's boundary (for arrowhead).
				function getLinkPath(d: D3Link, shortened: boolean): string {
					const s = d.source as D3Node,
						t = d.target as D3Node;
					const sx = s.x || 0,
						sy = s.y || 0;
					const txFull = t.x || 0,
						tyFull = t.y || 0;
					const dx = txFull - sx,
						dy = tyFull - sy;
					const dist = Math.sqrt(dx * dx + dy * dy) || 1;
					const r = shortened ? getNodeRadius(t) : 0;
					const ex = txFull - (dx / dist) * r;
					const ey = tyFull - (dy / dist) * r;
					const c = d.curvature || 0;
					if (Math.abs(c) < 1) return `M ${sx} ${sy} L ${ex} ${ey}`;
					// Normalize the perpendicular direction using canonical (sorted) node order so
					// that A→B and B→A both use the same reference axis, placing their curves on
					// opposite sides rather than both landing on the same side.
					const isCanonical = s.id <= t.id;
					const ndx = isCanonical ? dx : -dx;
					const ndy = isCanonical ? dy : -dy;
					const cpx = (sx + txFull) / 2 + (-ndy / dist) * c;
					const cpy = (sy + tyFull) / 2 + (ndx / dist) * c;
					return `M ${sx} ${sy} Q ${cpx} ${cpy} ${ex} ${ey}`;
				}

				// Midpoint on the curve (used for label placement).
				function getLinkMid(d: D3Link): { x: number; y: number } {
					const s = d.source as D3Node,
						t = d.target as D3Node;
					const sx = s.x || 0,
						sy = s.y || 0;
					const tx = t.x || 0,
						ty = t.y || 0;
					const dx = tx - sx,
						dy = ty - sy;
					const dist = Math.sqrt(dx * dx + dy * dy) || 1;
					const c = d.curvature || 0;
					const isCanonical = s.id <= t.id;
					const ndx = isCanonical ? dx : -dx;
					const ndy = isCanonical ? dy : -dy;
					return {
						x: (sx + tx) / 2 + (-ndy / dist) * c,
						y: (sy + ty) / 2 + (ndx / dist) * c
					};
				}

				// Apply bounds to prevent nodes from going too far off-screen or overlapping with UI elements
				nodes.forEach((d) => {
					// Check for invalid positions first and fix them
					if (d.x === undefined || d.y === undefined || isNaN(d.x) || isNaN(d.y)) {
						// Place node in a safe position in the center area
						d.x = width / 2 + (Math.random() * 200 - 100);
						d.y = height / 2 + (Math.random() * 200 - 100);
					}

					// Get this node's radius for boundary calculations
					const nodeRadius = getNodeRadius(d);

					// Only bound non-fixed nodes
					if (d.fx == null || d.fy == null) {
						const b = canvasLayoutBounds(width, height, nodeRadius, layoutMinArea);
						d.x = Math.max(b.minX, Math.min(b.maxX, d.x));
						d.y = Math.max(b.minY, Math.min(b.maxY, d.y));
					}
				});

				// Update hover area - full-length curved path for easier interaction
				linkElements
					.selectAll<SVGPathElement, D3Link>('.link-hover-area')
					.attr('d', (d: D3Link) => getLinkPath(d, false));

				// Update visible link paths - endpoint shortened so arrowhead touches node boundary
				linkElements
					.selectAll<SVGPathElement, D3Link>('.link-line')
					.attr('d', (d: D3Link) => getLinkPath(d, true));

				// Update text position to curve midpoint
				linkElements
					.selectAll<SVGTextElement, D3Link>('.link-label')
					.attr('x', (d: D3Link) => getLinkMid(d).x)
					.attr('y', (d: D3Link) => getLinkMid(d).y);

				// Update background rectangles for labels
				linkElements
					.selectAll<SVGRectElement, D3Link>('.link-label-bg')
					.attr('x', (d: D3Link) => {
						const mid = getLinkMid(d);
						const w = d.label!.length * 6 + 10;
						return mid.x - w / 2;
					})
					.attr('y', (d: D3Link) => getLinkMid(d).y - 15);

				// Update node positions
				nodeElements.attr('transform', (d: D3Node) => `translate(${d.x || 0}, ${d.y || 0})`);

				// Only update store positions if:
				// 1. Not yet stable
				// 2. Alpha is low enough (simulation is settling)
				// 3. Enough time has passed since last update (throttling)
				// 4. Positions have changed significantly
				if (!isStable && currentAlpha < 0.3 && currentTime - lastUpdateTime > UPDATE_THROTTLE) {
					let positionsChanged = false;

					// Detect if any node has moved significantly
					for (const node of nodes) {
						const index = $visualizableNodes.findIndex((n) => n.id === node.id);
						if (index !== -1 && node.x !== undefined && node.y !== undefined) {
							// Only update if position has changed significantly
							if (
								Math.abs(($visualizableNodes[index].position?.x || 0) - node.x) > 2 ||
								Math.abs(($visualizableNodes[index].position?.y || 0) - node.y) > 2
							) {
								positionsChanged = true;
								// Using the nodesState methods to update position
								nodesState.updateNodePosition(node.id, { x: node.x, y: node.y });
							}
						}
					}

					if (positionsChanged) {
						lastUpdateTime = currentTime;
					}
				}
			}

			// Register the tick function with the simulation
			simulation.on('tick', ticked);

			// Functions to highlight connections
			function highlightConnections(nodeId: string) {
				// Dim all nodes and links first
				g.selectAll('.node-circle').transition().duration(200).attr('opacity', 0.3);

				g.selectAll('.node-label').transition().duration(200).attr('opacity', 0.3);

				g.selectAll('.link-line').transition().duration(200).attr('opacity', 0.15);

				// Find connected nodes and links
				const connectedNodeIds = new Set<string>();
				connectedNodeIds.add(nodeId); // Include the selected node

				// Find links connected to this node
				links.forEach((link) => {
					const sourceId = typeof link.source === 'string' ? link.source : link.source.id;
					const targetId = typeof link.target === 'string' ? link.target : link.target.id;

					if (sourceId === nodeId || targetId === nodeId) {
						// Add connected nodes to the set
						if (sourceId !== nodeId) connectedNodeIds.add(sourceId);
						if (targetId !== nodeId) connectedNodeIds.add(targetId);
					}
				});

				// Highlight the connected nodes
				g.selectAll<SVGGElement, D3Node>('.node')
					.filter((d: D3Node) => connectedNodeIds.has(d.id))
					.each(function () {
						// Highlight node
						d3.select(this).select('.node-circle').transition().duration(200).attr('opacity', 1);

						// Highlight label
						d3.select(this)
							.select('.node-label')
							.transition()
							.duration(200)
							.attr('opacity', 1)
							.attr('font-weight', 'bold');
					});

				// Highlight the connected links
				g.selectAll<SVGGElement, D3Link>('.link')
					.filter((d: D3Link) => {
						const sourceId = typeof d.source === 'string' ? d.source : d.source.id;
						const targetId = typeof d.target === 'string' ? d.target : d.target.id;
						return sourceId === nodeId || targetId === nodeId;
					})
					.each(function () {
						d3.select<SVGGElement, D3Link>(this)
							.select<SVGPathElement>('.link-line')
							.transition()
							.duration(200)
							.attr('opacity', 1)
							.attr('stroke-width', (d: D3Link) => Math.max(Math.sqrt(d.weight) * 1.5, 3));

						// Make label visible if there is one
						d3.select(this).select('.link-label').transition().duration(200).attr('opacity', 1);

						d3.select(this)
							.select('.link-label-bg')
							.transition()
							.duration(200)
							.attr('opacity', 0.9);
					});
			}

			// Reset highlighting to normal state
			function resetHighlighting() {
				// Reset all nodes
				g.selectAll('.node-circle').transition().duration(200).attr('opacity', 1);

				g.selectAll('.node-label')
					.transition()
					.duration(200)
					.attr('opacity', 1)
					.attr('font-weight', 'normal');

				// Reset all links
				g.selectAll<SVGPathElement, D3Link>('.link-line')
					.transition()
					.duration(200)
					.attr('opacity', 0.85)
					.attr('stroke-width', (d: D3Link) => Math.max(Math.sqrt(d.weight) * 1.2, 1.8));

				// Reset link labels
				g.selectAll<SVGTextElement, D3Link>('.link-label')
					.transition()
					.duration(200)
					.attr('opacity', (d: D3Link) => (d.label ? 0.95 : 0));

				g.selectAll<SVGRectElement, D3Link>('.link-label-bg')
					.transition()
					.duration(200)
					.attr('opacity', (d: D3Link) => (d.label ? 0.7 : 0));
			}

			// Implementation of releaseAllPinnedNodes for external access
			releaseAllPinnedNodes = () => {
				// Check if simulation exists
				if (!simulation) return;

				// Find pinned nodes
				let hasPinnedNodes = false;

				// Get all nodes from the simulation
				simulation.nodes().forEach((node) => {
					if (node.fx != null || node.fy != null) {
						// Unpin this node
						node.fx = null;
						node.fy = null;
						node.isPinned = false;
						node.pin = null;
						hasPinnedNodes = true;

						// Also update in store
						nodesState.updateNodePosition(node.id, {
							x: node.x || 0,
							y: node.y || 0,
							fx: null,
							fy: null
						});
					}
				});
				saveDrawnPins();

				if (hasPinnedNodes) {
					// Remove pin indicators
					g.selectAll('.pin-indicator').remove();

					// Restart simulation briefly to adjust layout
					isStable = false;
					stableFrameCount = 0;
					positionStabilityCount = 0;
					lastPositions.clear();

					// Start the simulation with gentle alpha
					simulation.alpha(0.2).restart();

					// Set a timeout to stabilize
					setTimeout(() => {
						if (!isStable) {
							isStable = true;
							simulation.stop();
						}
					}, 1500);
				}
			};
		}

		// Define drag behavior functions
		// d3 also reports a click as a drag without movement: only a moved node gets a new pin.
		// Tracked per gesture (mouse or touch point), as touch drags can overlap
		const movedGestures = new Set<unknown>();
		function dragStarted(
			event: d3.D3DragEvent<SVGGElement, D3Node, D3Node | d3.SubjectPosition>,
			d: D3Node
		) {
			if (!event.active) simulation.alphaTarget(0.3).restart();
			movedGestures.delete(event.identifier);

			// If shift is held during drag start, prepare to pin the node; a pinned node stays
			// pinned (dragEnded stores it at its new place)
			d.isPinned = d.isPinned || event.sourceEvent.shiftKey;
		}

		function dragged(
			this: SVGGElement,
			event: d3.D3DragEvent<SVGGElement, D3Node, D3Node | d3.SubjectPosition>,
			d: D3Node
		) {
			const moved = event.dx !== 0 || event.dy !== 0;
			if (moved) movedGestures.add(event.identifier);
			// Update node position directly
			d.x = event.x;
			d.y = event.y;
			// A pinned node moves its pin with it (a refresh may store it before the drag ends)
			if (moved && d.isPinned) d.pin = { fx: event.x, fy: event.y };

			// If node has fixed position (non-force layouts), update fixed coordinates too
			if (d.fx !== null && d.fx !== undefined) {
				d.fx = event.x;
			}
			if (d.fy !== null && d.fy !== undefined) {
				d.fy = event.y;
			}

			// If shift is held or node was already pinned, show the pin indicator
			if (event.sourceEvent.shiftKey || d.isPinned) {
				// Add visual indicator that node will be pinned (on the dragged node's group, not
				// whatever the pointer is over)
				const nodeElement = d3.select(this);

				if (nodeElement.select('.pin-indicator').empty()) {
					nodeElement
						.append('text')
						.attr('class', 'pin-indicator')
						.attr('text-anchor', 'middle')
						.attr('dy', -15)
						.attr('font-size', '14px')
						.text('📌');
				}
			}
		}

		function dragEnded(
			this: SVGGElement,
			event: d3.D3DragEvent<SVGGElement, D3Node, D3Node | d3.SubjectPosition>,
			d: D3Node
		) {
			if (!event.active) simulation.alphaTarget(0);
			const dragMoved = movedGestures.delete(event.identifier);

			if (d.isPinned && !dragMoved && !event.sourceEvent.shiftKey) {
				// A click on a pinned node: its pin stays where it is stored
			} else if (event.sourceEvent.shiftKey || d.isPinned) {
				// Shift held, or a pinned node dragged: pin the node where it is
				d.fx = d.x;
				d.fy = d.y;
				d.isPinned = true;
				d.pin = { fx: d.x!, fy: d.y! };

				// Update store with pinned state
				nodesState.updateNodePosition(d.id, {
					x: d.x!,
					y: d.y!,
					fx: d.x,
					fy: d.y
				});
				saveDrawnPins();
			} else {
				// Just update position without pinning
				nodesState.updateNodePosition(d.id, { x: d.x!, y: d.y! });
			}

			// Additional visual update (in case the simulation doesn't trigger another tick)
			d3.select(this).attr('transform', `translate(${d.x || 0}, ${d.y || 0})`);
		}

		// Initial graph update
		updateGraph();
		if (layoutType === 'force') drawnLayout = 'force';
		// Explicitly start the simulation after initial update
		simulation.alpha(0.3).restart(); // Make sure simulation is started

		// Set a failsafe timer to ensure simulation eventually stops
		setTimeout(() => {
			if (!isStable) {
				isStable = true;
				simulation.stop();

				// Do one final position update
				for (const node of nodes) {
					if (node.x !== undefined && node.y !== undefined) {
						nodesState.updateNodePosition(node.id, { x: node.x, y: node.y });
					}
				}
				fitIfOutOfView();
			}
		}, 8000); // 8 seconds max simulation time

		// Half the width and height of the box around a node's shape and label (F18.4)
		function boxOf(d: D3Node) {
			return nodeBox(d.type, nodeLabelLines(d.name || 'Unnamed'), d.labelWidth);
		}

		// Once the force layout settles: fit the view again if one was asked for and a node's box
		// is outside the drawing area at the current zoom (F18.4)
		function fitIfOutOfView() {
			if (!fitWhenSettled || canvasDestroyed) return;
			fitWhenSettled = false;
			// The view the user zoomed or panned to since the last fit stays (F18.12)
			if (viewMovedByUser) return;
			if ((drawnLayout ?? layoutType) !== 'force') return;
			const width = svg.node()?.clientWidth || 1000;
			const height = svg.node()?.clientHeight || 800;
			const t = d3.zoomTransform(svg.node()!);
			const outside = nodes.some((d) => {
				const box = boxOf(d);
				const [left, top] = t.apply([(d.x ?? 0) - box.halfWidth, (d.y ?? 0) - box.halfHeight]);
				const [right, bottom] = t.apply([(d.x ?? 0) + box.halfWidth, (d.y ?? 0) + box.halfHeight]);
				return left < 0 || top < 0 || right > width || bottom > height;
			});
			if (outside) fitGraphToView();
		}

		// Function to fit all nodes in view - assign to the outer variable
		fitGraphToView = () => {
			if (canvasDestroyed || !svg.node() || !g.node()) return;
			viewMovedByUser = false;

			const containerWidth = svg.node()?.clientWidth || 1000;
			const containerHeight = svg.node()?.clientHeight || 800;

			// Pause the simulation first for more accurate bounds calculation
			const wasRunning = simulationWasRunning(simulation.alpha(), simulation.alphaMin(), isStable);
			const currentAlpha = simulation.alpha();
			simulation.stop();

			// Let the UI update before proceeding
			setTimeout(() => {
				if (canvasDestroyed) return;
				// Get the bounds of all nodes
				const nodeElements = g.selectAll<SVGGElement, D3Node>('.node');
				if (nodeElements.size() === 0) {
					// If no nodes, restart simulation if it was running
					if (wasRunning) simulation.alpha(currentAlpha).restart();
					return;
				}

				// The nodes' centres with generous padding (15% of the smaller side), and their boxes
				// (shape and label), which can be wider than that on a narrow canvas (F18.10)
				const padding = Math.min(containerWidth, containerHeight) * 0.15;
				const { minX, maxX, minY, maxY } = fitBounds(
					nodeElements.data().map((d) => ({ x: d.x || 0, y: d.y || 0, ...boxOf(d) })),
					padding
				)!;

				// Calculate the scale to fit all nodes
				const graphWidth = maxX - minX;
				const graphHeight = maxY - minY;

				// Avoid division by zero
				if (graphWidth === 0 || graphHeight === 0) {
					// Restart the simulation if we need to continue
					if (wasRunning) simulation.alpha(currentAlpha).restart();
					return;
				}

				const scaleX = containerWidth / graphWidth;
				const scaleY = containerHeight / graphHeight;
				let scale = Math.min(scaleX, scaleY);

				// At most 150 %; as far out as the zoom goes (10 %) to show every node and label on a
				// narrow canvas, where the old 30 % floor left some outside (F18.10)
				scale = Math.min(Math.max(scale, 0.1), 1.5);

				// Calculate center points
				const centerX = (minX + maxX) / 2;
				const centerY = (minY + maxY) / 2;

				// Apply transform with smoother animation
				svg
					.transition()
					.duration(1200)
					.ease(d3.easeCubicInOut)
					.call(
						zoom.transform,
						d3.zoomIdentity
							.translate(containerWidth / 2, containerHeight / 2)
							.scale(scale)
							.translate(-centerX, -centerY)
					)
					.on('end', function () {
						if (canvasDestroyed) return;
						// Update the zoom level display
						zoomLevel = scale;

						// Settle again only if the simulation was still running before the fit
						if (wasRunning) {
							// Clear stability tracking for a fresh start
							isStable = false;
							stableFrameCount = 0;
							positionStabilityCount = 0;
							lastPositions.clear();

							// Restart with gentle alpha to settle quickly
							simulation.alpha(0.1).restart();

							// Force stabilization after a short timeout if not stabilized naturally
							setTimeout(() => {
								if (!isStable && !canvasDestroyed) {
									isStable = true;
									simulation.stop();

									// Final position update to store
									for (const node of nodes) {
										if (node.x !== undefined && node.y !== undefined) {
											nodesState.updateNodePosition(node.id, { x: node.x, y: node.y });
										}
									}
									fitIfOutOfView();
								}
							}, 1200); // Shorter timeout - visual fit is more important than perfect physics
						} else {
							// If it was stable or had cooled, keep it that way
							isStable = true;
							simulation.stop();
						}
					});
			}, 50); // Short delay is enough since we already stopped the simulation
		};

		// Fit the view again when the drawing area changes size (the window, a panel) unless the
		// user has zoomed or panned since the last fit; while the force layout runs, the fit once
		// it settles does (F18.12)
		let drawnSize = { width: svg.node()?.clientWidth || 0, height: svg.node()?.clientHeight || 0 };
		function fitAfterResize() {
			if (canvasDestroyed) return;
			const width = svg.node()?.clientWidth || 0;
			const height = svg.node()?.clientHeight || 0;
			if (!width || !height || (width === drawnSize.width && height === drawnSize.height)) return;
			drawnSize = { width, height };
			if (viewMovedByUser || nodes.length === 0) return;
			const forceRunning =
				(drawnLayout ?? layoutType) === 'force' &&
				simulationWasRunning(simulation.alpha(), simulation.alphaMin(), isStable);
			if (forceRunning) fitWhenSettled = true;
			else fitGraphToView();
		}
		resizeObserver?.disconnect();
		if (typeof ResizeObserver !== 'undefined') {
			resizeObserver = new ResizeObserver(() => {
				clearTimeout(resizeFit);
				resizeFit = setTimeout(fitAfterResize, 150);
			});
			resizeObserver.observe(svgContainer);
		}

		// Assign updateGraph to the module-level variable so it can be called from applyLayout
		updateGraphFunction = updateGraph;

		// Apply a saved fixed layout to the nodes drawn now (it also fits the view); nodes that
		// arrive later get it from the redraw for the new set of nodes (redrawForDataChange)
		if (layoutType !== 'force' && nodes.length > 0) {
			applyLayout(true);
		} else {
			// Initial fit view to ensure all nodes are visible
			setTimeout(fitGraphToView, 300);
			fitWhenSettled = true;
		}

		// Redraw when the nodes or links change (see redrawScheduler); positions, pins and,
		// unless the set of nodes changed, the zoom stay as they are
		redrawForDataChange = (kind) => {
			if (canvasDestroyed) return;
			isStable = false; // Reset stability to ensure proper layout
			stableFrameCount = 0;
			positionStabilityCount = 0;
			lastPositions.clear(); // Reset position tracking

			updateGraph(true);

			if (layoutType !== 'force' && (kind === 'nodes' || layoutAwaitingRedraw)) {
				// A fixed layout places the new set of nodes, or applies a layout chosen while
				// loading (and fits the view)
				// (a layout chosen while loading places every node)
				const chosen = layoutAwaitingRedraw;
				layoutAwaitingRedraw = false;
				applyLayout(!chosen);
				return;
			}
			simulation.alpha(kind === 'nodes' ? 0.6 : 0.3).restart();

			// Wait for graph to update before fitting new nodes into view
			if (kind === 'nodes') {
				if (pendingFit) clearTimeout(pendingFit);
				pendingFit = setTimeout(() => {
					pendingFit = null;
					fitGraphToView();
				}, 300);
				fitWhenSettled = true;
			}
		};
	}

	// Store for cleanup variables
	let pendingFit: ReturnType<typeof setTimeout> | null = null;
	let resizeObserver: ResizeObserver | undefined;
	let resizeFit: ReturnType<typeof setTimeout> | undefined;
	let simulation: d3.Simulation<D3Node, undefined>;

	onDestroy(() => {
		canvasDestroyed = true;
		livePoller?.stop();
		unsubscribeRefreshTrigger();
		unsubscribeScope();
		unsubscribeLinkMode();
		unsubscribeSelection();
		redrawScheduler.dispose();
		if (pendingFit) clearTimeout(pendingFit);
		resizeObserver?.disconnect();
		clearTimeout(resizeFit);
		clearTimeout(inspectorScroll);
		if (layoutFallback) clearTimeout(layoutFallback);
		svgElement?.interrupt(); // stop a fit-to-view zoom in progress
		const canvas = canvasRef;
		if (!canvas) return;

		canvas.removeEventListener('mousedown', handleMouseDown);
		window.removeEventListener('mousemove', handleMouseMove);
		window.removeEventListener('mouseup', handleMouseUp);
		canvas.removeEventListener('click', handleCanvasClick);
		canvas.removeEventListener('wheel', handleMouseWheel);

		if (simulation) simulation.stop();
	});
</script>

<svelte:head><title>Knowledge Graph – SINDIT</title></svelte:head>

<svelte:window on:keydown={handleKeyDown} bind:innerWidth={windowWidth} />

<div class="canvas-page">
	<div class="canvas-layout h-full w-full flex flex-row min-h-0 max-h-full">
		<!-- Toolbox Sidebar -->
		{#if showToolbox}
			<div
				class="toolbox-sidebar-container flex-shrink-0 h-full min-h-0 flex flex-col"
				class:overlay={narrow && !isToolboxCollapsed}
				style:--edit-actions-height={narrow && !isToolboxCollapsed && editActionsHeight > 0
					? `${editActionsHeight}px`
					: undefined}
			>
				<ToolboxSidebar
					collapsed={isToolboxCollapsed}
					onCollapse={!isToolboxCollapsed && (narrow || overlayRight)
						? toggleToolboxCollapsed
						: undefined}
					onExpand={isToolboxCollapsed && (narrow || overlayRight)
						? toggleToolboxCollapsed
						: undefined}
				/>
			</div>
		{/if}

		<!-- Main Content Area -->
		<div
			class="main-columns flex-1 h-full min-h-0 flex flex-row gap-0 max-h-full"
			class:overlay-right={overlayRight}
		>
			<!-- Canvas Area -->
			<div class="canvas-scroll flex-1 h-full min-h-0 overflow-hidden max-h-full flex flex-col">
				<!-- Canvas Controls -->
				<div class="canvas-controls">
					<div class="controls-left">
						{#if !showToolbox}
							<button class="control-btn" on:click={toggleToolbox} title="Show Toolbox">
								<svg
									width="16"
									height="16"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
								>
									<path d="M3 6h18M3 12h18M3 18h18" />
								</svg>
							</button>
						{/if}
						<button
							class="control-btn"
							on:click={toggleToolboxCollapsed}
							title={isToolboxCollapsed ? 'Expand Sidebar' : 'Collapse Sidebar'}
						>
							{#if isToolboxCollapsed}
								<svg
									width="16"
									height="16"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7" />
								</svg>
							{:else}
								<svg
									width="16"
									height="16"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d="M15 19l-7-7 7-7" />
								</svg>
							{/if}
						</button>
						<!-- <button class="control-btn" title="Fit Graph to View" on:click={fitGraphToView}>
                            <svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                                <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
                                <circle cx="8.5" cy="8.5" r="1.5"></circle>
                                <polyline points="21 15 16 10 5 21"></polyline>
                            </svg>
                        </button>
                        <button class="control-btn" title="Release All Pinned Nodes" on:click={releaseAllPinnedNodes}>
                            <svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                                <path d="M16 10V4a2 2 0 00-2-2h-4a2 2 0 00-2 2v6m10 0h2a2 2 0 012 2v6a2 2 0 01-2 2H6a2 2 0 01-2-2v-6a2 2 0 012-2h2m8 0V8a2 2 0 10-4 0v2h4z"></path>
                            </svg>
                        </button> -->
						<div class="zoom-display">
							{Math.round(zoomLevel * 100)}%
						</div>
						<div class="node-counts">
							<span class="count-item">Nodes: {$visualizableNodes.length}</span>
						</div>
					</div>

					<div class="controls-right">
						<button class="control-btn" title="Fit Graph to View" on:click={fitGraphToView}>
							<svg
								width="16"
								height="16"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								viewBox="0 0 24 24"
							>
								<path
									stroke-linecap="round"
									stroke-linejoin="round"
									d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"
								/>
							</svg>
						</button>
						<button class="control-btn" title="Refresh Data" on:click={refreshData}>
							<svg
								width="16"
								height="16"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								viewBox="0 0 24 24"
							>
								<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
								<path d="M21 3v5h-5" />
								<path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
								<path d="M3 21v-5h5" />
							</svg>
						</button>
						<div class="layout-selector">
							<label for="layout-select" class="layout-label">Layout:</label>
							<select
								id="layout-select"
								bind:value={layoutType}
								on:change={() => applyLayout()}
								class="layout-select"
							>
								<option value="force">Force</option>
								<option value="tree">Tree</option>
								<option value="radial">Radial</option>
								<option value="circular">Circular</option>
								<option value="grid">Grid</option>
							</select>
						</div>
						<!-- <button class="control-btn" on:click={triggerReLayout} title="Re-organize Layout">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
                                <circle cx="9" cy="9" r="2"/>
                                <circle cx="15" cy="15" r="2"/>
                                <path d="M9 11l6 4"/>
                            </svg>
                        </button> -->
						<button
							class="control-btn"
							on:click={toggleJSONEditor}
							title={showJSONEditor ? 'Hide Inspector' : 'Show Inspector'}
						>
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
							>
								<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
								<polyline points="14,2 14,8 20,8" />
								<line x1="16" y1="13" x2="8" y2="13" />
								<line x1="16" y1="17" x2="8" y2="17" />
								<polyline points="10,9 9,9 8,9" />
							</svg>
						</button>
					</div>
				</div>

				<!-- Canvas Container -->
				<div class="canvas-container h-full min-h-0 relative flex-1">
					<!-- D3 Force Graph Visualization -->
					<div
						bind:this={svgContainer}
						class="d3-container"
						on:click={handleCanvasClick}
						role="presentation"
						style="width: 100%; height: 100%; position: absolute; top: 0; left: 0; z-index: 10; pointer-events: all;"
					></div>

					<canvas
						class="canvas"
						bind:this={canvasRef}
						on:wheel={handleMouseWheel}
						on:mousedown={handleMouseDown}
						on:mousemove={handleMouseMove}
						on:mouseup={handleMouseUp}
						on:click={handleCanvasClick}
					></canvas>
					<div class="canvas-content" bind:this={canvasContent}>
						<!-- Original node and link components are hidden now that we use D3 for rendering -->
						<!-- We're keeping the structure for backward compatibility -->
					</div>

					<!-- Canvas Status: a failed load is an error, not an empty graph (FE-26) -->
					{#if loadError}
						<div class="load-error-overlay">
							<LoadError message={loadError} retry={refreshData} retrying={isLoadingGraph} />
						</div>
					{:else if !$selectedWorkspace && !$workspaceSwitching && !$workspaceLookupRunning}
						<!-- No workspace known (e.g. its lookup failed): nothing loads until one is -->
						<div class="load-error-overlay">
							<LoadError
								message="The active workspace could not be found. Try again, or choose one on the Workspaces page."
								reason={$workspaceLookupFailure}
								retry={() => void getCurrentWorkspace()}
							/>
						</div>
					{:else if $selectedWorkspace && $visualizableNodes.length === 0 && $canvasDataLoadedForWorkspace === $selectedWorkspace}
						<div class="empty-state">
							<div class="empty-state-content">
								<svg
									width="48"
									height="48"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									stroke-width="1.5"
								>
									<circle cx="12" cy="12" r="10" />
									<line x1="12" y1="8" x2="12" y2="12" />
									<line x1="12" y1="16" x2="12.01" y2="16" />
								</svg>
								<h3>No nodes yet</h3>
								<p>Create your first node using the toolbox on the left</p>
							</div>
						</div>
					{/if}

					<!-- A failed read of the live values: quiet, the next read tries again (F8.2) -->
					{#if liveValuesFailed && !loadError}
						<div class="live-values-notice" role="status">
							Live values could not be updated; trying again. {liveValuesReason}
						</div>
					{/if}

					<!-- Help, behind a "?" button; open by itself on the first visit (F10.5b) -->
					<CanvasHelp graph={svgContainer} />
				</div>
			</div>

			<!-- Right Panel (Create / Update Node or Relationship) -->
			<RightPanel bind:actionsHeight={editActionsHeight} />

			<!-- JSON Editor Panel -->
			{#if showJSONEditor}
				<div
					class="json-editor-scroll flex-shrink-0 h-full min-h-0 overflow-y-auto max-h-full flex flex-col"
					class:overlay={overlayRight}
				>
					<div class="json-editor-container {darkMode} h-full min-h-0 flex flex-col">
						<div class="json-editor-header">
							<h3 class="text-sm font-semibold">Data Inspector</h3>
							<button class="close-btn" on:click={toggleJSONEditor} title="Close Inspector">
								<svg
									width="16"
									height="16"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
								>
									<line x1="18" y1="6" x2="6" y2="18" />
									<line x1="6" y1="6" x2="18" y2="18" />
								</svg>
							</button>
						</div>
						<div class="json-editor {darkMode} flex-1 min-h-0" bind:this={jsonEditorElement}>
							<JSONEditor
								bind:this={jsonEditor}
								bind:content
								onChangeMode={handleInspectorModeChange}
							/>
						</div>
					</div>
				</div>
			{/if}
		</div>
	</div>
</div>

<style>
	@import 'svelte-jsoneditor/themes/jse-theme-dark.css'; /* D3 Force Graph Styles */
	.d3-container {
		width: 100%;
		height: 100%;
		background: transparent;
		pointer-events: all;
		overflow: hidden; /* Clip content to prevent overflow behind UI elements */
	}

	.d3-force-graph {
		width: 100%;
		height: 100%;
		background: transparent;
		overflow: hidden; /* Prevent graph content from overflowing container boundaries */
	}

	:global(.node) {
		cursor: pointer;
	}

	:global(.node-circle) {
		transition: stroke-width 0.2s ease;
	}

	:global(.node-circle.node-hover) {
		filter: brightness(1.1);
		stroke: white;
		stroke-width: 2.5px;
		stroke-opacity: 0.8;
	}

	:global(.node-label) {
		pointer-events: none;
		font-family: 'Inter', 'Segoe UI', system-ui, sans-serif;
		user-select: none;
	}

	:global(.node-type-asset) {
		filter: drop-shadow(0 4px 8px rgba(46, 204, 113, 0.5));
	}

	:global(.node-type-kg) {
		filter: drop-shadow(0 5px 10px rgba(231, 76, 60, 0.6)); /* Red shadow for KG */
	}

	:global(.node-type-property) {
		filter: drop-shadow(0 4px 8px rgba(52, 152, 219, 0.5)); /* Blue shadow for properties */
	}

	:global(.node.selected .node-circle) {
		stroke: #f1c40f;
		stroke-width: 4px;
		filter: brightness(1.2) drop-shadow(0 0 20px rgba(243, 156, 18, 0.8));
	}

	:global(.pin-indicator) {
		pointer-events: none;
		font-family: 'Inter', 'Segoe UI', system-ui, sans-serif;
	}

	:global(.graph-tooltip) {
		font-family: 'Inter', 'Segoe UI', system-ui, sans-serif;
		line-height: 1.4;
		/* a long name or URI without spaces wraps instead of running out of the tooltip */
		overflow-wrap: anywhere;
	}

	:global(.tooltip-title) {
		font-weight: 600;
		font-size: 13px;
		margin-bottom: 4px;
		color: #f8f9fa;
		display: flex;
		justify-content: space-between;
		align-items: center;
	}

	:global(.tooltip-type) {
		font-size: 11px;
		color: #94a3b8;
		margin-bottom: 6px;
		text-transform: uppercase;
		letter-spacing: 0.5px;
	}

	:global(.tooltip-body) {
		font-size: 12px;
		color: #e2e8f0;
	}

	:global(.tooltip-body strong) {
		color: #f8f9fa;
		font-weight: 500;
	}

	:global(.pin-indicator) {
		font-size: 10px;
		margin-left: 6px;
	}

	:global(.link-line) {
		transition: all 0.3s ease;
		stroke-linecap: round;
	}

	:global(.link:hover .link-line) {
		stroke-width: 4px;
		stroke-opacity: 1;
		filter: drop-shadow(0 0 3px rgba(255, 255, 255, 0.5));
	}

	:global(.link:hover .link-label) {
		font-weight: bold;
		opacity: 1;
		font-size: 12px;
		transform: scale(1.1);
	}

	:global(.link:hover .link-label-bg) {
		opacity: 0.9;
	}

	:global(.link-label) {
		font-family: 'Inter', 'Segoe UI', system-ui, sans-serif;
		font-size: 10px;
		pointer-events: none;
		transition: all 0.2s ease;
		text-shadow: 0 1px 3px rgba(0, 0, 0, 0.8);
	}

	:global(.dark) .link-label {
		fill: #f8f9fa;
	}

	:global(.link-hover-area) {
		opacity: 0;
		cursor: pointer;
		stroke-linecap: round;
	}

	/* Layout Selector Styles */
	.layout-selector {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		margin-left: 1rem;
	}

	.layout-label {
		font-size: 0.875rem;
		font-weight: 500;
		color: #374151;
	}

	:global(.dark) .layout-label {
		color: #cbd5e1;
	}

	.layout-select {
		padding: 0.375rem 0.75rem;
		font-size: 0.875rem;
		border: 1px solid #d1d5db;
		border-radius: 0.375rem;
		background: white;
		color: #374151;
		cursor: pointer;
		transition: all 0.2s ease;
	}

	.layout-select:hover {
		border-color: #9ca3af;
	}

	.layout-select:focus {
		outline: none;
		border-color: #3b82f6;
		box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.1);
	}

	:global(.dark) .layout-select {
		background: #334155;
		border-color: #475569;
		color: #f1f5f9;
	}

	:global(.dark) .layout-select:hover {
		border-color: #64748b;
	}

	:global(.dark) .layout-select:focus {
		border-color: #60a5fa;
		box-shadow: 0 0 0 3px rgba(96, 165, 250, 0.1);
	}

	.canvas-page {
		position: relative;
		display: flex;
		width: 100%;
		height: 100vh;
		min-height: 0;
		gap: 0;
		margin: 0;
		padding: 0;
		max-height: 100vh;
		background: rgb(248, 250, 252);
	}

	:global(.dark) .canvas-page {
		background: #0f172a;
	}

	.canvas-layout {
		display: flex;
		flex-direction: row;
		width: 100%;
		height: 100%;
		min-height: 0;
		max-height: 100vh;
		gap: 0;
	}

	.toolbox-sidebar-container {
		height: 100%;
		min-height: 0;
		display: flex;
		flex-direction: column;
		background: none;
		z-index: 20;
		max-height: 100%;
		overflow-y: auto;
		transition:
			transform 0.3s ease,
			opacity 0.3s ease;
	}

	/* Below 600 px the expanded tools lie over the canvas; their collapsed strip keeps its
	   place, so the canvas keeps its size (F18.12) */
	.toolbox-sidebar-container.overlay {
		position: relative;
		width: 60px;
		overflow: visible;
		z-index: 40;
	}

	.toolbox-sidebar-container.overlay :global(.toolbox-sidebar) {
		position: absolute;
		top: 0;
		bottom: 0;
		left: 0;
		width: 280px;
		min-width: 0;
		max-width: calc(100vw - 60px);
		box-shadow: 4px 0 12px rgba(0, 0, 0, 0.15);
	}

	/* Edit Node's actions lie over the tools' bottom: their last rows scroll up above them (F19.1) */
	.toolbox-sidebar-container.overlay :global(.toolbox-content) {
		padding-bottom: var(--edit-actions-height, 0px);
	}

	.main-columns {
		position: relative;
		display: flex;
		flex-direction: row;
		flex: 1 1 0%;
		height: 100%;
		min-height: 0;
		max-height: 100vh;
		gap: 0;
		overflow: hidden;
		background: transparent;
	}

	/* The node editor beside the canvas shrinks where the canvas would get less than 200 px;
	   below 600 px, or where beside it they would get less than 240 px each, it and the
	   inspector lie over the canvas, at most its width (F18.12, rightPanelsOverlay) */
	.main-columns :global(.right-panel) {
		flex-shrink: 1;
		min-width: 0;
	}

	.main-columns.overlay-right :global(.right-panel),
	.json-editor-scroll.overlay {
		position: absolute;
		top: 0;
		right: 0;
		bottom: 0;
		max-width: 100%;
		box-shadow: -4px 0 12px rgba(0, 0, 0, 0.15);
	}

	.main-columns.overlay-right :global(.right-panel) {
		width: min(340px, 100%);
	}

	/* Lying over the canvas, Edit Node makes no stacking layer of its own, so its parts can lie
	   at different heights: its form over the inspector and under the expanded tools (whose
	   Collapse Tools button stays in reach), its actions over the tools too (F19.1) */
	.main-columns.overlay-right :global(.right-panel > *) {
		position: relative;
		z-index: 35;
		box-shadow: -8px 0 8px -8px rgba(0, 0, 0, 0.3);
	}

	.main-columns.overlay-right :global(.right-panel > .panel-body) {
		flex: 1 1 auto;
		background: inherit;
	}

	.main-columns.overlay-right :global(.right-panel > .panel-footer) {
		z-index: 45;
	}

	.json-editor-scroll.overlay {
		width: min(380px, 100%);
		z-index: 30;
	}

	.canvas-scroll {
		min-width: min(200px, 100%);
		flex: 1 1 0%;
		height: 100%;
		min-height: 0;
		max-height: 100vh;
		overflow: hidden;
		display: flex;
		flex-direction: column;
	}

	/* Canvas Controls */
	.canvas-controls {
		display: flex;
		align-items: center;
		justify-content: space-between;
		/* in a narrow canvas the buttons wrap instead of leaving it (F18.12) */
		flex-wrap: wrap;
		gap: 8px;
		padding: 16px;
		background: #ffffff;
		border-bottom: 1px solid #e5e7eb;
		min-height: 64px;
		z-index: 10;
	}

	:global(.dark) .canvas-controls {
		background: #334155;
		border-bottom: 1px solid #374151;
	}

	.controls-left,
	.controls-center,
	.controls-right {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}

	.control-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 32px;
		height: 32px;
		background: transparent;
		border: 1px solid #e5e7eb;
		border-radius: 6px;
		color: #6b7280;
		cursor: pointer;
		transition: all 0.2s ease;
	}

	.control-btn:hover {
		background: #f9fafb;
		border-color: #d1d5db;
		color: #374151;
	}

	:global(.dark) .control-btn {
		border-color: #475569;
		color: #94a3b8;
	}

	:global(.dark) .control-btn:hover {
		background: #334155;
		border-color: #64748b;
		color: #f1f5f9;
	}

	.zoom-display {
		font-size: 12px;
		font-weight: 500;
		color: #4b5563;
		padding: 4px 8px;
		background: #f3f4f6;
		border-radius: 4px;
		min-width: 50px;
		text-align: center;
	}

	:global(.dark) .zoom-display {
		color: #cbd5e1;
		background: #374151;
	}

	.node-counts {
		display: flex;
		gap: 12px;
		align-items: center;
		flex-wrap: wrap;
	}

	.count-item {
		font-size: 11px;
		font-weight: 600;
		padding: 2px 6px;
		background: rgba(255, 255, 255, 0.1);
		border-radius: 4px;
		white-space: nowrap;
		color: #6b7280;
	}

	:global(.dark) .count-item {
		background: rgba(0, 0, 0, 0.2);
		color: #94a3b8;
	}

	.json-editor-scroll {
		width: 380px;
		/* shrinks where the canvas would get less than 200 px (F18.12) */
		flex-shrink: 1;
		min-width: 0;
		max-width: 480px;
		height: 100%;
		min-height: 0;
		max-height: 100vh;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		border-left: 1px solid #e5e7eb;
	}

	:global(.dark) .json-editor-scroll {
		border-left: 1px solid #374151;
	}

	.json-editor-container {
		width: 100%;
		height: 100%;
		min-height: 0;
		display: flex;
		flex-direction: column;
		background: white;
		/* svelte-jsoneditor's menu, brackets, tags, gutter and table headers reach 4.5:1 (F18.1) */
		--jse-theme-color: #2563eb;
		--jse-theme-color-highlight: #1d4ed8;
		--jse-delimiter-color: #666666;
		--jse-tag-background: #e5e5e5;
		--jse-tag-color: #000000;
		--jse-panel-color-readonly: #616161;
		--jse-text-readonly: #616161;
		/* values also on the selected node's highlight (#e8e8e8) */
		--jse-value-color-string: #006b00;
		--jse-value-color-url: #006b00;
		--jse-value-color-number: #c0311f;
		--jse-value-color-boolean: #9a4c00;
	}

	.json-editor-container.jse-theme-dark {
		background: #1e293b;
		color: white;
	}

	/* The dark theme's class on the editor sets its own values; these are lighter (F18.1) */
	.json-editor.jse-theme-dark {
		--jse-theme-color-highlight: #1d4ed8;
		--jse-tag-color: #ffffff;
		--jse-panel-color-readonly: #b0b0b0;
		--jse-text-readonly: #b0b0b0;
		/* on the selected node's highlight (#333333) */
		--jse-delimiter-color: #a3a3a3;
		--jse-value-color-boolean: #75b5ea;
		--jse-value-color-null: #75b5ea;
	}

	.json-editor-header {
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 16px;
		border-bottom: 1px solid #e5e7eb;
		background: #ffffff;
		min-height: 64px;
	}

	:global(.dark) .json-editor-header {
		border-bottom: 1px solid #374151;
		background: #334155;
	}

	.json-editor-header h3 {
		font-size: 16px;
		font-weight: 600;
		color: #374151;
		margin: 0;
	}

	:global(.dark) .json-editor-header h3 {
		color: #f1f5f9;
	}

	.close-btn {
		background: none;
		border: none;
		color: #6b7280;
		cursor: pointer;
		padding: 4px;
		border-radius: 4px;
		transition: all 0.2s ease;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.close-btn:hover {
		background: #f3f4f6;
		color: #374151;
	}

	:global(.dark) .close-btn {
		color: #94a3b8;
	}

	:global(.dark) .close-btn:hover {
		background: #475569;
		color: #f1f5f9;
	}

	.json-editor {
		flex: 1;
		min-height: 0;
		background: transparent;
	}

	/* The table view highlights the selected cell only: show its row as selected too */
	.json-editor
		:global(
			.jse-table-mode .jse-contents .jse-table-row:has(.jse-selected-value) > .jse-table-cell
		) {
		background: var(--jse-selection-background-inactive-color, #e8e8e8);
	}

	.canvas-container {
		position: relative;
		overflow: hidden;
		width: 100%;
		height: 100%;
		background: rgb(250, 250, 250);
		flex: 1;
	}

	:global(.dark) .canvas-container {
		background: #1a1a1a;
	}

	.canvas {
		position: absolute;
		width: 100%;
		height: 100%;
		top: 0;
		left: 0;
		z-index: 0;
		cursor: grab;
	}

	.canvas:active {
		cursor: grabbing;
	}

	.canvas-content {
		position: absolute;
		top: 50%;
		left: 50%;
		z-index: 1;
		transform-origin: 0 0;
	}

	/* A failed load, above the graph */
	.load-error-overlay {
		position: absolute;
		top: 16px;
		left: 50%;
		transform: translateX(-50%);
		width: min(560px, calc(100% - 32px));
		z-index: 20;
	}

	/* Empty State */
	.empty-state {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		bottom: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		z-index: 5;
	}

	.empty-state-content {
		text-align: center;
		color: #6b7280;
		max-width: 300px;
	}

	:global(.dark) .empty-state-content {
		color: #94a3b8;
	}

	.empty-state-content svg {
		margin: 0 auto 16px;
		opacity: 0.5;
	}

	.empty-state-content h3 {
		font-size: 18px;
		font-weight: 600;
		margin: 0 0 8px 0;
		color: #374151;
	}

	:global(.dark) .empty-state-content h3 {
		color: #f1f5f9;
	}

	.empty-state-content p {
		font-size: 14px;
		margin: 0;
		opacity: 0.8;
	}

	.live-values-notice {
		position: absolute;
		bottom: 20px;
		left: 50%;
		transform: translateX(-50%);
		background: rgba(15, 23, 42, 0.75);
		color: rgb(226, 232, 240);
		padding: 4px 10px;
		border-radius: 6px;
		font-size: 12px;
		z-index: 5;
		pointer-events: none;
	}
</style>
