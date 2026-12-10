import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { nodeClasses } from '$lib/stores';
import {
	backendDataWithLiveValues,
	createLivePoller,
	fetchLiveValues,
	withLiveValues,
	type LiveValue
} from '$lib/utils/live-values';

// Live values of streaming properties on the canvas (F8.2, decision 25): one request per
// read, values updated in place, reads only while the tab is visible.

const BASE = process.env.PUBLIC_SINDIT_BACKEND_API_BASE_URI ?? 'http://';
const uri = (id: string) => `${BASE}${id}`;
const streaming = (id: string, propertyValue: unknown, propertyValueTimestamp = 't1') => ({
	uri: uri(id),
	class_uri: nodeClasses.StreamingProperty,
	label: id,
	propertyValue,
	propertyValueTimestamp
});

describe('fetchLiveValues', () => {
	const always = () => true;

	it('reads the wanted streaming properties in one request', async () => {
		const fetchPage = vi
			.fn()
			.mockResolvedValue([
				streaming('p1', 21.5),
				streaming('p2', 'running'),
				streaming('other', 1)
			]);

		const values = (await fetchLiveValues(fetchPage, new Set(['p1', 'p2']), always, 100))!;

		expect(fetchPage).toHaveBeenCalledTimes(1);
		expect(fetchPage).toHaveBeenCalledWith(0, 100);
		expect(values.byId.get('p1')).toEqual({ propertyValue: 21.5, propertyValueTimestamp: 't1' });
		expect(values.byId.get('p2')?.propertyValue).toBe('running');
		expect(values.byId.has('other')).toBe(false);
		expect(values.byUri.get(uri('p2'))?.propertyValue).toBe('running');
	});

	it('reads on past a full page while a wanted property is missing, and stops at a short one', async () => {
		// Backend B3.10 fills every page but the last, so a short page is the end (F8.6)
		const fetchPage = vi
			.fn()
			.mockResolvedValueOnce([streaming('a', 1), streaming('b', 2)])
			.mockResolvedValueOnce([streaming('c', 3)]);

		const found = (await fetchLiveValues(fetchPage, new Set(['a', 'c']), always, 2))!;
		expect(fetchPage.mock.calls).toEqual([
			[0, 2],
			[2, 2]
		]);
		expect([...found.byId.keys()]).toEqual(['a', 'c']);

		// A wanted property the backend no longer has: the short page ends the read
		fetchPage.mockReset().mockResolvedValueOnce([streaming('a', 1)]);
		const partial = (await fetchLiveValues(fetchPage, new Set(['a', 'gone']), always, 2))!;
		expect(fetchPage).toHaveBeenCalledTimes(1);
		expect([...partial.byId.keys()]).toEqual(['a']);

		// After a full last page, one empty page ends it
		fetchPage
			.mockReset()
			.mockResolvedValueOnce([streaming('a', 1), streaming('b', 2)])
			.mockResolvedValueOnce([]);
		await fetchLiveValues(fetchPage, new Set(['a', 'gone']), always, 2);
		expect(fetchPage).toHaveBeenCalledTimes(2);
	});

	it('fails instead of reading only part when the page limit is reached', async () => {
		const fetchPage = vi.fn().mockResolvedValue([streaming('x', 1)]);
		await expect(fetchLiveValues(fetchPage, new Set(['missing']), always, 1, 3)).rejects.toThrow();
		expect(fetchPage).toHaveBeenCalledTimes(3);
	});

	it('sends no further page once the read is no longer current', async () => {
		let current = true;
		const fetchPage = vi.fn(async () => {
			current = false; // e.g. the tab is hidden while the first page is on its way
			return [streaming('a', 1)];
		});

		const values = await fetchLiveValues(fetchPage, new Set(['a', 'b']), () => current, 1);

		expect(values).toBe(null);
		expect(fetchPage).toHaveBeenCalledTimes(1);
	});

	it('leaves out nodes of other classes and rejects an answer that is no list', async () => {
		const other = { ...streaming('p1', 5), class_uri: nodeClasses.AbstractAssetProperty };
		const fetchPage = vi.fn().mockResolvedValueOnce([other]).mockResolvedValueOnce([]);
		const values = (await fetchLiveValues(fetchPage, new Set(['p1'])))!;
		expect(values.byId.size).toBe(0);

		await expect(
			fetchLiveValues(vi.fn().mockResolvedValue({ detail: 'x' }), new Set(['p1']))
		).rejects.toThrow();
	});
});

