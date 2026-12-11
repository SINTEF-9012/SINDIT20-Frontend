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

	it('accepts only valid lexical forms of a numeric or boolean XSD datatype', () => {
		const xsd = (name: string, value: unknown) => ({
			'@value': value,
			'@type': `http://www.w3.org/2001/XMLSchema#${name}`
		});
		const int = xsd('int', '5');
		expect(() => fromFormText('abc', int, 'Value')).toThrow(/Value must be a valid xsd:int/);
		for (const text of ['1.5', '1e2', '2147483648', '']) {
			expect(() => fromFormText(text, int)).toThrow(/valid xsd:int/);
		}
		expect(fromFormText('+7', int)).toEqual({ ...int, '@value': '+7' });
		expect(fromFormText('-2147483648', int)).toEqual({ ...int, '@value': '-2147483648' });
		expect(() => fromFormText('256', xsd('unsignedByte', '1'))).toThrow(/xsd:unsignedByte/);
		expect(() => fromFormText('-1', xsd('nonNegativeInteger', 1))).toThrow(/nonNegative/);
		expect(fromFormText('99999999999999999999', xsd('integer', '1'))).toMatchObject({
			'@value': '99999999999999999999'
		});
		expect(() => fromFormText('1e2', xsd('decimal', '1.0'))).toThrow(/xsd:decimal/);
		expect(fromFormText('.5', xsd('decimal', '1.0'))).toMatchObject({ '@value': '.5' });

		const dbl = { '@value': 2.5, '@type': 'xsd:double' };
		expect(() => fromFormText('x', dbl)).toThrow(/valid xsd:double/);
		expect(() => fromFormText('inf', dbl)).toThrow(/valid xsd:double/);
		expect(fromFormText('1e3', dbl)).toEqual({ ...dbl, '@value': 1000 });
		// JSON has no number for these: they stay text
		for (const text of ['INF', '-INF', 'NaN']) {
			expect(fromFormText(text, dbl)).toEqual({ ...dbl, '@value': text });
			expect(fromFormText(text, xsd('float', '1.0'))).toMatchObject({ '@value': text });
		}

		const bool = { '@value': true, '@type': 'xsd:boolean' };
		for (const text of ['maybe', 'TRUE']) {
			expect(() => fromFormText(text, bool)).toThrow(/valid xsd:boolean/);
		}
		expect(fromFormText('false', bool)).toEqual({ ...bool, '@value': false });
		expect(() => fromFormText('TRUE', xsd('boolean', 'false'))).toThrow(/xsd:boolean/);
	});

	it('keeps an integer JSON cannot carry exactly as text', () => {
		const long = {
			'@value': 1,
			'@type': 'http://www.w3.org/2001/XMLSchema#long'
		};
		const sent = fromFormText('9223372036854775807', long);
		expect(sent).toEqual({ ...long, '@value': '9223372036854775807' });
		expect(JSON.stringify(sent)).toContain('"9223372036854775807"');
		expect(fromFormText('9007199254740993', 42)).toBe('9007199254740993');
		expect(fromFormText('9007199254740991', 42)).toBe(9007199254740991);
		expect(fromFormText('9007199254740992', 42)).toBe(9007199254740992);
		expect(fromFormText('-0', 42)).toBe(-0);
		expect(fromFormText('-9007199254740993', 42)).toBe('-9007199254740993');
		expect(fromFormText('+7', 42)).toBe(7);
		expect(fromFormText('1' + '0'.repeat(400), 42)).toBe('1' + '0'.repeat(400));
	});

	it('keeps an integer the number represents exactly a number, however JSON spells it', () => {
		// 10^21 is written as 1e+21, 2^60 as 1152921504606847000: the same doubles
		expect(fromFormText('1000000000000000000000', 42)).toBe(1e21);
		expect(fromFormText('1152921504606846976', 42)).toBe(2 ** 60);
	});

	it('keeps the successor of 10^21 as text', () => {
		expect(fromFormText('1000000000000000000001', 42)).toBe('1000000000000000000001');
	});

	it('leaves other literals unchecked', () => {
		const custom = { '@value': '5', '@type': 'urn:example:int' };
		expect(fromFormText('abc', custom)).toEqual({ ...custom, '@value': 'abc' });
		for (const name of ['constructor', 'toString', '__proto__']) {
			const odd = { '@value': 1, '@type': `xsd:${name}` };
			expect(fromFormText('abc', odd)).toEqual({ ...odd, '@value': 'abc' });
			expect(fromFormText('2', odd)).toEqual({ ...odd, '@value': 2 });
		}
		const date = { '@value': '2024-01-01', '@type': 'xsd:date' };
		expect(fromFormText('soon', date)).toEqual({ ...date, '@value': 'soon' });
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
