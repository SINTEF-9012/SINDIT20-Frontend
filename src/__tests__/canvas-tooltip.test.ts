import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
	renderTooltip,
	nodeTooltipContent,
	linkTooltipContent,
	tooltipPosition,
	type TooltipNode
} from '$lib/utils/canvas-tooltip';

// Markup that would run script if it were parsed as HTML.
const IMG = '<img src=x onerror="window.__xss=1">';
const SCRIPT = '<script>window.__xss=1</script>';
const BOLD = '<b>bold</b>';

let container: HTMLDivElement;

beforeEach(() => {
	container = document.createElement('div');
	document.body.replaceChildren(container);
});

/** Only the tooltip's own elements may exist: graph data must not create elements. */
function expectOnlyTooltipElements(root: HTMLElement) {
	const tags = new Set(Array.from(root.querySelectorAll('*'), (e) => e.tagName.toLowerCase()));
	for (const tag of tags) expect(['div', 'strong', 'span']).toContain(tag);
	for (const e of root.querySelectorAll('*')) {
		for (const attr of e.getAttributeNames()) expect(['class', 'style']).toContain(attr);
	}
}

function rowTexts(root: HTMLElement): string[] {
	return Array.from(root.querySelectorAll('.tooltip-body > div'), (e) => e.textContent ?? '');
}

function propertyNode(nodeType: string, fields: Record<string, unknown>): TooltipNode {
	return { id: 'p1', name: 'Property', nodeType, originalNode: fields };
}

describe('canvas node tooltip', () => {
	it('shows a node name with HTML as text', () => {
		renderTooltip(
			container,
			nodeTooltipContent({ id: 'n1', name: IMG, nodeType: 'AbstractAsset', originalNode: {} })
		);

		expect(container.querySelector('img')).toBeNull();
		expect(container.querySelector('.tooltip-title')?.textContent).toBe(IMG);
		expectOnlyTooltipElements(container);
	});

	it('shows an asset description and type with HTML as text', () => {
		renderTooltip(
			container,
			nodeTooltipContent({
				id: 'n1',
				name: 'Asset',
				nodeType: 'AbstractAsset',
				originalNode: { assetType: BOLD, description: SCRIPT, assetProperties: [{}, {}] }
			})
		);

		expect(container.querySelector('b, script')).toBeNull();
		expect(rowTexts(container)).toEqual([
			'ID: n1',
			`Type: ${BOLD}`,
			`Description: ${SCRIPT}`,
			'Properties: 2'
		]);
		expectOnlyTooltipElements(container);
	});

	// Every field a property node can show, each with markup.
	const PROPERTY_FIELDS = {
		propertyValue: { '@value': IMG },
		propertyValueTimestamp: BOLD,
		propertyDataType: { uri: BOLD },
		propertyUnit: { uri: IMG },
		propertySemanticID: SCRIPT,
		propertyConnection: { uri: IMG },
		description: SCRIPT,
		collectionProperties: [{}, {}, {}],
		streamingTopic: IMG,
		streamingPath: BOLD,
		query: IMG,
		propertyIdentifiers: SCRIPT,
		timeseriesRetrievalMethod: BOLD,
		timeseriesIdentifiers: IMG,
		timeseriesTags: BOLD,
		bucket: IMG,
		key: BOLD,
		urlMode: IMG
	};
	const VALUE_AND_TIMESTAMP = [`Value: ${IMG}`, `Timestamp: ${BOLD}`];
	const COMMON_TAIL = [
		`Data Type: ${BOLD}`,
		`Unit: ${IMG}`,
		`Semantic ID: ${SCRIPT}`,
		`Connection: ${IMG}`,
		`Description: ${SCRIPT}`
	];

	it.each([
		['AbstractAssetProperty', ['ID: p1', ...VALUE_AND_TIMESTAMP, ...COMMON_TAIL]],
		['PropertyCollection', ['ID: p1', 'Items: 3', ...VALUE_AND_TIMESTAMP, ...COMMON_TAIL]],
		[
			'StreamingProperty',
			['ID: p1', `Topic: ${IMG}`, `Path: ${BOLD}`, ...VALUE_AND_TIMESTAMP, ...COMMON_TAIL]
		],
		[
			'DatabaseProperty',
			['ID: p1', ...VALUE_AND_TIMESTAMP, `Query: ${IMG}`, `Identifiers: ${SCRIPT}`, ...COMMON_TAIL]
		],
		[
			'TimeseriesProperty',
			[
				'ID: p1',
				...VALUE_AND_TIMESTAMP,
				`Query: ${IMG}`,
				`Retrieval Method: ${BOLD}`,
				`Identifiers: ${IMG}`,
				`Tags: ${BOLD}`,
				...COMMON_TAIL
			]
		],
		[
			'S3ObjectProperty',
			[
				'ID: p1',
				`Bucket: ${IMG}`,
				`Key: ${BOLD}`,
				`URL Mode: ${IMG}`,
				...VALUE_AND_TIMESTAMP,
				...COMMON_TAIL
			]
		]
	])('shows every %s field with HTML as text, in order', (nodeType, expectedRows) => {
		renderTooltip(container, nodeTooltipContent(propertyNode(nodeType, PROPERTY_FIELDS)));

		expect(container.querySelector('img, b, script')).toBeNull();
		expect(rowTexts(container)).toEqual(expectedRows);
		expectOnlyTooltipElements(container);
	});

	it.each([
		['DatabaseProperty', { propertyIdentifiers: { table: SCRIPT, field: 'value' } }, 'Identifiers'],
		['TimeseriesProperty', { timeseriesIdentifiers: { measurement: IMG } }, 'Identifiers'],
		['TimeseriesProperty', { timeseriesTags: { site: BOLD } }, 'Tags']
	])('shows a %s record as JSON text', (nodeType, fields, label) => {
		renderTooltip(container, nodeTooltipContent(propertyNode(nodeType, fields)));

		const value = Object.values(fields)[0];
		expect(container.querySelector('img, b, script')).toBeNull();
		expect(rowTexts(container)).toEqual(['ID: p1', `${label}: ${JSON.stringify(value)}`]);
		expectOnlyTooltipElements(container);
	});

	it('shows the knowledge graph URI with HTML as text', () => {
		renderTooltip(
			container,
			nodeTooltipContent({ id: 'kg', name: 'KG', nodeType: 'SINDITKG', originalNode: { uri: IMG } })
		);

		expect(container.querySelector('img')).toBeNull();
		expect(rowTexts(container)).toEqual([`URI: ${IMG}`]);
	});

	it('keeps the layout: title, pin, type and labelled rows in order', () => {
		renderTooltip(
			container,
			nodeTooltipContent({
				id: 's1',
				name: 'Sensor',
				nodeType: 'StreamingProperty',
				isPinned: true,
				originalNode: {
					streamingTopic: 'plant/line1',
					streamingPath: 'temperature',
					propertyValue: 21.5,
					propertyUnit: { uri: 'http://qudt.org/vocab/unit/DEG_C' },
					description: 'Line 1'
				}
			})
		);

		const title = container.querySelector('.tooltip-content > .tooltip-title');
		expect(title?.firstChild?.textContent).toBe('Sensor');
		expect(title?.querySelector('.pin-indicator')).not.toBeNull();
		expect(container.querySelector('.tooltip-type')?.textContent).toBe('StreamingProperty');
		expect(rowTexts(container)).toEqual([
			'ID: s1',
			'Topic: plant/line1',
			'Path: temperature',
			'Value: 21.5',
			'Unit: http://qudt.org/vocab/unit/DEG_C',
			'Description: Line 1'
		]);
		expect(container.querySelector('.tooltip-body strong')?.textContent).toBe('ID:');
	});

	it('replaces the previous tooltip', () => {
		renderTooltip(container, nodeTooltipContent(propertyNode('AbstractAssetProperty', {})));
		renderTooltip(container, linkTooltipContent('next', 'a', 'b'));

		expect(container.querySelectorAll('.tooltip-content')).toHaveLength(1);
		expect(container.querySelector('.tooltip-title')?.textContent).toBe('next');
	});
});

