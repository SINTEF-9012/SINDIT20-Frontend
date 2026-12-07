import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import UriCombobox from '$lib/components/uri-combobox.svelte';

// The URI combobox of the canvas edit form: it shows the value it is opened with (FE-28), drops
// a search answer that arrives after the user typed on or picked an item (FE-46), and takes
// metamodel items without a label.

type Item = { uri: string; label: string };

let container: HTMLElement;

const input = () => container.querySelector<HTMLInputElement>('input')!;
const listed = () => [...container.querySelectorAll('.suggestion-uri')].map((el) => el.textContent);

async function type(text: string) {
	input().value = text;
	await fireEvent.input(input());
}

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe('UriCombobox', () => {
	it('shows the value it was mounted with (FE-28)', () => {
		({ container } = render(UriCombobox, { props: { value: 'urn:unit:rpm' } }));
		expect(input().value).toBe('urn:unit:rpm');
	});

	it('drops a search answer older than the latest query (FE-46)', async () => {
		vi.useFakeTimers();
		const answers = new Map<string, (items: Item[]) => void>();
		const searchFn = vi.fn((q: string) => new Promise<Item[]>((r) => answers.set(q, r)));
		({ container } = render(UriCombobox, { props: { searchFn } }));

		await type('d');
		await vi.advanceTimersByTimeAsync(250);
		await type('deg');
		await vi.advanceTimersByTimeAsync(250);
		answers.get('deg')!([{ uri: 'urn:unit:degC', label: 'degree Celsius' }]);
		await vi.advanceTimersByTimeAsync(0);
		answers.get('d')!([{ uri: 'urn:unit:day', label: 'day' }]);
		await vi.advanceTimersByTimeAsync(0);

		expect(listed()).toEqual(['urn:unit:degC']);
	});

	it('does not open the list again for a search pending when an item is picked (FE-46)', async () => {
		vi.useFakeTimers();
		let answer!: (items: Item[]) => void;
		const searchFn = vi.fn(() => new Promise<Item[]>((r) => (answer = r)));
		const staticItems = [{ uri: 'urn:unit:degC', label: 'degree Celsius' }];
		({ container } = render(UriCombobox, { props: { searchFn, staticItems } }));
		await type('deg');
		await vi.advanceTimersByTimeAsync(250); // the search is sent
		await fireEvent.focus(input()); // the full list opens
		await fireEvent.mouseDown(container.querySelector('.suggestion-item')!);
		expect(input().value).toBe('urn:unit:degC');
		expect(listed()).toEqual([]);

		answer([{ uri: 'urn:unit:degF', label: 'degree Fahrenheit' }]);
		await vi.advanceTimersByTimeAsync(0);
		expect(listed()).toEqual([]);
		expect(input().getAttribute('aria-expanded')).toBe('false');
	});

	it('filters and lists items without a label', async () => {
		const staticItems = [
			{ uri: 'urn:type:float' } as unknown as Item,
			{ uri: 'urn:type:int', label: 'Integer' }
		];
		({ container } = render(UriCombobox, { props: { staticItems } }));
		await type('float');
		await tick();
		expect(listed()).toEqual(['urn:type:float']);
		expect(container.querySelector('.suggestion-label')?.textContent).toBe('urn:type:float');
	});

	it('does not open the list for a pending search dismissed with Escape (FE-46)', async () => {
		vi.useFakeTimers();
		let answer!: (items: Item[]) => void;
		const searchFn = vi.fn(() => new Promise<Item[]>((r) => (answer = r)));
		({ container } = render(UriCombobox, { props: { searchFn } }));
		await type('deg');
		await vi.advanceTimersByTimeAsync(250); // the search is sent; no list yet
		await fireEvent.keyDown(input(), { key: 'Escape' });

		answer([{ uri: 'urn:unit:degF', label: 'degree Fahrenheit' }]);
		await vi.advanceTimersByTimeAsync(0);
		expect(listed()).toEqual([]);
	});

	it('drops the highlight of a list a search answer replaces (FE-46)', async () => {
		vi.useFakeTimers();
		let answer!: (items: Item[]) => void;
		const searchFn = vi.fn(() => new Promise<Item[]>((r) => (answer = r)));
		const staticItems = ['a', 'b', 'c'].map((id) => ({ uri: `urn:unit:${id}`, label: id }));
		({ container } = render(UriCombobox, { props: { searchFn, staticItems } }));
		await type('deg');
		await vi.advanceTimersByTimeAsync(250); // the search is sent
		await fireEvent.focus(input()); // the full list opens
		for (let i = 0; i < 3; i++) await fireEvent.keyDown(input(), { key: 'ArrowDown' });

		answer([{ uri: 'urn:unit:degF', label: 'degree Fahrenheit' }]);
		await vi.advanceTimersByTimeAsync(0);
		const thrown: unknown[] = [];
		const onError = (e: ErrorEvent) => {
			thrown.push(e.error);
			e.preventDefault();
		};
		window.addEventListener('error', onError);
		await fireEvent.keyDown(input(), { key: 'Enter' });
		window.removeEventListener('error', onError);

		expect(thrown).toEqual([]);
		expect(input().value).toBe('deg'); // nothing picked
		expect(listed()).toEqual(['urn:unit:degF']);
	});

	it('names the list it controls and the highlighted option (F6.2)', async () => {
		const staticItems = ['a', 'b'].map((id) => ({ uri: `urn:unit:${id}`, label: id }));
		({ container } = render(UriCombobox, { props: { staticItems } }));
		expect(input().getAttribute('aria-controls')).toBeNull(); // no list shown

		await fireEvent.focus(input());
		const listbox = container.querySelector('[role="listbox"]')!;
		expect(listbox.id).not.toBe('');
		expect(input().getAttribute('aria-controls')).toBe(listbox.id);
		expect(input().getAttribute('aria-activedescendant')).toBeNull();

		await fireEvent.keyDown(input(), { key: 'ArrowDown' });
		await fireEvent.keyDown(input(), { key: 'ArrowDown' });
		const active = container.querySelector('#' + input().getAttribute('aria-activedescendant'));
		expect(active?.getAttribute('aria-selected')).toBe('true');
		expect(active?.querySelector('.suggestion-uri')?.textContent).toBe('urn:unit:b');
	});

	it('picks the highlighted item with Enter (F6.2)', async () => {
		const staticItems = ['a', 'b'].map((id) => ({ uri: `urn:unit:${id}`, label: id }));
		({ container } = render(UriCombobox, { props: { staticItems } }));
		await fireEvent.focus(input());
		await fireEvent.keyDown(input(), { key: 'ArrowDown' });
		await fireEvent.keyDown(input(), { key: 'ArrowDown' });
		await fireEvent.keyDown(input(), { key: 'Enter' });
		expect(input().value).toBe('urn:unit:b');
		expect(input().getAttribute('aria-expanded')).toBe('false');
		expect(input().getAttribute('aria-controls')).toBeNull();
	});

	it('gives each combobox its own list id (F6.2)', async () => {
		const staticItems = [{ uri: 'urn:unit:a', label: 'a' }];
		({ container } = render(UriCombobox, { props: { staticItems } }));
		const first = container;
		({ container } = render(UriCombobox, { props: { staticItems } }));
		for (const c of [first, container]) {
			await fireEvent.focus(c.querySelector('input')!);
		}
		const ids = [first, container].map((c) => c.querySelector('[role="listbox"]')!.id);
		expect(new Set(ids).size).toBe(2);
	});
});
