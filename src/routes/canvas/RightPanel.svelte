<script lang="ts">
	import { fly, type FlyParams } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import { onDestroy, onMount } from 'svelte';
	import { get } from 'svelte/store';
	import { rightPanelState, selectedNodes, backendNodesData, kgRefreshTrigger } from '$lib/stores';
	import { getToastState } from '$lib/components/states/toast-state.svelte';
	import { getNodesState } from '$lib/components/states/nodes-state.svelte';
	import { getLinksState } from '$lib/components/states/links-state.svelte';
	import { getConnectionsState } from '$lib/components/states/connections.svelte';
	import {
		currentScope,
		isCurrentScope,
		workspaceSwitching,
		workspaceUnconfirmed
	} from '$lib/session-state';
	import {
		createRelationship,
		deleteRelationship,
		deleteNode,
		addPropertyToAssetNode,
		createAbstractNode,
		createAbstractPropertyNode,
		createSINDITKGNode,
		createDatabasePropertyNode,
		createStreamingPropertyNode,
		createTimeseriesPropertyNode,
		createS3PropertyNode,
		createPropertyCollectionNode,
		updateNode,
		getNode
	} from '$apis/sindit-backend/kg';
	import { getBackendUri, getApiBaseUri, getNodeIdFromBackendUri, linkedUri } from '$lib/utils/uri';
	import { isVisualizablePropertyType } from '$lib/utils/validators';
	import { toVisualizableNode } from '$lib/utils/node-processor';
	import { toFormText, fromFormText, putIfChanged } from '$lib/utils/edit-form';
	import { getWorkspace } from '$apis/sindit-backend/workspace';
	import { getAllDataTypes, getAllUnits, searchUnits } from '$apis/sindit-backend/metamodel';
	import UriCombobox from '$lib/components/uri-combobox.svelte';
	import LookupFailed from '$lib/components/lookup-failed.svelte';
	import { focusOnMount } from '$lib/utils/focus';
	import {
		jsonWithoutBlankKey,
		sameJson,
		stringKeyOf,
		withStringKey,
		withoutBlankKey
	} from '$lib/utils/json-key';
	import { failureText, lookupFailureText, SignInChangedError } from '$lib/errors';
	import type {
		AbstractAssetProperty,
		AbstractRelationship,
		DatabaseProperty,
		NodeUri,
		PropertyCollection,
		Relationship,
		RelationshipNodeType,
		S3ObjectProperty,
		StoredValue,
		StreamingProperty,
		TimeseriesProperty,
		VisualizableNode,
		Connection,
		ReturnedDataTypeAllDataTypes,
		ReturnedDataTypeAllUnits
	} from '$lib/types';

	const toastState = getToastState();
	const nodesState = getNodesState();
	const linksState = getLinksState();
	const connectionsState = getConnectionsState();

	// ---- Shared ----
	function closePanel() {
		rightPanelState.set({ type: null, mode: 'create' });
	}

	// While a workspace switch runs, or while the active workspace is unknown (after a switch
	// whose outcome is unknown, or before a new session has looked it up), the backend may be
	// in another workspace: a write from this panel waits until the active one is known
	function refuseWhileSwitching(): boolean {
		if (!get(workspaceSwitching) && !get(workspaceUnconfirmed)) return false;
		toastState.add(
			'Workspace Switch Running',
			'Wait until any workspace switch has finished and the active workspace is known (the Workspaces page shows it), then try again.',
			'error'
		);
		return true;
	}

	// ---- Node form ----
	type NodeTypeOption =
		| 'SINDITKG'
		| 'AbstractAsset'
		| 'AbstractAssetProperty'
		| 'DatabaseProperty'
		| 'StreamingProperty'
		| 'TimeseriesProperty'
		| 'S3ObjectProperty'
		| 'PropertyCollection';

	const NODE_TYPE_OPTIONS: Array<{ value: NodeTypeOption; label: string }> = [
		{ value: 'SINDITKG', label: 'KG Root (SINDITKG)' },
		{ value: 'AbstractAsset', label: 'Asset (AbstractAsset)' },
		{ value: 'AbstractAssetProperty', label: 'Generic Property' },
		{ value: 'DatabaseProperty', label: 'Database Property' },
		{ value: 'StreamingProperty', label: 'Streaming Property (MQTT)' },
		{ value: 'TimeseriesProperty', label: 'Timeseries Property (InfluxDB)' },
		{ value: 'S3ObjectProperty', label: 'S3 Object Property' },
		{ value: 'PropertyCollection', label: 'Property Collection' }
	];

	let selectedNodeType: NodeTypeOption = 'AbstractAsset';
	let formSubmitting = false;
	let uriPrefix = '';
	let uriManuallyEdited = false;

	// Shared URI
	let formUri = '';

	// AbstractAsset fields
	let assetLabel = '';
	let assetDescription = '';
	let assetType = '';
	let assetLinkedPropertyIds: string[] = []; // IDs of existing properties linked to this asset
	let collectionLinkedPropertyIds: string[] = []; // IDs of properties in a PropertyCollection
	let allPropertyNodes: VisualizableNode[] = []; // available properties for selection

	// SINDITKG fields
	let kgLabel = '';
	let kgLinkedAssetIds: string[] = [];
	let allAssetNodes: VisualizableNode[] = [];

	function toggleKGAsset(id: string, e: Event) {
		const checked = (e.currentTarget as HTMLInputElement).checked;
		if (checked) {
			kgLinkedAssetIds = [...kgLinkedAssetIds, id];
		} else {
			kgLinkedAssetIds = kgLinkedAssetIds.filter((x) => x !== id);
		}
	}

	function toggleLinkedProperty(id: string, e: Event) {
		const checked = (e.currentTarget as HTMLInputElement).checked;
		if (checked) {
			assetLinkedPropertyIds = [...assetLinkedPropertyIds, id];
		} else {
			assetLinkedPropertyIds = assetLinkedPropertyIds.filter((x) => x !== id);
		}
	}

	function toggleCollectionProperty(id: string, e: Event) {
		const checked = (e.currentTarget as HTMLInputElement).checked;
		if (checked) {
			collectionLinkedPropertyIds = [...collectionLinkedPropertyIds, id];
		} else {
			collectionLinkedPropertyIds = collectionLinkedPropertyIds.filter((x) => x !== id);
		}
	}

	function getPropertyDisplayName(prop: VisualizableNode): string {
		return (prop as { propertyName?: string }).propertyName ?? prop.id;
	}

	// Shared property fields (all non-AbstractAsset types)
	let propertyName = '';
	let propertyDescription = '';
	let propertyValue = '';
	let propertyValueTimestamp = '';
	let propertySemanticID = '';
	let propertyDataTypeUri = '';
	let propertyUnitUri = '';
	let propertyConnectionId = ''; // URI of the selected connection

	// DatabaseProperty / TimeseriesProperty
	let dbQuery = '';

	// StreamingProperty
	let streamingTopic = '';
	let streamingPath = '';

	// TimeseriesProperty
	let tsIdentifiersJson = '';
	let tsRetrievalMethod = '';
	let tsTagsJson = '';
	let tsIdentifiersError = '';
	let tsTagsError = '';
	// The organisation field reads and writes `org` in the identifiers JSON, which stays the
	// source of truth (F8.8); while that isn't a JSON object the field can't be edited
	let tsOrg = '';
	$: tsOrgEditable = syncTsOrg(tsIdentifiersJson);

	function syncTsOrg(json: string): boolean {
		const org = stringKeyOf(json, 'org');
		// Keeps what is typed (e.g. a trailing space) while the JSON holds the same organisation;
		// shows none while the JSON can't give one (not another property's)
		if (org === null) tsOrg = '';
		else if (org !== tsOrg.trim()) tsOrg = org;
		return org !== null;
	}

	function onTsOrgInput(value: string) {
		tsOrg = value;
		tsIdentifiersJson = withStringKey(tsIdentifiersJson, 'org', value) ?? tsIdentifiersJson;
	}

	// S3ObjectProperty
	let s3Bucket = '';
	let s3Key = '';
	let s3UrlMode = '';

	// Available connections for dropdowns
	let allConnections: Connection[] = [];

	// Available data types and units from backend metamodel
	let availableDataTypes: ReturnedDataTypeAllDataTypes[] = [];
	let availableUnits: ReturnedDataTypeAllUnits[] = [];

	// Why a list could not be loaded, or a unit field's latest search failed: a hint under the
	// field, whose URI can still be typed (F10.1)
	let dataTypesFailure: string | null = null;
	let unitsFailure: string | null = null;
	let propUnitSearchFailure: string | null = null;
	let relUnitSearchFailure: string | null = null;

	/** Starts a load; the check it returns says whether it is still the latest, in its scope. */
	function loadCounter() {
		let latest = 0;
		return () => {
			const load = ++latest;
			const scope = currentScope();
			return () => load === latest && isCurrentScope(scope);
		};
	}
	const startDataTypesLoad = loadCounter();
	const startUnitsLoad = loadCounter();

	async function loadDataTypes() {
		const current = startDataTypesLoad();
		try {
			const dataTypes = await getAllDataTypes();
			if (!current()) return;
			availableDataTypes = dataTypes;
			dataTypesFailure = null;
		} catch (error) {
			if (current()) dataTypesFailure = lookupFailureText(error);
		}
	}

	async function loadUnits() {
		const current = startUnitsLoad();
		try {
			const units = await getAllUnits();
			if (!current()) return;
			availableUnits = units;
			unitsFailure = null;
		} catch (error) {
			if (current()) unitsFailure = lookupFailureText(error);
		}
	}

	// Each list on its own: a field shows its suggestions, or why they are missing, as soon as
	// its own list answers
	function loadMetamodel() {
		void loadDataTypes();
		void loadUnits();
	}

	// A metamodel item may come without a label (or name): its URI stands in for it
	const labelOrUri = (label: unknown, uri: string) =>
		typeof label === 'string' && label.trim() ? label : uri;

	// Adapter: data type items for UriCombobox
	$: dataTypeItems = availableDataTypes.map((dt) => ({
		uri: dt.uri,
		label: labelOrUri(dt.label, dt.uri)
	}));

	// Adapter: unit items for UriCombobox initial/fallback list
	$: unitItems = availableUnits.map((u) => ({
		uri: u.uri,
		label: `${labelOrUri(u.prefName, u.uri)}${u.code ? ' [' + u.code + ']' : ''}`
	}));

	// A unit field's failed search says why; else a failed list of units
	$: propUnitHint = propUnitSearchFailure ?? unitsFailure;
	$: relUnitHint = relUnitSearchFailure ?? unitsFailure;
	const searchFailureText = (failure: { error: unknown } | null) =>
		failure ? lookupFailureText(failure.error) : null;

	// Adapter: unit search function for UriCombobox (uses backend search endpoint)
	async function unitSearchFn(q: string): Promise<Array<{ uri: string; label: string }>> {
		const results = await searchUnits(q);
		return results.map((u) => ({
			uri: u.uri,
			label: `${labelOrUri(u.prefName, u.uri)}${u.symbol ? ' (' + u.symbol + ')' : u.code ? ' [' + u.code + ']' : ''}`
		}));
	}

	function slugify(text: string): string {
		return text
			.trim()
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '');
	}

	/** The URI from the name, unless the user edited the URI; also once the prefix is known (F14.7b) */
	function onNameInput() {
		if (!uriManuallyEdited && uriPrefix) {
			const name =
				selectedNodeType === 'SINDITKG'
					? kgLabel
					: selectedNodeType === 'AbstractAsset'
						? assetLabel
						: propertyName;
			const slug = slugify(name) || 'node';
			formUri = `${uriPrefix}${slug}`;
		}
	}

	function onUriInput() {
		uriManuallyEdited = true;
	}

	// The first field of the form takes the focus when the panel opens, not when the user
	// changes the node type (the focus stays on the type selector, e.g. for the arrow keys)
	let focusFirstField = true;

	function onNodeTypeChange() {
		focusFirstField = false;
		// Reset type-specific fields when switching types
		assetType = '';
		propertyValue = '';
		propertyValueTimestamp = '';
		propertySemanticID = '';
		dbQuery = '';
		streamingTopic = '';
		streamingPath = '';
		tsIdentifiersJson = '';
		tsRetrievalMethod = '';
		tsTagsJson = '';
		tsIdentifiersError = '';
		tsTagsError = '';
		s3Bucket = '';
		s3Key = '';
		s3UrlMode = '';
		propertyConnectionId = '';
		uriManuallyEdited = false;
		// Regenerate URI slug from whichever name is set
		onNameInput();
	}

	const CONNECTION_TYPE_TO_NODE_TYPE: Record<string, NodeTypeOption> = {
		MQTT: 'StreamingProperty',
		InfluxDB: 'TimeseriesProperty',
		S3: 'S3ObjectProperty',
		PostgreSQL: 'DatabaseProperty'
	};

	// In edit mode a connector-specific property keeps its type, so only connections of its
	// kind can be chosen (and the one it has, whatever its kind)
	$: connectionChoices = (() => {
		if (!isEditMode) return allConnections;
		const kind = Object.keys(CONNECTION_TYPE_TO_NODE_TYPE).find(
			(type) => CONNECTION_TYPE_TO_NODE_TYPE[type] === selectedNodeType
		);
		if (!kind) return allConnections;
		return allConnections.filter(
			(c) => c.connectionType === kind || c.id === initialForm.propertyConnectionId
		);
	})();

	function onConnectionChange() {
		// The type of an existing node can't be changed (the update keeps the stored class); a
		// generic property can have a connection of any kind and keeps its type
		if (isEditMode || !propertyConnectionId || selectedNodeType === 'AbstractAssetProperty') return;
		const conn = allConnections.find((c) => c.id === propertyConnectionId);
		if (!conn) return;
		const mapped = CONNECTION_TYPE_TO_NODE_TYPE[conn.connectionType];
		if (mapped && mapped !== selectedNodeType) {
			selectedNodeType = mapped;
			// Reset the type-specific fields but keep the chosen connection
			dbQuery = '';
			streamingTopic = '';
			streamingPath = '';
			tsIdentifiersJson = '';
			tsRetrievalMethod = '';
			tsTagsJson = '';
			tsIdentifiersError = '';
			tsTagsError = '';
			s3Bucket = '';
			s3Key = '';
			s3UrlMode = '';
		}
	}

	// The text of the edit form's fields as prefilled, to send only the fields the user changed
	let initialForm: ReturnType<typeof formFields> = formFields();
	// The linked nodes as prefilled: a list is sent only if its members changed, so a link
	// added elsewhere meanwhile isn't removed by an edit of another field
	let initialLinks = linkSelections();

	function linkSelections() {
		const key = (ids: string[]) => [...ids].sort().join('\n');
		return {
			assets: key(kgLinkedAssetIds),
			assetProperties: key(assetLinkedPropertyIds),
			collectionProperties: key(collectionLinkedPropertyIds)
		};
	}

	function formFields() {
		return {
			kgLabel,
			assetLabel,
			assetDescription,
			assetType,
			propertyName,
			propertyDescription,
			propertyValue,
			propertyValueTimestamp,
			propertySemanticID,
			propertyDataTypeUri,
			propertyUnitUri,
			propertyConnectionId,
			dbQuery,
			streamingTopic,
			streamingPath,
			tsIdentifiersJson,
			tsRetrievalMethod,
			tsTagsJson,
			s3Bucket,
			s3Key,
			s3UrlMode
		};
	}

	// What the form reads from the node it edits: a node of any kind, as the canvas or the
	// backend gave it (each kind has only some of these fields)
	type NodeFormData = {
		id: string;
		uri?: string;
		nodeType?: string;
		label?: string;
		nodeName?: string;
		description?: string;
		assetType?: string;
		assets?: unknown[];
		assetProperties?: unknown[];
		collectionProperties?: unknown[];
		propertyName?: string;
		propertyValue?: StoredValue;
		propertyValueTimestamp?: string | number;
		propertySemanticID?: NodeUri | string;
		propertyDataType?: NodeUri | string;
		propertyUnit?: NodeUri | string;
		propertyConnection?: NodeUri;
		query?: string;
		streamingTopic?: string;
		streamingPath?: string;
		timeseriesIdentifiers?: Record<string, unknown>;
		timeseriesRetrievalMethod?: string;
		timeseriesTags?: Record<string, unknown>;
		bucket?: string;
		key?: string;
		urlMode?: string;
	};

	function prefillFormFromNode(node: NodeFormData) {
		selectedNodeType = (node.nodeType ?? 'AbstractAsset') as NodeTypeOption;
		formUri = node.id ?? '';
		uriManuallyEdited = true;

		if (selectedNodeType === 'SINDITKG') {
			kgLabel = node.label ?? node.nodeName ?? '';
			kgLinkedAssetIds = (node.assets ?? [])
				.map((a) => getNodeIdFromBackendUri(linkedUri(a)))
				.filter(Boolean);
		} else if (selectedNodeType === 'AbstractAsset') {
			assetLabel = node.nodeName ?? node.label ?? '';
			assetDescription = node.description ?? '';
			assetType = node.assetType ?? '';
			// Populate linked properties from assetProperties array
			assetLinkedPropertyIds = (node.assetProperties ?? [])
				.map((p) => getNodeIdFromBackendUri(linkedUri(p)))
				.filter(Boolean);
		} else {
			propertyName = node.propertyName ?? '';
			propertyDescription = node.description ?? '';
			// Populate linked properties for PropertyCollection
			if (selectedNodeType === 'PropertyCollection') {
				collectionLinkedPropertyIds = (node.collectionProperties ?? [])
					.map((p) => getNodeIdFromBackendUri(linkedUri(p)))
					.filter(Boolean);
			} else {
				collectionLinkedPropertyIds = [];
			}
			propertyValue = toFormText(node.propertyValue);
			propertyValueTimestamp = toFormText(node.propertyValueTimestamp);
			propertySemanticID = linkedUri(node.propertySemanticID);
			propertyDataTypeUri = linkedUri(node.propertyDataType);
			propertyUnitUri = linkedUri(node.propertyUnit);
			// Connections are known by their full URI (FE-29)
			propertyConnectionId = node.propertyConnection?.uri ?? '';

			// DatabaseProperty / TimeseriesProperty
			dbQuery = node.query ?? '';

			// StreamingProperty
			streamingTopic = node.streamingTopic ?? '';
			streamingPath = node.streamingPath ?? '';

			// TimeseriesProperty
			tsIdentifiersJson = node.timeseriesIdentifiers
				? JSON.stringify(node.timeseriesIdentifiers, null, 2)
				: '';
			tsRetrievalMethod = node.timeseriesRetrievalMethod ?? '';
			tsTagsJson = node.timeseriesTags ? JSON.stringify(node.timeseriesTags, null, 2) : '';
			tsIdentifiersError = '';
			tsTagsError = '';

			// S3ObjectProperty
			s3Bucket = node.bucket ?? '';
			s3Key = node.key ?? '';
			s3UrlMode = node.urlMode ?? '';
		}
		initialForm = formFields();
		initialLinks = linkSelections();
	}

	// The timeseries identifiers are changed when what a save sends differs from the stored
	// ones: another key order is no change, a blank org alone is none, but removing a stored
	// blank org is one (F8.8)
	function identifiersChanged(): boolean {
		const stored = initialForm.tsIdentifiersJson;
		return (
			!sameJson(tsIdentifiersJson, stored) &&
			!sameJson(jsonWithoutBlankKey(tsIdentifiersJson, 'org'), stored)
		);
	}

	// The edit form holds a change a save would send (a field, as its save compares it, or a
	// list of linked nodes)
	function hasUnsavedEdits(): boolean {
		const form = formFields();
		const fields = Object.keys(form) as (keyof typeof form)[];
		const changed = fields.some((field) =>
			field === 'tsIdentifiersJson'
				? identifiersChanged()
				: form[field].trim() !== initialForm[field].trim()
		);
		return changed || JSON.stringify(linkSelections()) !== JSON.stringify(initialLinks);
	}

	// The node in Edit Node leaving the selection (Ctrl+click on it in the graph, or the
	// toolbox's list) closes the panel, as Escape does, unless its form has unsaved edits: then
	// it stays open to save or close. A node added to the selection changes nothing.
	let previousSelection: string[] = get(selectedNodes);
	const unsubscribeSelection = selectedNodes.subscribe((ids) => {
		const before = previousSelection;
		previousSelection = ids;
		const panel = get(rightPanelState);
		if (panel.type !== 'node' || panel.mode !== 'update' || !panel.data) return;
		const id = (panel.data as NodeFormData).id;
		if (before.includes(id) && !ids.includes(id) && !hasUnsavedEdits()) closePanel();
	});
	onDestroy(unsubscribeSelection);

	function prefillRelationshipFromData(rel: Relationship) {
		// Use relationshipType (the semantic string) to find the matching dropdown option
		const match =
			RELATIONSHIP_OPTIONS.find((r) => r.relationshipType === rel.relationshipType) ??
			RELATIONSHIP_OPTIONS.find((r) => r.nodeType === rel.nodeType);
		if (match && match.nodeType !== 'AbstractRelationship') {
			relType = match.nodeType;
			relCustomType = '';
		} else {
			// Unknown type — fall back to custom
			relType = 'AbstractRelationship';
			relCustomType = rel.relationshipType ?? '';
		}
		relDescription = rel.relationshipDescription ?? '';
		relSemanticID = linkedUri(rel.relationshipSemanticID);
		relValue = toFormText(rel.relationshipValue);
		relUnit = linkedUri(rel.relationshipUnit);
		relSourceId = rel.relationshipSource?.uri
			? getNodeIdFromBackendUri(rel.relationshipSource.uri)
			: '';
		relTargetId = rel.relationshipTarget?.uri
			? getNodeIdFromBackendUri(rel.relationshipTarget.uri)
			: '';
	}

	async function loadWorkspacePrefix() {
		try {
			const workspaceResponse = await getWorkspace();
			const wsUri: string =
				(workspaceResponse as { uri?: string } | null)?.uri ??
				workspaceResponse?.workspace_uri ??
				'';
			if (wsUri) {
				const sepIdx = Math.max(wsUri.lastIndexOf('#'), wsUri.lastIndexOf('/'));
				uriPrefix = sepIdx >= 0 ? wsUri.substring(0, sepIdx + 1) : wsUri + '#';
				onNameInput();
			}
		} catch (_) {
			try {
				uriPrefix = getApiBaseUri();
				onNameInput();
			} catch (_) {
				// No base URI configured either: the URI field stays as it is
			}
		}
	}

	// Type and URI of an existing node are fixed: the update can apply neither
	$: isEditMode = $rightPanelState.mode === 'update';
	// Required when creating; an existing property may have none, or have it removed
	$: requiresConnection =
		!isEditMode &&
		(selectedNodeType === 'StreamingProperty' || selectedNodeType === 'TimeseriesProperty');

	$: isNodeFormValid = (() => {
		if (!formUri.trim()) return false;
		if (selectedNodeType === 'SINDITKG') return kgLabel.trim().length > 0;
		if (selectedNodeType === 'AbstractAsset') return assetLabel.trim().length > 0;
		if (!propertyName.trim()) return false;
		if (selectedNodeType === 'StreamingProperty') {
			return (
				streamingTopic.trim().length > 0 && (!requiresConnection || propertyConnectionId.length > 0)
			);
		}
		if (selectedNodeType === 'TimeseriesProperty') {
			return !requiresConnection || propertyConnectionId.length > 0;
		}
		if (selectedNodeType === 'S3ObjectProperty') {
			return s3Bucket.trim().length > 0 && s3Key.trim().length > 0;
		}
		return true;
	})();

	function parseJsonField(
		value: string,
		errorVar: 'tsIdentifiersError' | 'tsTagsError'
	): Record<string, unknown> | undefined {
		if (!value.trim()) {
			if (errorVar === 'tsIdentifiersError') tsIdentifiersError = '';
			else tsTagsError = '';
			return undefined;
		}
		try {
			const parsed = JSON.parse(value);
			if (errorVar === 'tsIdentifiersError') tsIdentifiersError = '';
			else tsTagsError = '';
			return parsed;
		} catch (_) {
			if (errorVar === 'tsIdentifiersError') tsIdentifiersError = 'Invalid JSON';
			else tsTagsError = 'Invalid JSON';
			return undefined;
		}
	}

	async function handleCreateNode() {
		if (!isNodeFormValid) return;
		if (refuseWhileSwitching()) return;
		formSubmitting = true;
		// Signed out or switched workspace while the writes run: what follows belongs to the
		// earlier session or workspace, so nothing more is written, shown or stored (FE-05)
		const scope = currentScope();
		try {
			const position = $rightPanelState.position ?? {
				x: Math.random() * 800 + 100,
				y: Math.random() * 600 + 100
			};
			const uri = formUri.trim();
			const localId = getNodeIdFromBackendUri(uri);
			// The form as submitted: while the writes run, the panel may be switched to another
			// node, which refills the form
			const panel = $rightPanelState;
			const nodeType = selectedNodeType;
			const displayName =
				nodeType === 'SINDITKG'
					? kgLabel.trim()
					: nodeType === 'AbstractAsset'
						? assetLabel.trim()
						: propertyName.trim();
			// Assets and KG roots are created under the form's URI, properties under their id
			const createdId = nodeType === 'SINDITKG' || nodeType === 'AbstractAsset' ? uri : localId;

			if (nodeType === 'SINDITKG') {
				const linkedAssetIds = [...kgLinkedAssetIds];
				await createSINDITKGNode(uri, displayName, linkedAssetIds);
				if (!isCurrentScope(scope)) return;
				nodesState.addSINDITKGNode(
					localId,
					displayName,
					uri,
					linkedAssetIds.map((id) => ({ uri: getBackendUri(id) }))
				);
			} else if (nodeType === 'AbstractAsset') {
				const description = assetDescription.trim();
				const type = assetType.trim() || undefined;
				const chosen = assetLinkedPropertyIds.map((id) => {
					const prop = allPropertyNodes.find((p) => p.id === id);
					return { id, name: prop ? getPropertyDisplayName(prop) : id };
				});
				await createAbstractNode(uri, displayName, description, type);
				if (!isCurrentScope(scope)) return;
				// Link the chosen properties one by one; the asset shows only the links written
				const linkedProps: Array<{ uri: string }> = [];
				const failedLinks: string[] = [];
				// Why linking stopped: the browser's sign-in is no longer the tab's (F11.1)
				let linkingStopped: string | null = null;
				for (const { id, name } of chosen) {
					try {
						await addPropertyToAssetNode(uri, id);
						linkedProps.push({ uri: getBackendUri(id) });
					} catch (err) {
						if (err instanceof SignInChangedError) {
							linkingStopped = failureText(err);
							break;
						}
						failedLinks.push(`${name} (${failureText(err)})`);
					}
					// No more links once the backend may be in another workspace
					if (!isCurrentScope(scope)) return;
				}
				// Also after a refused link (the loop's check was skipped)
				if (!isCurrentScope(scope)) return;
				nodesState.addVisualizableNode({
					id: localId,
					nodeType: 'AbstractAsset',
					nodeName: displayName,
					description,
					position,
					assetProperties: linkedProps,
					assetType: type
				});
				if (linkingStopped !== null) {
					// No more writes, nor a read of the browser's other account
					toastState.add(
						'Properties Not Linked',
						`Asset "${displayName}" was created, but linking its properties stopped: ${linkingStopped}`,
						'error'
					);
					return;
				}
				if (failedLinks.length > 0) {
					toastState.add(
						'Properties Not Linked',
						`Asset "${displayName}" was created, but these properties could not be linked to it: ${failedLinks.join(', ')}. Edit the asset to link them.`,
						'error'
					);
				}
			} else if (selectedNodeType === 'AbstractAssetProperty') {
				const prop: AbstractAssetProperty = {
					id: localId,
					nodeType: 'AbstractAssetProperty',
					propertyName: propertyName.trim(),
					description: propertyDescription.trim(),
					propertyValue: propertyValue.trim() || '',
					propertyValueTimestamp: propertyValueTimestamp.trim() || undefined,
					propertySemanticID: propertySemanticID.trim()
						? { uri: propertySemanticID.trim() }
						: undefined,
					propertyDataType: propertyDataTypeUri.trim()
						? { uri: propertyDataTypeUri.trim() }
						: undefined,
					propertyUnit: propertyUnitUri.trim() ? { uri: propertyUnitUri.trim() } : undefined,
					propertyConnection: propertyConnectionId ? { uri: propertyConnectionId } : undefined,
					position
				};
				await createAbstractPropertyNode(prop);
				if (!isCurrentScope(scope)) return;
				nodesState.addVisualizableNode(prop);
			} else if (selectedNodeType === 'DatabaseProperty') {
				const prop: DatabaseProperty = {
					id: localId,
					nodeType: 'DatabaseProperty',
					propertyName: propertyName.trim(),
					description: propertyDescription.trim(),
					propertyValue: propertyValue.trim() || undefined,
					propertyValueTimestamp: propertyValueTimestamp.trim() || undefined,
					propertySemanticID: propertySemanticID.trim()
						? { uri: propertySemanticID.trim() }
						: undefined,
					propertyDataType: propertyDataTypeUri.trim()
						? { uri: propertyDataTypeUri.trim() }
						: undefined,
					propertyUnit: propertyUnitUri.trim() ? { uri: propertyUnitUri.trim() } : undefined,
					propertyConnection: propertyConnectionId ? { uri: propertyConnectionId } : { uri: '' },
					query: dbQuery.trim() || undefined,
					position
				};
				await createDatabasePropertyNode(prop);
				if (!isCurrentScope(scope)) return;
				nodesState.addVisualizableNode(prop);
			} else if (selectedNodeType === 'StreamingProperty') {
				const prop: StreamingProperty & { propertyConnection: NodeUri } = {
					id: localId,
					nodeType: 'StreamingProperty',
					propertyName: propertyName.trim(),
					description: propertyDescription.trim(),
					propertyValue: propertyValue.trim() || undefined,
					propertyValueTimestamp: propertyValueTimestamp.trim() || undefined,
					propertySemanticID: propertySemanticID.trim()
						? { uri: propertySemanticID.trim() }
						: undefined,
					propertyDataType: propertyDataTypeUri.trim()
						? { uri: propertyDataTypeUri.trim() }
						: undefined,
					propertyUnit: propertyUnitUri.trim() ? { uri: propertyUnitUri.trim() } : undefined,
					propertyConnection: { uri: propertyConnectionId },
					streamingTopic: streamingTopic.trim(),
					streamingPath: streamingPath.trim(),
					position
				};
				await createStreamingPropertyNode(prop);
				if (!isCurrentScope(scope)) return;
				nodesState.addVisualizableNode(prop);
			} else if (selectedNodeType === 'TimeseriesProperty') {
				const tsIdentifiers = parseJsonField(tsIdentifiersJson, 'tsIdentifiersError');
				const tsTags = parseJsonField(tsTagsJson, 'tsTagsError');
				if (tsIdentifiersError || tsTagsError) {
					toastState.add('Validation Error', 'Fix JSON fields before submitting.', 'error');
					return;
				}
				const prop: TimeseriesProperty & { propertyConnection: NodeUri } = {
					id: localId,
					nodeType: 'TimeseriesProperty',
					propertyName: propertyName.trim(),
					description: propertyDescription.trim(),
					propertyValue: propertyValue.trim() || undefined,
					propertyValueTimestamp: propertyValueTimestamp.trim() || undefined,
					propertySemanticID: propertySemanticID.trim()
						? { uri: propertySemanticID.trim() }
						: undefined,
					propertyDataType: propertyDataTypeUri.trim()
						? { uri: propertyDataTypeUri.trim() }
						: undefined,
					propertyUnit: propertyUnitUri.trim() ? { uri: propertyUnitUri.trim() } : undefined,
					propertyConnection: { uri: propertyConnectionId },
					query: dbQuery.trim() || undefined,
					// A blank org is left out, so the connection's applies
					timeseriesIdentifiers: withoutBlankKey(tsIdentifiers, 'org'),
					timeseriesRetrievalMethod: tsRetrievalMethod.trim() || undefined,
					timeseriesTags: tsTags,
					position
				};
				await createTimeseriesPropertyNode(prop);
				if (!isCurrentScope(scope)) return;
				nodesState.addVisualizableNode(prop);
			} else if (selectedNodeType === 'S3ObjectProperty') {
				const prop: S3ObjectProperty = {
					id: localId,
					nodeType: 'S3ObjectProperty',
					propertyName: propertyName.trim(),
					description: propertyDescription.trim(),
					propertyValue: propertyValue.trim() || undefined,
					propertyValueTimestamp: propertyValueTimestamp.trim() || undefined,
					propertySemanticID: propertySemanticID.trim()
						? { uri: propertySemanticID.trim() }
						: undefined,
					propertyDataType: propertyDataTypeUri.trim()
						? { uri: propertyDataTypeUri.trim() }
						: undefined,
					propertyUnit: propertyUnitUri.trim() ? { uri: propertyUnitUri.trim() } : undefined,
					propertyConnection: propertyConnectionId ? { uri: propertyConnectionId } : { uri: '' },
					bucket: s3Bucket.trim(),
					key: s3Key.trim(),
					urlMode: s3UrlMode || undefined,
					position
				};
				await createS3PropertyNode(prop);
				if (!isCurrentScope(scope)) return;
				nodesState.addVisualizableNode(prop);
			} else if (selectedNodeType === 'PropertyCollection') {
				const prop: PropertyCollection = {
					id: localId,
					nodeType: 'PropertyCollection',
					propertyName: propertyName.trim(),
					description: propertyDescription.trim(),
					propertyValue: propertyValue.trim() || undefined,
					propertyValueTimestamp: propertyValueTimestamp.trim() || undefined,
					propertySemanticID: propertySemanticID.trim()
						? { uri: propertySemanticID.trim() }
						: undefined,
					propertyDataType: propertyDataTypeUri.trim()
						? { uri: propertyDataTypeUri.trim() }
						: undefined,
					propertyUnit: propertyUnitUri.trim() ? { uri: propertyUnitUri.trim() } : undefined,
					collectionProperties: collectionLinkedPropertyIds.map((id) => ({
						uri: getBackendUri(id)
					})),
					position
				};
				await createPropertyCollectionNode(prop);
				if (!isCurrentScope(scope)) return;
				nodesState.addVisualizableNode(prop);
			}

			toastState.add('Node Created', `${nodeType} "${displayName}" has been created.`, 'info');
			// Sync the data inspector by fetching the freshly-created node from the backend
			try {
				const backendNode = await getNode(createdId);
				if (backendNode && isCurrentScope(scope)) {
					backendNodesData.update((nodes) => [...nodes, backendNode]);
				}
			} catch (_) {
				/* non-fatal — inspector will update on next full reload */
			}
			if (!isCurrentScope(scope)) return;
			kgRefreshTrigger.update((n) => n + 1);
			// Leave a panel opened meanwhile for another node as it is
			if (get(rightPanelState) === panel) closePanel();
		} catch (err) {
			if (!isCurrentScope(scope)) return;
			toastState.add('Error', `Failed to create node: ${failureText(err)}`, 'error');
		} finally {
			formSubmitting = false;
		}
	}

	// ---- Relationship form ----
	const RELATIONSHIP_OPTIONS: Array<{
		nodeType: RelationshipNodeType;
		relationshipType: string;
		label: string;
	}> = [
		{ nodeType: 'ConsistOfRelationship', relationshipType: 'consistsOf', label: 'Consists Of' },
		{ nodeType: 'PartOfRelationship', relationshipType: 'partOf', label: 'Part Of' },
		{ nodeType: 'ConnectedToRelationship', relationshipType: 'connectedTo', label: 'Connected To' },
		{ nodeType: 'DependsOnRelationship', relationshipType: 'dependsOn', label: 'Depends On' },
		{ nodeType: 'DerivedFromRelationship', relationshipType: 'derivedFrom', label: 'Derived From' },
		{ nodeType: 'MonitorsRelationship', relationshipType: 'monitors', label: 'Monitors' },
		{ nodeType: 'ControlsRelationship', relationshipType: 'controls', label: 'Controls' },
		{ nodeType: 'SimulatesRelationship', relationshipType: 'simulates', label: 'Simulates' },
		{ nodeType: 'UsesRelationship', relationshipType: 'uses', label: 'Uses' },
		{
			nodeType: 'CommunicatesWithRelationship',
			relationshipType: 'communicatesWith',
			label: 'Communicates With'
		},
		{ nodeType: 'IsTypeOfRelationship', relationshipType: 'isTypeOf', label: 'Is Type Of' },
		{ nodeType: 'AbstractRelationship', relationshipType: '', label: 'Custom…' }
	];

	let allNodes: VisualizableNode[] = [];
	let relSourceId = '';
	let relTargetId = '';
	let relType: RelationshipNodeType = RELATIONSHIP_OPTIONS[0].nodeType;
	let relCustomType = ''; // used when relType === 'AbstractRelationship'
	let relDescription = '';
	let relSemanticID = '';
	let relValue = '';
	let relUnit = '';
	let relFormSubmitting = false;

	function getNodeDisplayName(node: VisualizableNode): string {
		if (node.nodeType === 'AbstractAsset') return node.nodeName;
		if (node.nodeType === 'SINDITKG') return node.label;
		return (node as { propertyName?: string }).propertyName ?? node.id;
	}

	$: selectedRelOption =
		RELATIONSHIP_OPTIONS.find((r) => r.nodeType === relType) ?? RELATIONSHIP_OPTIONS[0];

	// The actual relationshipType string sent to the backend
	$: effectiveRelType =
		relType === 'AbstractRelationship' ? relCustomType.trim() : selectedRelOption.relationshipType;

	$: isRelFormValid =
		relSourceId.length > 0 &&
		relTargetId.length > 0 &&
		relSourceId !== relTargetId &&
		(relType !== 'AbstractRelationship' || relCustomType.trim().length > 0);

	async function handleCreateRelationship() {
		if (!isRelFormValid) return;
		if (refuseWhileSwitching()) return;
		relFormSubmitting = true;
		const scope = currentScope();
		try {
			const relId = crypto.randomUUID();
			const sourceUri = getBackendUri(relSourceId);
			const targetUri = getBackendUri(relTargetId);
			const rel: AbstractRelationship = {
				id: relId,
				nodeType: selectedRelOption.nodeType,
				relationshipType: effectiveRelType,
				relationshipDescription: relDescription.trim() || undefined,
				relationshipSemanticID: relSemanticID.trim() ? { uri: relSemanticID.trim() } : undefined,
				relationshipValue: relValue.trim() || undefined,
				relationshipUnit: relUnit.trim() ? { uri: relUnit.trim() } : undefined,
				relationshipSource: { uri: sourceUri },
				relationshipTarget: { uri: targetUri }
			};
			await createRelationship(rel);
			if (!isCurrentScope(scope)) return;
			linksState.addRelationship({
				...rel,
				relationshipSource: { uri: sourceUri },
				relationshipTarget: { uri: targetUri }
			});
			selectedNodes.set([]);
			toastState.add(
				'Relationship Created',
				`${relType === 'AbstractRelationship' ? relCustomType.trim() : selectedRelOption.label} relationship created.`,
				'info'
			);
			kgRefreshTrigger.update((n) => n + 1);
			closePanel();
		} catch (err) {
			if (!isCurrentScope(scope)) return;
			toastState.add('Error', `Failed to create relationship: ${failureText(err)}`, 'error');
		} finally {
			relFormSubmitting = false;
		}
	}

	async function handleUpdateNode() {
		if (!isNodeFormValid) return;
		if (refuseWhileSwitching()) return;
		formSubmitting = true;
		const scope = currentScope();
		try {
			const originalNode = $rightPanelState.data as NodeFormData;
			const nodeId = originalNode.id;
			// Only the fields the user changed: the backend's update clears a key sent as null
			// and leaves a missing one as stored, so untouched values keep their type
			const updatedNode: Record<string, unknown> & { uri: string } = {
				uri: originalNode.uri ?? originalNode.id
			};
			const form = formFields();
			const put = (key: string, field: keyof typeof form, toValue?: (text: string) => unknown) =>
				putIfChanged(updatedNode, key, form[field], initialForm[field], toValue);
			const uriRef = (uri: string) => ({ uri });
			const links = linkSelections();
			const linkList = (ids: string[]) =>
				ids.length > 0 ? ids.map((id) => ({ uri: getBackendUri(id) })) : null;

			if (selectedNodeType === 'SINDITKG') {
				put('label', 'kgLabel');
				if (links.assets !== initialLinks.assets) updatedNode.assets = linkList(kgLinkedAssetIds);
			} else if (selectedNodeType === 'AbstractAsset') {
				// Only backend-accepted fields (extra="forbid" on model)
				put('label', 'assetLabel');
				put('assetDescription', 'assetDescription');
				put('assetType', 'assetType');
				if (links.assetProperties !== initialLinks.assetProperties) {
					updatedNode.assetProperties = linkList(assetLinkedPropertyIds);
				}
			} else {
				// Not the original node's fields: it holds frontend-only ones (position, description, ...)
				if (form.propertyName.trim() !== initialForm.propertyName.trim()) {
					updatedNode.label = propertyName.trim();
					updatedNode.propertyName = propertyName.trim();
				}
				put('propertyDescription', 'propertyDescription');
				put('propertyValue', 'propertyValue', (t) =>
					fromFormText(t, originalNode.propertyValue, 'Property Value')
				);
				put('propertyValueTimestamp', 'propertyValueTimestamp', (t) =>
					fromFormText(t, originalNode.propertyValueTimestamp, 'Value Timestamp')
				);
				put('propertySemanticID', 'propertySemanticID', uriRef);
				put('propertyDataType', 'propertyDataTypeUri', uriRef);
				put('propertyUnit', 'propertyUnitUri', uriRef);
				if (selectedNodeType !== 'PropertyCollection') {
					put('propertyConnection', 'propertyConnectionId', (id) => uriRef(getBackendUri(id)));
				}
				if (selectedNodeType === 'DatabaseProperty') {
					put('query', 'dbQuery');
				} else if (selectedNodeType === 'StreamingProperty') {
					put('streamingTopic', 'streamingTopic');
					put('streamingPath', 'streamingPath');
				} else if (selectedNodeType === 'TimeseriesProperty') {
					parseJsonField(tsIdentifiersJson, 'tsIdentifiersError');
					parseJsonField(tsTagsJson, 'tsTagsError');
					if (tsIdentifiersError || tsTagsError) {
						toastState.add('Validation Error', 'Fix JSON fields before submitting.', 'error');
						return;
					}
					put('query', 'dbQuery');
					if (identifiersChanged()) {
						put(
							'timeseriesIdentifiers',
							'tsIdentifiersJson',
							(t) => withoutBlankKey(JSON.parse(t), 'org') ?? null
						);
					}
					put('timeseriesRetrievalMethod', 'tsRetrievalMethod');
					put('timeseriesTags', 'tsTagsJson', (t) => JSON.parse(t));
				} else if (selectedNodeType === 'S3ObjectProperty') {
					put('bucket', 's3Bucket');
					put('key', 's3Key');
					put('urlMode', 's3UrlMode');
				} else if (
					selectedNodeType === 'PropertyCollection' &&
					links.collectionProperties !== initialLinks.collectionProperties
				) {
					updatedNode.collectionProperties = linkList(collectionLinkedPropertyIds);
				}
			}

			await updateNode(updatedNode, true);
			if (!isCurrentScope(scope)) return;

			const displayName =
				selectedNodeType === 'SINDITKG'
					? kgLabel.trim()
					: selectedNodeType === 'AbstractAsset'
						? assetLabel.trim()
						: propertyName.trim();
			toastState.add('Node Updated', `"${displayName}" has been updated.`, 'info');
			// Sync the data inspector and the canvas node with the freshly-updated node from the
			// backend; the canvas node is built as the loader builds it, keeping its place and pin
			try {
				const backendNode = await getNode(nodeId);
				if (backendNode && isCurrentScope(scope)) {
					const nodeUri = backendNode.uri ?? getBackendUri(nodeId);
					backendNodesData.update((nodes) =>
						nodes.map((n) => ((n as { uri?: string }).uri === nodeUri ? backendNode : n))
					);
					const fresh = toVisualizableNode(backendNode);
					const stored = nodesState.getNodeById(nodeId) as
						| { position?: { x: number; y: number }; fx?: number | null; fy?: number | null }
						| undefined;
					if (fresh && stored) {
						nodesState.updateNode(nodeId, {
							...fresh,
							position: stored.position,
							...(stored.fx !== undefined && { fx: stored.fx }),
							...(stored.fy !== undefined && { fy: stored.fy })
						} as VisualizableNode);
					}
				}
			} catch (_) {
				/* non-fatal: the refresh below reloads the node */
			}
			if (!isCurrentScope(scope)) return;
			kgRefreshTrigger.update((n) => n + 1);
			closePanel();
		} catch (err) {
			if (!isCurrentScope(scope)) return;
			toastState.add('Error', `Failed to update node: ${failureText(err)}`, 'error');
		} finally {
			formSubmitting = false;
		}
	}

	// The replacement URI of each relationship whose edit hasn't finished (original id → URI id)
	const replacementIds = new Map<string, string>();

	async function handleUpdateRelationship() {
		if (!isRelFormValid) return;
		if (refuseWhileSwitching()) return;
		relFormSubmitting = true;
		const scope = currentScope();
		try {
			const originalRel = $rightPanelState.data as Relationship;
			const sourceUri = getBackendUri(relSourceId);
			const targetUri = getBackendUri(relTargetId);
			// The stored value as it is when untouched, else in its type; before anything is
			// written, so invalid input changes nothing
			const relationshipValue =
				relValue === toFormText(originalRel.relationshipValue)
					? (originalRel.relationshipValue ?? undefined)
					: relValue.trim()
						? fromFormText(relValue.trim(), originalRel.relationshipValue, 'Value')
						: undefined;
			const panel = $rightPanelState;
			const relLabel =
				relType === 'AbstractRelationship' ? relCustomType.trim() : selectedRelOption.label;
			// The replacement gets a new URI (its class may differ from the stored one's). It is
			// created before the old relationship is deleted, so a failed create changes nothing.
			// Saving the same relationship again reuses the URI (the create replaces a node with
			// that URI), so a create whose answer was lost doesn't leave a second replacement
			const newRelId = replacementIds.get(originalRel.id) ?? crypto.randomUUID();
			replacementIds.set(originalRel.id, newRelId);
			const updatedRel: AbstractRelationship = {
				id: newRelId,
				nodeType: selectedRelOption.nodeType,
				relationshipType: effectiveRelType,
				relationshipDescription: relDescription.trim() || undefined,
				relationshipSemanticID: relSemanticID.trim() ? { uri: relSemanticID.trim() } : undefined,
				relationshipValue,
				relationshipUnit: relUnit.trim() ? { uri: relUnit.trim() } : undefined,
				relationshipSource: { uri: sourceUri },
				relationshipTarget: { uri: targetUri }
			};
			await createRelationship(updatedRel);
			// Not deleted then: the backend may be in another workspace by now, where the same
			// URI could name another relationship (the replacement stays next to the original)
			if (!isCurrentScope(scope)) return;
			let oldRemoved = true;
			try {
				await deleteRelationship(originalRel.id);
				if (!isCurrentScope(scope)) return;
				replacementIds.delete(originalRel.id);
			} catch (err) {
				if (!isCurrentScope(scope)) return;
				oldRemoved = false;
				// The delete may have happened with its answer lost: the refresh below shows what
				// is stored; until then both are shown
				toastState.add(
					'Previous Relationship May Remain',
					`The updated relationship was saved, but removing the previous relationship could not be confirmed: ${failureText(err)}. If it is still shown after the refresh, delete it.`,
					'error'
				);
			}
			if (!isCurrentScope(scope)) return;
			linksState.relationships.update((arr) => {
				// A replacement saved by an earlier attempt is replaced too
				const others = arr.filter((r) => r.id !== newRelId);
				const idx = others.findIndex((r) => r.id === originalRel.id);
				if (!oldRemoved || idx < 0) return [...others, updatedRel];
				return [...others.slice(0, idx), updatedRel, ...others.slice(idx + 1)];
			});
			if (oldRemoved) {
				toastState.add('Relationship Updated', `${relLabel} relationship updated.`, 'info');
			}
			kgRefreshTrigger.update((n) => n + 1);
			if (get(rightPanelState) === panel) closePanel();
		} catch (err) {
			if (!isCurrentScope(scope)) return;
			toastState.add('Error', `Failed to update relationship: ${failureText(err)}`, 'error');
		} finally {
			relFormSubmitting = false;
		}
	}

	async function handleDeleteNode() {
		if (refuseWhileSwitching()) return;
		formSubmitting = true;
		const scope = currentScope();
		try {
			const node = $rightPanelState.data as NodeFormData;
			await deleteNode(node.id);
			if (!isCurrentScope(scope)) return;
			nodesState.deleteNode(node.id);
			// Nor selected; the nodes deleted with it leave the selection with the reload
			selectedNodes.update((ids) => ids.filter((id) => id !== node.id));
			toastState.add('Node Deleted', 'Node removed.', 'info');
			kgRefreshTrigger.update((n) => n + 1);
			closePanel();
		} catch (err) {
			if (!isCurrentScope(scope)) return;
			toastState.add('Error', `Failed to delete node: ${failureText(err)}`, 'error');
		} finally {
			formSubmitting = false;
		}
	}

	async function handleDeleteRelationship() {
		if (refuseWhileSwitching()) return;
		relFormSubmitting = true;
		const scope = currentScope();
		try {
			const rel = $rightPanelState.data as Relationship;
			await deleteRelationship(rel.id);
			if (!isCurrentScope(scope)) return;
			// An unfinished edit of this relationship is over: a relationship later stored under
			// its URI gets a new replacement
			replacementIds.delete(rel.id);
			linksState.relationships.update((arr) => arr.filter((r) => r.id !== rel.id));
			toastState.add('Relationship Deleted', 'Relationship removed.', 'info');
			kgRefreshTrigger.update((n) => n + 1);
			closePanel();
		} catch (err) {
			if (!isCurrentScope(scope)) return;
			toastState.add('Error', `Failed to delete relationship: ${failureText(err)}`, 'error');
		} finally {
			relFormSubmitting = false;
		}
	}

	// ---- Init when panel type changes ----
	// Live values (F8.2): the edited property's value and timestamp follow the stored node (the
	// canvas updates them every few seconds) while the user hasn't changed them in the form; an
	// edited field keeps the edit. The panel's data stays as opened (a new one refills the form).
	const storedNodes = nodesState.visualizableNodes;
	$: followStoredValues($storedNodes);

	function followStoredValues(nodes: VisualizableNode[]) {
		const panel = get(rightPanelState);
		if (panel.type !== 'node' || panel.mode !== 'update' || !panel.data) return;
		const opened = panel.data as NodeFormData;
		if (!isVisualizablePropertyType(opened.nodeType ?? '')) return;
		const stored = nodes.find((n) => n.id === opened.id) as NodeFormData | undefined;
		if (!stored) return;
		const value = toFormText(stored.propertyValue);
		if (propertyValue === initialForm.propertyValue && value !== initialForm.propertyValue) {
			propertyValue = value;
			initialForm = { ...initialForm, propertyValue: value };
		}
		const timestamp = toFormText(stored.propertyValueTimestamp);
		if (
			propertyValueTimestamp === initialForm.propertyValueTimestamp &&
			timestamp !== initialForm.propertyValueTimestamp
		) {
			propertyValueTimestamp = timestamp;
			initialForm = { ...initialForm, propertyValueTimestamp: timestamp };
		}
	}

	let prevPanelType: string | null = null;
	let prevPanelMode: string | null = null;
	let prevPanelData: unknown = null;

	$: if (
		$rightPanelState.type !== prevPanelType ||
		$rightPanelState.mode !== prevPanelMode ||
		$rightPanelState.data !== prevPanelData
	) {
		prevPanelType = $rightPanelState.type;
		prevPanelMode = $rightPanelState.mode;
		prevPanelData = $rightPanelState.data;
		// A search of the form shown before says nothing about this one
		propUnitSearchFailure = null;
		relUnitSearchFailure = null;
		if ($rightPanelState.type === 'node') {
			focusFirstField = true;
			allConnections = connectionsState.getAllConnectionNodes();
			allAssetNodes = nodesState
				.getAllVisualizableNodes()
				.filter((n) => n.nodeType === 'AbstractAsset');
			allPropertyNodes = nodesState
				.getAllVisualizableNodes()
				.filter((n) => isVisualizablePropertyType(n.nodeType));
			loadWorkspacePrefix();
			if (availableDataTypes.length === 0 || availableUnits.length === 0) loadMetamodel();
			if ($rightPanelState.mode === 'update' && $rightPanelState.data) {
				// Pre-fill from existing node data
				prefillFormFromNode($rightPanelState.data as NodeFormData);
			} else {
				// Reset all node form state for create
				selectedNodeType = 'AbstractAsset';
				formUri = uriPrefix ? `${uriPrefix}node` : '';
				kgLabel = '';
				kgLinkedAssetIds = [];
				assetLabel = '';
				assetDescription = '';
				assetType = '';
				assetLinkedPropertyIds = [];
				collectionLinkedPropertyIds = [];
				propertyName = '';
				propertyDescription = '';
				propertyValue = '';
				propertyValueTimestamp = '';
				propertySemanticID = '';
				propertyDataTypeUri = '';
				propertyUnitUri = '';
				propertyConnectionId = '';
				dbQuery = '';
				streamingTopic = '';
				streamingPath = '';
				tsIdentifiersJson = '';
				tsRetrievalMethod = '';
				tsTagsJson = '';
				tsIdentifiersError = '';
				tsTagsError = '';
				s3Bucket = '';
				s3Key = '';
				s3UrlMode = '';
				uriManuallyEdited = false;
			}
		} else if ($rightPanelState.type === 'relationship') {
			// Reset relationship form
			allNodes = nodesState.getAllVisualizableNodes();
			if ($rightPanelState.mode === 'update' && $rightPanelState.data) {
				prefillRelationshipFromData($rightPanelState.data as Relationship);
			} else {
				relType = RELATIONSHIP_OPTIONS[0].nodeType;
				relCustomType = '';
				relDescription = '';
				relSemanticID = '';
				relValue = '';
				relUnit = '';
				// Pre-fill from selected nodes if available
				const sel = get(selectedNodes);
				relSourceId = sel[0] ?? '';
				relTargetId = sel[1] ?? '';
			}
		}
	}

	// The actions' height, for the tools lying under them (F19.1); 0 without actions
	export let actionsHeight = 0;
	$: showActions =
		$rightPanelState.type === 'node' ||
		($rightPanelState.type === 'relationship' && allNodes.length > 0);
	function measureActions(footer: HTMLElement) {
		const measure = () => (actionsHeight = footer.offsetHeight);
		measure();
		const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
		observer?.observe(footer);
		return {
			destroy() {
				observer?.disconnect();
				actionsHeight = 0;
			}
		};
	}

	// Lying over the canvas, the panel must not make a stacking layer of its own (a transform or
	// an opacity below 1 would: it would slide in under the inspector), so it slides in by its
	// right edge there (F19.1)
	function slide(node: Element, params: FlyParams & { x: number }) {
		if (!node.parentElement?.classList.contains('overlay-right')) return fly(node, params);
		return {
			duration: params.duration,
			easing: cubicOut,
			css: (_t: number, u: number) => `right: ${-u * params.x}px`
		};
	}

	onMount(() => {
		// Initial load if panel is already open
		if ($rightPanelState.type === 'node') {
			allConnections = connectionsState.getAllConnectionNodes();
			loadWorkspacePrefix();
			loadMetamodel();
		} else if ($rightPanelState.type === 'relationship') {
			allNodes = nodesState.getAllVisualizableNodes();
			const sel = get(selectedNodes);
			relSourceId = sel[0] ?? '';
			relTargetId = sel[1] ?? '';
		}
	});
