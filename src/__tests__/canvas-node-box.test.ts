import { describe, it, expect } from 'vitest';
import {
	collisionRadius,
	layoutArea,
	nodeBox,
	nodeLabelLines,
	LABEL_MAX_CHARS
} from '$lib/utils/canvas-node-box';

// F18.4: a node's label is at most two lines, cut with "…"; the layout keeps the boxes around
// shape and label apart.

describe('nodeLabelLines', () => {
	it('keeps a short name on one line', () => {
		expect(nodeLabelLines('D1 Fill 05')).toEqual(['D1 Fill 05']);
	});

	it('wraps words at twelve characters', () => {
		expect(nodeLabelLines('Pump station north')).toEqual(['Pump station', 'north']);
	});

	it('cuts a third line off with an ellipsis on the second', () => {
		expect(nodeLabelLines('Main circulation pump north')).toEqual(['Main', 'circulation…']);
		expect(nodeLabelLines('Pump station north wing two')).toEqual(['Pump station', 'north wing…']);
	});

	it('breaks a long word and cuts it to two lines', () => {
		const lines = nodeLabelLines('urn:samm:sindit.sintef.no:1.0.0#Pump');
		expect(lines).toEqual(['urn:samm:sin', 'dit.sintef.…']);
		expect(lines.every((l) => l.length <= LABEL_MAX_CHARS)).toBe(true);
	});

	it('never cuts a character in two (emoji, flags, accents)', () => {
		expect(nodeLabelLines('Pump station 1234567890😀😀 x')).toEqual([
			'Pump station',
			'1234567890😀…'
		]);
		expect(nodeLabelLines('🇳🇴🇳🇴🇳🇴🇳🇴🇳🇴🇳🇴🇳🇴🇳🇴🇳🇴🇳🇴🇳🇴🇳🇴🇳🇴')).toEqual([
			'🇳🇴🇳🇴🇳🇴🇳🇴🇳🇴🇳🇴🇳🇴🇳🇴🇳🇴🇳🇴🇳🇴🇳🇴',
			'🇳🇴'
		]);
		expect(nodeLabelLines('Pump station abcdefghije\u0301 x')).toEqual([
			'Pump station',
			'abcdefghije\u0301…'
		]);
	});

	it('ignores extra spaces', () => {
		expect(nodeLabelLines('  Pump   A ')).toEqual(['Pump A']);
	});
});

describe('nodeBox and collisionRadius', () => {
	it('is the shape where the label is narrower', () => {
		expect(nodeBox('AbstractAsset', ['Pump'])).toEqual({ halfWidth: 27, halfHeight: 27 });
		expect(nodeBox('SINDITKG', ['KG'])).toEqual({ halfWidth: 36, halfHeight: 36 });
	});

	it('widens to the label', () => {
		expect(nodeBox('AbstractAsset', ['Pump station']).halfWidth).toBe(45);
	});

	it('takes the drawn label width where it was measured', () => {
		expect(nodeBox('AbstractAsset', ['WWWWWWWWWWWW'], 140).halfWidth).toBe(70);
		expect(nodeBox('AbstractAsset', ['Pump station'], 0).halfWidth).toBe(45);
		expect(collisionRadius('AbstractAsset', ['WWWWWWWWWWWW'], 140)).toBeGreaterThan(
			collisionRadius('AbstractAsset', ['WWWWWWWWWWWW'])
		);
	});

	it('keeps two boxes apart: the radius is at least the half-diagonal', () => {
		const box = nodeBox('AbstractAsset', ['Pump station', 'north']);
		expect(collisionRadius('AbstractAsset', ['Pump station', 'north'])).toBeGreaterThan(
			Math.hypot(box.halfWidth, box.halfHeight)
		);
	});

	it('asks for more room for more nodes', () => {
		expect(layoutArea([50, 50])).toBeGreaterThan(layoutArea([50]));
		expect(layoutArea([50])).toBeGreaterThanOrEqual(100 * 100);
	});
});
