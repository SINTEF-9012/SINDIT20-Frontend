/**
 * Tooltip content for the canvas graph (routes/canvas/+page.svelte).
 *
 * Node and relationship fields come from the knowledge graph and from data sources, so they are
 * never parsed as HTML: the tooltip is built from DOM nodes and every value is set as text.
 */

export interface TooltipRow {
	label: string;
	value: string;
}

export interface TooltipContent {
	title: string;
	pinned?: boolean;
	/** Shown under the title (the node type); omitted for links. */
	typeLabel?: string;
	rows: TooltipRow[];
	/** Inline style of the body element, if any. */
	bodyStyle?: string;
}

/**
 * The fields of a node from the graph that the tooltip reads. Values stay `unknown` until they
 * are formatted, because they may be strings, numbers, RDF literals or objects with a `uri`.
 */
export interface TooltipNodeData {
	uri?: unknown;
	description?: unknown;
	assetType?: unknown;
	assetProperties?: unknown[];
	collectionProperties?: unknown[];
	propertyValue?: unknown;
	propertyValueTimestamp?: unknown;
	propertyDataType?: unknown;
	propertyUnit?: unknown;
	propertySemanticID?: unknown;
	propertyConnection?: unknown;
	streamingTopic?: unknown;
	streamingPath?: unknown;
	query?: unknown;
	propertyIdentifiers?: unknown;
	timeseriesRetrievalMethod?: unknown;
	timeseriesIdentifiers?: unknown;
	timeseriesTags?: unknown;
	bucket?: unknown;
	key?: unknown;
	urlMode?: unknown;
	assets?: unknown[];
	dataConnections?: unknown[];
}

/** The fields of a canvas node that the tooltip reads. */
export interface TooltipNode {
	id: string;
	name?: string;
	nodeType: string;
	isPinned?: boolean;
	originalNode: TooltipNodeData | null | undefined;
}

/** The fields of a relationship that the link tooltip reads. */
export interface TooltipRelationship {
	relationshipDescription?: unknown;
	relationshipValue?: unknown;
	relationshipUnit?: unknown;
	relationshipSemanticID?: unknown;
}

const TYPE_STYLE = 'color: #60a5fa; font-weight: 600; margin: 4px 0;';
const NODE_BODY_STYLE = 'font-size: 11px; line-height: 1.5;';

/** Coerce RDF literal objects or any non-string to a display string. */
function fmtVal(v: unknown): string {
	if (v == null) return '';
	if (typeof v === 'string') return v;
	if (typeof v === 'object') {
		const lit = v as Record<string, unknown>;
		if ('@value' in lit) return String(lit['@value']);
		if ('value' in lit) return String(lit['value']);
	}
	return String(v);
}

/** Format a field that may hold a record (e.g. identifiers or tags) as JSON text. */
function fmtRecord(v: unknown): string {
	if (v !== null && typeof v === 'object' && !('@value' in v)) return JSON.stringify(v);
	return fmtVal(v);
}

/** Resolve a URI field that may be a string or an object with .uri. */
function fmtUri(v: unknown): string {
	if (v == null) return '';
	if (typeof v === 'object') {
		const o = v as Record<string, unknown>;
		return String(o.uri ?? JSON.stringify(v));
	}
	return String(v);
}

/** Relationship URI fields: empty for falsy values, .uri for objects that have one. */
function fmtLinkUri(v: unknown): string {
	if (!v) return '';
	if (typeof v === 'string') return v;
	if (typeof v === 'object' && v !== null && 'uri' in v) return String((v as { uri: unknown }).uri);
	return String(v);
}

/** Rows shared by all property node types, after the type-specific ones. */
function propertyRows(o: TooltipNodeData, extra: TooltipRow[] = []): TooltipRow[] {
	const rows: TooltipRow[] = [];
	if (o.propertyValue !== undefined && fmtVal(o.propertyValue) !== '') {
		rows.push({ label: 'Value', value: fmtVal(o.propertyValue) });
	}
	if (o.propertyValueTimestamp) {
		rows.push({ label: 'Timestamp', value: fmtVal(o.propertyValueTimestamp) });
	}
	rows.push(...extra);
	if (o.propertyDataType) rows.push({ label: 'Data Type', value: fmtUri(o.propertyDataType) });
	if (o.propertyUnit) rows.push({ label: 'Unit', value: fmtUri(o.propertyUnit) });
	if (o.propertySemanticID) {
		rows.push({ label: 'Semantic ID', value: fmtUri(o.propertySemanticID) });
	}
	if (o.propertyConnection) {
		rows.push({ label: 'Connection', value: fmtUri(o.propertyConnection) });
	}
	if (o.description) rows.push({ label: 'Description', value: fmtVal(o.description) });
	return rows;
}