</script>

{#if $rightPanelState.type !== null}
	<aside class="right-panel" transition:slide={{ x: 360, duration: 220 }}>
		<!-- Header -->
		<div class="panel-header">
			<h3 class="panel-title">
				{#if $rightPanelState.type === 'node'}
					{$rightPanelState.mode === 'create' ? 'New Node' : 'Edit Node'}
				{:else if $rightPanelState.type === 'relationship'}
					{$rightPanelState.mode === 'create' ? 'New Relationship' : 'Edit Relationship'}
				{/if}
			</h3>
			<button class="close-btn" on:click={closePanel} title="Close panel">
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

		<!-- Body -->
		<div class="panel-body">
			<!-- ---- Node Form ---- -->
			{#if $rightPanelState.type === 'node'}
				<div class="space-y-4">
					<!-- Node Type Selector -->
					<div class="field">
						<label for="rp-node-type" class="field-label">
							Node Type <span class="required">*</span>
						</label>
						<select
							id="rp-node-type"
							bind:value={selectedNodeType}
							on:change={onNodeTypeChange}
							disabled={isEditMode}
							title={isEditMode ? 'The type of an existing node cannot be changed' : undefined}
							class="field-select"
						>
							{#each NODE_TYPE_OPTIONS as opt}
								<option value={opt.value}>{opt.label}</option>
							{/each}
						</select>
					</div>

					<!-- Node URI (always shown) -->
					<div class="field">
						<label for="rp-uri" class="field-label">
							Node URI <span class="required">*</span>
						</label>
						<input
							id="rp-uri"
							type="text"
							bind:value={formUri}
							on:input={onUriInput}
							disabled={isEditMode}
							title={isEditMode ? 'The URI of an existing node cannot be changed' : undefined}
							placeholder="http://sindit.sintef.no/2.0#my-node"
							class="field-input"
						/>
					</div>

					<!-- AbstractAsset-specific fields -->
					{#if selectedNodeType === 'SINDITKG'}
						<div class="field">
							<label for="rp-kg-label" class="field-label">
								Label <span class="required">*</span>
							</label>
							<input
								id="rp-kg-label"
								type="text"
								bind:value={kgLabel}
								on:input={onNameInput}
								placeholder="My Knowledge Graph"
								use:focusOnMount={focusFirstField}
								class="field-input"
							/>
						</div>
						{#if allAssetNodes.length > 0}
							<div class="field">
								<span class="field-label">Linked Assets</span>
								<div class="prop-list">
									{#each allAssetNodes as asset}
										<label class="prop-list-item">
											<input
												type="checkbox"
												value={asset.id}
												checked={kgLinkedAssetIds.includes(asset.id)}
												on:change={(e) => toggleKGAsset(asset.id, e)}
											/>
											<span class="prop-list-name">{getNodeDisplayName(asset)}</span>
											<span class="prop-list-type">{asset.nodeType}</span>
										</label>
									{/each}
								</div>
							</div>
						{/if}
					{:else if selectedNodeType === 'AbstractAsset'}
						<div class="field">
							<label for="rp-asset-label" class="field-label">
								Label <span class="required">*</span>
							</label>
							<input
								id="rp-asset-label"
								type="text"
								bind:value={assetLabel}
								on:input={onNameInput}
								placeholder="My Sensor"
								use:focusOnMount={focusFirstField}
								class="field-input"
							/>
						</div>
						<div class="field">
							<label for="rp-asset-desc" class="field-label">Description</label>
							<input
								id="rp-asset-desc"
								type="text"
								bind:value={assetDescription}
								placeholder="Optional description..."
								class="field-input"
							/>
						</div>
						<div class="field">
							<label for="rp-asset-type" class="field-label">Asset Type</label>
							<input
								id="rp-asset-type"
								type="text"
								bind:value={assetType}
								placeholder="e.g. Sensor, Motor, Controller..."
								class="field-input"
							/>
						</div>
						{#if allPropertyNodes.length > 0}
							<div class="field">
								<span class="field-label">Linked Properties</span>
								<div class="prop-list">
									{#each allPropertyNodes as prop}
										<label class="prop-list-item">
											<input
												type="checkbox"
												value={prop.id}
												checked={assetLinkedPropertyIds.includes(prop.id)}
												on:change={(e) => toggleLinkedProperty(prop.id, e)}
											/>
											<span class="prop-list-name">{getPropertyDisplayName(prop)}</span>
											<span class="prop-list-type">{prop.nodeType}</span>
										</label>
									{/each}
								</div>
							</div>
						{/if}

						<!-- All property types share these base fields -->
					{:else}
						<div class="field">
							<label for="rp-prop-name" class="field-label">
								Property Name <span class="required">*</span>
							</label>
							<input
								id="rp-prop-name"
								type="text"
								bind:value={propertyName}
								on:input={onNameInput}
								placeholder="temperature"
								use:focusOnMount={focusFirstField}
								class="field-input"
							/>
						</div>
						<div class="field">
							<label for="rp-prop-desc" class="field-label">Description</label>
							<input
								id="rp-prop-desc"
								type="text"
								bind:value={propertyDescription}
								placeholder="Optional description..."
								class="field-input"
							/>
						</div>

						<!-- Property Value (available for all property types) -->
						<div class="field">
							<label for="rp-prop-val" class="field-label">Property Value</label>
							<input
								id="rp-prop-val"
								type="text"
								bind:value={propertyValue}
								placeholder="e.g. 42.5"
								class="field-input"
							/>
						</div>

						<!-- Value Timestamp -->
						<div class="field">
							<label for="rp-prop-ts" class="field-label">Value Timestamp</label>
							<input
								id="rp-prop-ts"
								type="text"
								bind:value={propertyValueTimestamp}
								placeholder="e.g. 2024-01-01T00:00:00Z"
								class="field-input"
							/>
						</div>

						<!-- Shared metadata fields -->
						<div class="field">
							<label for="rp-prop-datatype" class="field-label">Data Type URI</label>
							<UriCombobox
								id="rp-prop-datatype"
								bind:value={propertyDataTypeUri}
								staticItems={dataTypeItems}
								placeholder="urn:samm:org.eclipse.esmf.samm:unit:2.1.0#..."
								describedBy={dataTypesFailure ? 'rp-prop-datatype-lookup' : undefined}
							/>
							{#if dataTypesFailure}
								<LookupFailed
									id="rp-prop-datatype-lookup"
									what="Data types"
									reason={dataTypesFailure}
									typed="a URI"
								/>
							{/if}
						</div>
						<div class="field">
							<label for="rp-prop-unit" class="field-label">Unit URI</label>
							<UriCombobox
								id="rp-prop-unit"
								bind:value={propertyUnitUri}
								staticItems={unitItems}
								searchFn={unitSearchFn}
								placeholder="Search by name, e.g. metre, pascal..."
								onSearchEnd={(failure) => (propUnitSearchFailure = searchFailureText(failure))}
								describedBy={propUnitHint ? 'rp-prop-unit-lookup' : undefined}
							/>
							{#if propUnitHint}
								<LookupFailed
									id="rp-prop-unit-lookup"
									what="Units"
									reason={propUnitHint}
									typed="a URI"
								/>
							{/if}
						</div>
						<div class="field">
							<label for="rp-prop-semantic" class="field-label">Semantic ID URI</label>
							<input
								id="rp-prop-semantic"
								type="text"
								bind:value={propertySemanticID}
								placeholder="urn:samm:sindit.sintef.no:1.0.0#..."
								class="field-input"
							/>
						</div>

						<!-- Connection dropdown (shown for all property types except PropertyCollection) -->
						{#if selectedNodeType !== 'PropertyCollection'}
							<div class="field">
								<label for="rp-prop-conn" class="field-label">
									Connection{requiresConnection ? '' : ' (optional)'}
									{#if requiresConnection}<span class="required">*</span>{/if}
								</label>
								<select
									id="rp-prop-conn"
									bind:value={propertyConnectionId}
									on:change={onConnectionChange}
									class="field-select"
								>
									<option value="">— None —</option>
									{#each connectionChoices as conn}
										<option value={conn.id}>{conn.connectionName} ({conn.connectionType})</option>
									{/each}
								</select>
								{#if requiresConnection && !propertyConnectionId}
									<p class="hint-text">A connection is required for this property type.</p>
								{/if}
							</div>
						{/if}

						<!-- PropertyCollection: contained properties checklist -->
						{#if selectedNodeType === 'PropertyCollection' && allPropertyNodes.length > 0}
							<div class="field">
								<span class="field-label">Contained Properties</span>
								<div class="prop-list">
									{#each allPropertyNodes.filter((p) => p.id !== formUri) as prop}
										<label class="prop-list-item">
											<input
												type="checkbox"
												value={prop.id}
												checked={collectionLinkedPropertyIds.includes(prop.id)}
												on:change={(e) => toggleCollectionProperty(prop.id, e)}
											/>
											<span class="prop-list-name">{getPropertyDisplayName(prop)}</span>
											<span class="prop-list-type">{prop.nodeType}</span>
										</label>
									{/each}
								</div>
							</div>
						{/if}

						<!-- StreamingProperty: topic + path -->
						{#if selectedNodeType === 'StreamingProperty'}
							<div class="field">
								<label for="rp-stream-topic" class="field-label">
									Streaming Topic <span class="required">*</span>
								</label>
								<input
									id="rp-stream-topic"
									type="text"
									bind:value={streamingTopic}
									placeholder="sensor/temperature"
									class="field-input"
								/>
							</div>
							<div class="field">
								<label for="rp-stream-path" class="field-label">Streaming Path</label>
								<input
									id="rp-stream-path"
									type="text"
									bind:value={streamingPath}
									placeholder="sensor/value"
									aria-describedby="rp-stream-path-help"
									class="field-input"
								/>
								<p id="rp-stream-path-help" class="help-text">
									Needed for JSON messages: the key, or a path such as sensor/readings/0/value.
									Leave it empty when each message is a plain number.
								</p>
							</div>
						{/if}

						<!-- DatabaseProperty + TimeseriesProperty: query -->
						{#if selectedNodeType === 'DatabaseProperty' || selectedNodeType === 'TimeseriesProperty'}
							<div class="field">
								<label for="rp-db-query" class="field-label">Query</label>
								<textarea
									id="rp-db-query"
									bind:value={dbQuery}
									placeholder="SELECT * FROM measurement WHERE ..."
									rows="3"
									class="field-textarea"
								></textarea>
							</div>
						{/if}

						<!-- TimeseriesProperty-specific fields -->
						{#if selectedNodeType === 'TimeseriesProperty'}
							<div class="field">
								<label for="rp-ts-method" class="field-label">Retrieval Method</label>
								<input
									id="rp-ts-method"
									type="text"
									bind:value={tsRetrievalMethod}
									placeholder="e.g. last, mean, sum..."
									class="field-input"
								/>
							</div>
							<div class="field">
								<label for="rp-ts-identifiers" class="field-label">TS Identifiers (JSON)</label>
								<textarea
									id="rp-ts-identifiers"
									bind:value={tsIdentifiersJson}
									placeholder={`{"measurement": "sensor_data"}`}
									rows="2"
									class="field-textarea"
								></textarea>
								{#if tsIdentifiersError}<p class="error-hint">{tsIdentifiersError}</p>{/if}
							</div>
							<div class="field">
								<label for="rp-ts-org" class="field-label">Organisation</label>
								<input
									id="rp-ts-org"
									type="text"
									value={tsOrg}
									on:input={(e) => onTsOrgInput(e.currentTarget.value)}
									disabled={!tsOrgEditable}
									aria-describedby="rp-ts-org-help"
									placeholder="e.g. my-org"
									class="field-input"
								/>
								<p id="rp-ts-org-help" class="help-text">
									{tsOrgEditable
										? "Optional, kept as org in the identifiers. Without it, the connection's organisation is used."
										: "Edit org in the identifiers JSON: it isn't a JSON object with org as text."}
								</p>
							</div>
							<div class="field">
								<label for="rp-ts-tags" class="field-label">TS Tags (JSON)</label>
								<textarea
									id="rp-ts-tags"
									bind:value={tsTagsJson}
									placeholder={`{"sensor_id": "s01"}`}
									rows="2"
									class="field-textarea"
								></textarea>
								{#if tsTagsError}<p class="error-hint">{tsTagsError}</p>{/if}
							</div>
						{/if}

						<!-- S3ObjectProperty-specific fields -->
						{#if selectedNodeType === 'S3ObjectProperty'}
							<div class="field">
								<label for="rp-s3-bucket" class="field-label">
									Bucket <span class="required">*</span>
								</label>
								<input
									id="rp-s3-bucket"
									type="text"
									bind:value={s3Bucket}
									placeholder="my-bucket"
									class="field-input"
								/>
							</div>
							<div class="field">
								<label for="rp-s3-key" class="field-label">
									Key <span class="required">*</span>
								</label>
								<input
									id="rp-s3-key"
									type="text"
									bind:value={s3Key}
									placeholder="path/to/object.csv"
									class="field-input"
								/>
							</div>
							<div class="field">
								<label for="rp-s3-mode" class="field-label">URL Mode</label>
								<select id="rp-s3-mode" bind:value={s3UrlMode} class="field-select">
									<option value="">— None —</option>
									<option value="upload">Upload</option>
									<option value="download">Download</option>
								</select>
							</div>
						{/if}
					{/if}
				</div>

				<!-- ---- Relationship Form ---- -->
			{:else if $rightPanelState.type === 'relationship'}
				{#if allNodes.length === 0}
					<p class="empty-hint">No nodes loaded. Load the knowledge graph first.</p>
				{:else}
					<div class="space-y-4">
						<!-- Source Node -->
						<div class="field">
							<label for="rp-rel-source" class="field-label">
								Source Node <span class="required">*</span>
							</label>
							<select id="rp-rel-source" bind:value={relSourceId} class="field-select">
								<option value="">— Select source node —</option>
								{#each allNodes as node}
									<option value={node.id}>{getNodeDisplayName(node)} ({node.nodeType})</option>
								{/each}
							</select>
						</div>

						<!-- Relationship Type -->
						<div class="field">
							<label for="rp-rel-type" class="field-label">
								Relationship Type <span class="required">*</span>
							</label>
							<select id="rp-rel-type" bind:value={relType} class="field-select">
								{#each RELATIONSHIP_OPTIONS as opt}
									<option value={opt.nodeType}>{opt.label}</option>
								{/each}
							</select>
						</div>
						{#if relType === 'AbstractRelationship'}
							<div class="field">
								<label for="rp-rel-custom-type" class="field-label">
									Custom Type <span class="required">*</span>
								</label>
								<input
									id="rp-rel-custom-type"
									type="text"
									bind:value={relCustomType}
									placeholder="e.g. hasParameter, locatedIn…"
									class="field-input"
								/>
							</div>
						{/if}

						<!-- Target Node -->
						<div class="field">
							<label for="rp-rel-target" class="field-label">
								Target Node <span class="required">*</span>
							</label>
							<select id="rp-rel-target" bind:value={relTargetId} class="field-select">
								<option value="">— Select target node —</option>
								{#each allNodes as node}
									<option value={node.id}>{getNodeDisplayName(node)} ({node.nodeType})</option>
								{/each}
							</select>
							{#if relSourceId && relTargetId && relSourceId === relTargetId}
								<p class="error-hint">Source and target must be different.</p>
							{/if}
						</div>

						<!-- Description -->
						<div class="field">
							<label for="rp-rel-desc" class="field-label">Description</label>
							<input
								id="rp-rel-desc"
								type="text"
								bind:value={relDescription}
								placeholder="Optional description..."
								class="field-input"
							/>
						</div>

						<!-- Semantic ID -->
						<div class="field">
							<label for="rp-rel-semantic" class="field-label">Semantic ID (URI)</label>
							<input
								id="rp-rel-semantic"
								type="text"
								bind:value={relSemanticID}
								placeholder="Optional semantic URI..."
								class="field-input"
							/>
						</div>

						<!-- Value -->
						<div class="field">
							<label for="rp-rel-value" class="field-label">Value</label>
							<input
								id="rp-rel-value"
								type="text"
								bind:value={relValue}
								placeholder="Optional value..."
								class="field-input"
							/>
						</div>

						<!-- Unit -->
						<div class="field">
							<label for="rp-rel-unit" class="field-label">Unit</label>
							<UriCombobox
								id="rp-rel-unit"
								bind:value={relUnit}
								staticItems={unitItems}
								searchFn={unitSearchFn}
								placeholder="Search by name, e.g. metre, pascal..."
								onSearchEnd={(failure) => (relUnitSearchFailure = searchFailureText(failure))}
								describedBy={relUnitHint ? 'rp-rel-unit-lookup' : undefined}
							/>
							{#if relUnitHint}
								<LookupFailed
									id="rp-rel-unit-lookup"
									what="Units"
									reason={relUnitHint}
									typed="a URI"
								/>
							{/if}
						</div>
					</div>
				{/if}
			{/if}
		</div>

		<!-- Actions: a footer that does not scroll away with the form (F19.1) -->
		{#if showActions}
			<div class="panel-footer" use:measureActions>
				{#if $rightPanelState.type === 'node'}
					<div class="panel-actions">
						<button type="button" on:click={closePanel} class="btn-secondary">Cancel</button>
						{#if $rightPanelState.mode === 'update'}
							<button
								type="button"
								on:click={handleDeleteNode}
								disabled={formSubmitting}
								class="btn-danger"
							>
								{formSubmitting ? 'Deleting…' : 'Delete'}
							</button>
						{/if}
						<button
							type="button"
							on:click={$rightPanelState.mode === 'update' ? handleUpdateNode : handleCreateNode}
							disabled={!isNodeFormValid || formSubmitting}
							class="btn-primary"
						>
							{formSubmitting
								? $rightPanelState.mode === 'update'
									? 'Saving…'
									: 'Creating…'
								: $rightPanelState.mode === 'update'
									? 'Save Changes'
									: 'Create Node'}
						</button>
					</div>
				{:else}
					<div class="panel-actions">
						<button type="button" on:click={closePanel} class="btn-secondary">Cancel</button>
						{#if $rightPanelState.mode === 'update'}
							<button
								type="button"
								on:click={handleDeleteRelationship}
								disabled={relFormSubmitting}
								class="btn-danger"
							>
								{relFormSubmitting ? 'Deleting…' : 'Delete'}
							</button>
						{/if}
						<button
							type="button"
							on:click={$rightPanelState.mode === 'update'
								? handleUpdateRelationship
								: handleCreateRelationship}
							disabled={!isRelFormValid || relFormSubmitting}
							class="btn-primary"
						>
							{relFormSubmitting
								? $rightPanelState.mode === 'update'
									? 'Saving…'
									: 'Creating…'
								: $rightPanelState.mode === 'update'
									? 'Save Changes'
									: 'Create Relationship'}
						</button>
					</div>
				{/if}
			</div>
		{/if}
	</aside>
{/if}

<style>
	.right-panel {
		width: 340px;
		min-width: 300px;
		max-width: 400px;
		height: 100%;
		min-height: 0;
		display: flex;
		flex-direction: column;
		background: #ffffff;
		border-left: 1px solid #e5e7eb;
		flex-shrink: 0;
	}

	:global(.dark) .right-panel {
		background: #1e293b;
		border-left: 1px solid #334155;
	}

	.panel-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 16px;
		border-bottom: 1px solid #e5e7eb;
		background: #ffffff;
		min-height: 64px;
		flex-shrink: 0;
	}

	:global(.dark) .panel-header {
		background: #334155;
		border-bottom: 1px solid #374151;
	}

	.panel-title {
		font-size: 16px;
		font-weight: 600;
		color: #374151;
		margin: 0;
	}

	:global(.dark) .panel-title {
		color: #f1f5f9;
	}

	.close-btn {
		background: none;
		border: none;
		color: #6b7280;
		cursor: pointer;
		padding: 4px;
		border-radius: 4px;
		transition: all 0.15s ease;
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

	/* As tall as the form, up to the room above the actions; then it scrolls (F19.1) */
	.panel-body {
		flex: 0 1 auto;
		min-height: 0;
		overflow-y: auto;
		padding: 20px 16px;
		display: flex;
		flex-direction: column;
		gap: 0;
	}

	.space-y-4 {
		display: flex;
		flex-direction: column;
		gap: 16px;
	}

	.field {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.field-label {
		font-size: 13px;
		font-weight: 500;
		color: #374151;
	}

	:global(.dark) .field-label {
		color: #cbd5e1;
	}

	.required {
		color: #dc2626;
	}

	:global(.dark) .required {
		color: #f87171;
	}

	.prop-list {
		display: flex;
		flex-direction: column;
		gap: 4px;
		max-height: 160px;
		overflow-y: auto;
		border: 1px solid #e2e8f0;
		border-radius: 8px;
		padding: 6px 8px;
		background: #f8fafc;
	}

	:global(.dark) .prop-list {
		background: #1e293b;
		border-color: #334155;
	}

	.prop-list-item {
		display: flex;
		align-items: center;
		gap: 8px;
		cursor: pointer;
		padding: 2px 0;
		font-size: 13px;
	}

	.prop-list-name {
		flex: 1;
		color: #1e293b;
	}

	:global(.dark) .prop-list-name {
		color: #f1f5f9;
	}

	.prop-list-type {
		font-size: 11px;
		color: #64748b;
	}

	:global(.dark) .prop-list-type {
		color: #94a3b8;
	}

	.field-input {
		width: 100%;
		padding: 8px 12px;
		background: #f8fafc;
		border: 1px solid #e2e8f0;
		border-radius: 8px;
		font-size: 14px;
		color: #1e293b;
		transition:
			border-color 0.15s,
			box-shadow 0.15s;
		outline: none;
		box-sizing: border-box;
	}

	.field-input:focus {
		border-color: #3b82f6;
		box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.12);
	}

	:global(.dark) .field-input {
		background: #334155;
		border-color: #475569;
		color: #f1f5f9;
	}

	:global(.dark) .field-input::placeholder {
		color: #cbd5e1;
	}

	:global(.dark) .field-input:focus {
		border-color: #60a5fa;
		box-shadow: 0 0 0 3px rgba(96, 165, 250, 0.12);
	}

	.field-select {
		width: 100%;
		padding: 8px 12px;
		background: #f8fafc;
		border: 1px solid #e2e8f0;
		border-radius: 8px;
		font-size: 14px;
		color: #1e293b;
		transition: border-color 0.15s;
		outline: none;
		cursor: pointer;
		box-sizing: border-box;
		appearance: auto;
		-webkit-appearance: auto;
	}

	.field-select:focus {
		border-color: #3b82f6;
		box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.12);
	}

	:global(.dark) .field-select {
		background: #334155;
		border-color: #475569;
		color: #f1f5f9;
	}

	:global(.dark) .field-select:focus {
		border-color: #60a5fa;
	}

	.field-input:disabled,
	.field-select:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	/* The actions stay in view below the scrolling form (F19.1) */
	/* Right below the form, spaced as when the actions were its last row (F19.1) */
	.panel-footer {
		flex-shrink: 0;
		padding: 8px 16px 20px;
		background: #ffffff;
	}

	:global(.dark) .panel-footer {
		background: #1e293b;
	}

	.panel-actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 10px;
	}

	.btn-secondary {
		padding: 8px 16px;
		border-radius: 8px;
		font-size: 13px;
		font-weight: 500;
		background: #f1f5f9;
		color: #475569;
		border: none;
		cursor: pointer;
		transition: background 0.15s;
	}

	.btn-secondary:hover {
		background: #e2e8f0;
	}

	:global(.dark) .btn-secondary {
		background: #334155;
		color: #cbd5e1;
	}

	:global(.dark) .btn-secondary:hover {
		background: #475569;
	}

	.btn-primary {
		padding: 8px 16px;
		border-radius: 8px;
		font-size: 13px;
		font-weight: 500;
		background: #2563eb;
		color: #ffffff;
		border: none;
		cursor: pointer;
		transition: background 0.15s;
	}

	.btn-primary:hover:not(:disabled) {
		background: #1d4ed8;
	}

	.btn-primary:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.btn-danger {
		padding: 8px 16px;
		border-radius: 8px;
		font-size: 13px;
		font-weight: 500;
		background: #fee2e2;
		color: #b91c1c;
		border: none;
		cursor: pointer;
		transition: background 0.15s;
	}

	.btn-danger:hover:not(:disabled) {
		background: #fecaca;
		color: #991b1b;
	}

	.btn-danger:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	:global(.dark) .btn-danger {
		background: #450a0a;
		color: #f87171;
	}

	:global(.dark) .btn-danger:hover:not(:disabled) {
		background: #7f1d1d;
		color: #fecaca;
	}

	.empty-hint {
		font-size: 14px;
		color: #6b7280;
		text-align: center;
		padding: 32px 0;
	}

	:global(.dark) .empty-hint {
		color: #94a3b8;
	}

	.error-hint {
		font-size: 12px;
		color: #dc2626;
		margin-top: 4px;
	}

	:global(.dark) .error-hint {
		color: #f87171;
	}

	.hint-text {
		font-size: 12px;
		color: #b45309;
		margin-top: 4px;
	}

	:global(.dark) .hint-text {
		color: #fbbf24;
	}

	.help-text {
		font-size: 12px;
		color: #6b7280;
		margin-top: 4px;
	}

	:global(.dark) .help-text {
		color: #94a3b8;
	}

	.field-textarea {
		width: 100%;
		padding: 8px 12px;
		background: #f8fafc;
		border: 1px solid #e2e8f0;
		border-radius: 8px;
		font-size: 13px;
		color: #1e293b;
		font-family: 'Courier New', monospace;
		resize: vertical;
		transition:
			border-color 0.15s,
			box-shadow 0.15s;
		outline: none;
		box-sizing: border-box;
	}

	.field-textarea:focus {
		border-color: #3b82f6;
		box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.12);
	}

	:global(.dark) .field-textarea {
		background: #334155;
		border-color: #475569;
		color: #f1f5f9;
	}

	:global(.dark) .field-textarea:focus {
		border-color: #60a5fa;
		box-shadow: 0 0 0 3px rgba(96, 165, 250, 0.12);
	}
</style>