describe('canvas link tooltip', () => {
	it('shows relationship label, node names and fields with HTML as text', () => {
		renderTooltip(
			container,
			linkTooltipContent(IMG, BOLD, SCRIPT, {
				relationshipDescription: IMG,
				relationshipValue: BOLD,
				relationshipUnit: { uri: IMG },
				relationshipSemanticID: SCRIPT
			})
		);

		expect(container.querySelector('img, b, script')).toBeNull();
		expect(container.querySelector('.tooltip-title')?.textContent).toBe(IMG);
		expect(rowTexts(container)).toEqual([
			`From: ${BOLD}`,
			`To: ${SCRIPT}`,
			`Description: ${IMG}`,
			`Value: ${BOLD}`,
			`Unit: ${IMG}`,
			`Semantic ID: ${SCRIPT}`
		]);
		expectOnlyTooltipElements(container);
	});

	it('falls back to "Link" and "Unknown" without data', () => {
		renderTooltip(container, linkTooltipContent(undefined, undefined, undefined));

		expect(container.querySelector('.tooltip-title')?.textContent).toBe('Link');
		expect(rowTexts(container)).toEqual(['From: Unknown', 'To: Unknown']);
	});
});

describe('canvas page', () => {
	it('does not set tooltip HTML from strings', () => {
		const source = readFileSync(resolve(__dirname, '../routes/canvas/+page.svelte'), 'utf8');

		expect(source).not.toMatch(/\.html\(/);
		// Both hover handlers render through renderTooltip: the link one and the node one.
		expect(source).toMatch(
			/renderTooltip\(\s*sel\.node\(\) as HTMLDivElement,\s*linkTooltipContent\(/
		);
		expect(source).toMatch(
			/renderTooltip\(\s*sel\.node\(\) as HTMLDivElement,\s*nodeTooltipContent\(withStoredData\(d\)\)/
		);
	});
});

describe('tooltipPosition (F18.4)', () => {
	it('goes right of and below the pointer where it fits', () => {
		expect(tooltipPosition(100, 100, 200, 80, 740, 677)).toEqual({ left: 110, top: 110 });
	});

	it('goes left of the pointer near the right edge and above it near the bottom', () => {
		expect(tooltipPosition(700, 650, 200, 80, 740, 677)).toEqual({ left: 490, top: 560 });
	});

	it('never goes past the left or top edge', () => {
		expect(tooltipPosition(150, 50, 280, 200, 300, 220)).toEqual({ left: 0, top: 0 });
	});
});
