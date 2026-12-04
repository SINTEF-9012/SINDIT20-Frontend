import { describe, it, expect, vi } from 'vitest';
import { toFormText, fromFormText, putIfChanged } from '$lib/utils/edit-form';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('$lib/api-client', () => ({ authenticatedFetch: fetchMock }));

import {
	updateNode,
	createAbstractPropertyNode,
	createDatabasePropertyNode
} from '$apis/sindit-backend/kg';
import type { AbstractAssetProperty, DatabaseProperty } from '$lib/types';

describe('toFormText', () => {
	it('shows stored values as text, records as JSON', () => {
		expect(toFormText(undefined)).toBe('');
		expect(toFormText(null)).toBe('');
		expect(toFormText('abc')).toBe('abc');
		expect(toFormText(42)).toBe('42');
		expect(toFormText(0)).toBe('0');
		expect(toFormText(false)).toBe('false');
		expect(toFormText({ a: 1, value: 2 })).toBe('{"a":1,"value":2}');
		expect(toFormText([1, 'x'])).toBe('[1,"x"]');
		expect(toFormText({ '@value': 5 })).toBe('5');
	});
});

describe('fromFormText', () => {
	it('keeps the stored type when the text parses as it', () => {
		expect(fromFormText('43', 42)).toBe(43);
		expect(fromFormText('-1.5e3', 0)).toBe(-1500);
		expect(fromFormText('FALSE', true)).toBe(false);
		expect(fromFormText('true', false)).toBe(true);
		expect(fromFormText('{"a":[1]}', { a: 1 })).toEqual({ a: [1] });
		expect(fromFormText('[2]', [1])).toEqual([2]);
		expect(fromFormText('7', { '@value': 5, '@type': 'xsd:int' })).toEqual({
			'@value': 7,
			'@type': 'xsd:int'
		});
	});

	it('sends text otherwise', () => {
		expect(fromFormText('high', 42)).toBe('high');
		expect(fromFormText('Infinity', 42)).toBe('Infinity');
		expect(fromFormText('yes', true)).toBe('yes');
		expect(fromFormText('42', '41')).toBe('42');
		expect(fromFormText('42', undefined)).toBe('42');
	});

	it('rejects text that is not valid for a typed literal', () => {
		const int = { '@value': '5', '@type': 'http://www.w3.org/2001/XMLSchema#int' };
		expect(() => fromFormText('abc', int, 'Value')).toThrow(/Value must be a valid int/);
		expect(() => fromFormText('1.5', int)).toThrow(/valid int/);
		expect(fromFormText('7', int)).toEqual({ ...int, '@value': '7' });
		const dbl = { '@value': 2.5, '@type': 'xsd:double' };
		expect(() => fromFormText('x', dbl)).toThrow(/valid double/);
		expect(fromFormText('1e3', dbl)).toEqual({ ...dbl, '@value': 1000 });
		const bool = { '@value': true, '@type': 'xsd:boolean' };
		expect(() => fromFormText('maybe', bool)).toThrow(/valid boolean/);
		expect(fromFormText('false', bool)).toEqual({ ...bool, '@value': false });
		const text = { '@value': 'a', '@language': 'en' };
		expect(fromFormText('abc', text)).toEqual({ ...text, '@value': 'abc' });
	});

	it('rejects text that is not JSON of the stored shape', () => {
		expect(() => fromFormText('{a:', { a: 1 }, 'Property Value')).toThrow(
			/Property Value must be a JSON record/
		);
		for (const text of ['42', 'null', '"x"', '[1]']) {
			expect(() => fromFormText(text, { a: 1 })).toThrow(/must be a JSON record/);
		}
		for (const text of ['{}', 'null', '3']) {
			expect(() => fromFormText(text, [1])).toThrow(/must be a JSON list/);
		}
	});
});

describe('putIfChanged', () => {
	it('leaves out unchanged fields, sends null for cleared ones', () => {
		const payload: Record<string, unknown> = {};
		putIfChanged(payload, 'same', ' a ', 'a');
		putIfChanged(payload, 'cleared', '  ', 'a');
		putIfChanged(payload, 'set', ' b ', '');
		putIfChanged(payload, 'typed', '5', '4', Number);
		putIfChanged(payload, 'emptyBefore', '', '');
		expect(payload).toEqual({ cleared: null, set: 'b', typed: 5 });
	});
});

describe('updateNode request (FE-19)', () => {
	it('sends a null field in the body, so the backend clears it', async () => {
		fetchMock.mockResolvedValue(new Response(JSON.stringify({ result: true })));
		await updateNode({ uri: 'ws/pump', assetDescription: null, assetType: undefined }, true);

		const body = JSON.parse(fetchMock.mock.calls[0][1].body);
		expect(body).toHaveProperty('assetDescription', null);
		expect(body).not.toHaveProperty('assetType');
	});
});

describe('property create requests', () => {
	it('send a value of 0 or false and a timestamp of 0', async () => {
		fetchMock
			.mockReset()
			.mockImplementation(async () => new Response(JSON.stringify({ result: true })));
		const base = { id: 'ws/p', propertyName: 'P', description: '' };
		await createAbstractPropertyNode({
			...base,
			nodeType: 'AbstractAssetProperty',
			propertyValue: false,
			propertyValueTimestamp: 0
		} as AbstractAssetProperty);
		await createDatabasePropertyNode({
			...base,
			nodeType: 'DatabaseProperty',
			propertyValue: 0
		} as DatabaseProperty);

		const bodies = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body));
		expect(bodies[0]).toMatchObject({ propertyValue: false, propertyValueTimestamp: 0 });
		expect(bodies[1]).toMatchObject({ propertyValue: 0 });
	});
});