/** The rows shown for a node, by node type. */
export function nodeTooltipRows(node: TooltipNode): TooltipRow[] {
	const o: TooltipNodeData = node.originalNode ?? {};
	const id: TooltipRow = { label: 'ID', value: String(node.id) };

	switch (node.nodeType) {
		case 'AbstractAsset': {
			const rows = [id];
			if (o.assetType) rows.push({ label: 'Type', value: fmtVal(o.assetType) });
			if (o.description) rows.push({ label: 'Description', value: fmtVal(o.description) });
			if (o.assetProperties) {
				rows.push({ label: 'Properties', value: String(o.assetProperties.length) });
			}
			return rows;
		}
		case 'PropertyCollection': {
			const rows = [id];
			if (o.collectionProperties) {
				rows.push({ label: 'Items', value: String(o.collectionProperties.length) });
			}
			return [...rows, ...propertyRows(o)];
		}
		case 'AbstractAssetProperty':
			return [id, ...propertyRows(o)];
		case 'StreamingProperty': {
			const rows = [id];
			if (o.streamingTopic) rows.push({ label: 'Topic', value: fmtVal(o.streamingTopic) });
			if (o.streamingPath) rows.push({ label: 'Path', value: fmtVal(o.streamingPath) });
			return [...rows, ...propertyRows(o)];
		}
		case 'DatabaseProperty': {
			const extra: TooltipRow[] = [];
			if (o.query) extra.push({ label: 'Query', value: fmtVal(o.query) });
			if (o.propertyIdentifiers) {
				extra.push({ label: 'Identifiers', value: fmtRecord(o.propertyIdentifiers) });
			}
			return [id, ...propertyRows(o, extra)];
		}
		case 'TimeseriesProperty': {
			const extra: TooltipRow[] = [];
			if (o.query) extra.push({ label: 'Query', value: fmtVal(o.query) });
			if (o.timeseriesRetrievalMethod) {
				extra.push({ label: 'Retrieval Method', value: fmtVal(o.timeseriesRetrievalMethod) });
			}
			if (o.timeseriesIdentifiers) {
				extra.push({ label: 'Identifiers', value: fmtRecord(o.timeseriesIdentifiers) });
			}
			if (o.timeseriesTags) extra.push({ label: 'Tags', value: fmtRecord(o.timeseriesTags) });
			return [id, ...propertyRows(o, extra)];
		}
		case 'S3ObjectProperty': {
			const rows = [id];
			if (o.bucket) rows.push({ label: 'Bucket', value: fmtVal(o.bucket) });
			if (o.key) rows.push({ label: 'Key', value: fmtVal(o.key) });
			if (o.urlMode) rows.push({ label: 'URL Mode', value: fmtVal(o.urlMode) });
			return [...rows, ...propertyRows(o)];
		}
		case 'SINDITKG': {
			const rows = [{ label: 'URI', value: String(o.uri || node.id) }];
			if (o.assets) rows.push({ label: 'Assets', value: String(o.assets.length) });
			if (o.dataConnections) {
				rows.push({ label: 'Data Connections', value: String(o.dataConnections.length) });
			}
			return rows;
		}
		default:
			return [id];
	}
}

/** Tooltip content for a node. */
export function nodeTooltipContent(node: TooltipNode): TooltipContent {
	return {
		title: node.name ?? '',
		pinned: !!node.isPinned,
		typeLabel: node.nodeType,
		rows: nodeTooltipRows(node),
		bodyStyle: NODE_BODY_STYLE
	};
}

/** Tooltip content for a link between two nodes, with the relationship's fields if known. */
export function linkTooltipContent(
	label: string | undefined,
	sourceName: string | undefined,
	targetName: string | undefined,
	rel?: TooltipRelationship
): TooltipContent {
	const rows: TooltipRow[] = [
		{ label: 'From', value: sourceName || 'Unknown' },
		{ label: 'To', value: targetName || 'Unknown' }
	];
	const desc = rel?.relationshipDescription;
	const value = rel?.relationshipValue != null ? String(rel.relationshipValue) : '';
	const unit = fmtLinkUri(rel?.relationshipUnit);
	const semId = fmtLinkUri(rel?.relationshipSemanticID);
	if (desc) rows.push({ label: 'Description', value: String(desc) });
	if (value) rows.push({ label: 'Value', value });
	if (unit) rows.push({ label: 'Unit', value: unit });
	if (semId) rows.push({ label: 'Semantic ID', value: semId });
	return { title: label || 'Link', rows };
}

/**
 * Replace the children of `container` with the tooltip. Every value is set with textContent, so
 * markup in graph data is shown as text and never parsed.
 */
export function renderTooltip(container: HTMLElement, content: TooltipContent): void {
	const doc = container.ownerDocument;
	const el = (tag: string, className?: string, text?: string): HTMLElement => {
		const e = doc.createElement(tag);
		if (className) e.className = className;
		if (text !== undefined) e.textContent = text;
		return e;
	};

	const root = el('div', 'tooltip-content');

	const title = el('div', 'tooltip-title', content.title);
	if (content.pinned) title.append(el('span', 'pin-indicator', '📌'));
	root.append(title);

	if (content.typeLabel !== undefined) {
		const type = el('div', 'tooltip-type', content.typeLabel);
		type.style.cssText = TYPE_STYLE;
		root.append(type);
	}

	const body = el('div', 'tooltip-body');
	if (content.bodyStyle) body.style.cssText = content.bodyStyle;
	for (const row of content.rows) {
		const line = el('div');
		line.append(el('strong', undefined, `${row.label}:`), doc.createTextNode(` ${row.value}`));
		body.append(line);
	}
	root.append(body);

	container.replaceChildren(root);
}

/**
 * Where a tooltip of `width` × `height` goes for a pointer at (`x`, `y`) in an area of
 * `areaWidth` × `areaHeight` (the canvas, which clips it): right of and below the pointer, or
 * left of or above it where it would not fit, never past the area's left or top edge (F18.4).
 */
export function tooltipPosition(
	x: number,
	y: number,
	width: number,
	height: number,
	areaWidth: number,
	areaHeight: number,
	gap = 10
) {
	const place = (at: number, size: number, area: number) =>
		at + gap + size <= area ? at + gap : Math.max(0, at - gap - size);
	return { left: place(x, width, areaWidth), top: place(y, height, areaHeight) };
}