describe('withLiveValues', () => {
	const stored = [
		{ id: 'p1', nodeType: 'StreamingProperty', propertyValue: 1, position: { x: 3, y: 4 } },
		{ id: 'p2', nodeType: 'StreamingProperty', propertyValue: 'on' },
		{ id: 'g', nodeType: 'AbstractAssetProperty', propertyValue: 1 }
	];

	it('replaces only the nodes whose value or timestamp changed, keeping their position', () => {
		const values = new Map<string, LiveValue>([
			['p1', { propertyValue: 2, propertyValueTimestamp: 't2' }],
			['p2', { propertyValue: 'on' }],
			['g', { propertyValue: 9 }]
		]);

		const { nodes, changed } = withLiveValues(stored, values);

		expect([...changed]).toEqual(['p1']);
		expect(nodes[0]).toEqual({
			id: 'p1',
			nodeType: 'StreamingProperty',
			propertyValue: 2,
			propertyValueTimestamp: 't2',
			position: { x: 3, y: 4 }
		});
		expect(nodes[0]).not.toBe(stored[0]);
		expect(nodes[1]).toBe(stored[1]);
		expect(nodes[2]).toBe(stored[2]); // not a streaming property
	});

	it('returns the same array when nothing changed', () => {
		const values = new Map<string, LiveValue>([['p2', { propertyValue: 'on' }]]);
		expect(withLiveValues(stored, values).nodes).toBe(stored);
	});
});

describe('backendDataWithLiveValues', () => {
	it('updates a streaming property wherever it appears, nested ones too', () => {
		const property = streaming('p1', 1);
		const asset = {
			uri: uri('a'),
			class_uri: nodeClasses.AbstractAsset,
			assetProperties: [{ ...property }, { uri: uri('x') }]
		};
		const untouched = { uri: uri('b'), class_uri: nodeClasses.AbstractAsset };
		const data = [property, asset, untouched];
		const values = new Map<string, LiveValue>([[uri('p1'), { propertyValue: 2 }]]);

		const updated = backendDataWithLiveValues(data, values) as Array<Record<string, unknown>>;

		expect(updated[0]).toMatchObject({ propertyValue: 2 });
		expect('propertyValueTimestamp' in updated[0]).toBe(false); // the backend sent none
		expect((updated[1].assetProperties as unknown[])[0]).toMatchObject({ propertyValue: 2 });
		expect((updated[1].assetProperties as unknown[])[1]).toBe(asset.assetProperties[1]);
		expect(updated[2]).toBe(untouched);
		expect(property.propertyValue).toBe(1); // the old data stays as it was
	});

	it('leaves a stored value alone, even one that holds a streaming node', () => {
		// A recorded sample of a streaming node, kept as another property's value
		const sample = streaming('p1', 1);
		const history = {
			uri: uri('h'),
			class_uri: nodeClasses.AbstractAssetProperty,
			propertyValue: { sample }
		};
		const data = [history];
		const values = new Map<string, LiveValue>([[uri('p1'), { propertyValue: 2 }]]);

		expect(backendDataWithLiveValues(data, values)).toBe(data);
		expect(sample.propertyValue).toBe(1);
	});

	it('returns the same array when nothing changed', () => {
		const data = [streaming('p1', 1)];
		const values = new Map<string, LiveValue>([
			[uri('p1'), { propertyValue: 1, propertyValueTimestamp: 't1' }]
		]);
		expect(backendDataWithLiveValues(data, values)).toBe(data);
	});
});

describe('createLivePoller', () => {
	let visibility: DocumentVisibilityState;

	function setVisibility(state: DocumentVisibilityState) {
		visibility = state;
		document.dispatchEvent(new Event('visibilitychange'));
	}

	beforeEach(() => {
		vi.useFakeTimers();
		visibility = 'visible';
		vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('reads every interval after the last read ended, never two at once', async () => {
		let finish!: () => void;
		const poll = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
		const poller = createLivePoller(poll, 5000);

		await vi.advanceTimersByTimeAsync(4999);
		expect(poll).toHaveBeenCalledTimes(0);
		await vi.advanceTimersByTimeAsync(1);
		expect(poll).toHaveBeenCalledTimes(1);

		// A slow read: no second one while it runs
		await vi.advanceTimersByTimeAsync(12000);
		expect(poll).toHaveBeenCalledTimes(1);
		finish();
		await vi.advanceTimersByTimeAsync(5000);
		expect(poll).toHaveBeenCalledTimes(2);
		poller.stop();
	});

	it('stops while the tab is hidden and reads at once when it is visible again', async () => {
		const poll = vi.fn().mockResolvedValue(undefined);
		const poller = createLivePoller(poll, 5000);
		await vi.advanceTimersByTimeAsync(5000);
		expect(poll).toHaveBeenCalledTimes(1);

		setVisibility('hidden');
		await vi.advanceTimersByTimeAsync(30000);
		expect(poll).toHaveBeenCalledTimes(1);

		setVisibility('visible');
		await vi.advanceTimersByTimeAsync(0);
		expect(poll).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(5000);
		expect(poll).toHaveBeenCalledTimes(3);
		poller.stop();
	});

	it('reads no more once stopped, also when the tab becomes visible', async () => {
		const poll = vi.fn().mockResolvedValue(undefined);
		const poller = createLivePoller(poll, 5000);
		poller.stop();

		setVisibility('hidden');
		setVisibility('visible');
		await vi.advanceTimersByTimeAsync(20000);
		expect(poll).not.toHaveBeenCalled();
	});

	it('goes on after a read that throws', async () => {
		const poll = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue(undefined);
		const poller = createLivePoller(poll, 5000);
		await vi.advanceTimersByTimeAsync(10000);
		expect(poll).toHaveBeenCalledTimes(2);
		poller.stop();
	});
});
