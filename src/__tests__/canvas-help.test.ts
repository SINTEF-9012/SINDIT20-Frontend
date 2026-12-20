import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import CanvasHelp from '../routes/canvas/CanvasHelp.svelte';

// F10.5b: the canvas help lists every graph interaction, stays closed behind a "?" button and
// opens by itself only on the browser's first canvas visit, until about 10 s have passed or
// the user works with the graph.

const KEY = 'sindit_canvas_help_seen';

let graph: HTMLElement;
const box = () => document.getElementById('canvas-help')!;
const toggle = () => screen.getByRole('button', { name: 'Canvas help' });
const isOpen = () => !box().hidden;

function open(props: { graph?: HTMLElement } = { graph }) {
	render(CanvasHelp, { props });
}

beforeEach(() => {
	vi.useFakeTimers();
	localStorage.clear();
	graph = document.createElement('div');
	document.body.appendChild(graph);
});

afterEach(() => {
	cleanup();
	graph.remove();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('canvas help (F10.5b)', () => {
	it('lists the graph interactions, hover only once the graph is still', () => {
		open();
		const lines = Array.from(box().querySelectorAll('.help-item')).map((el) =>
			Array.from(el.querySelectorAll('span'))
				.map((s) => s.textContent)
				.join(': ')
		);
		expect(lines).toEqual([
			'Double-click node: Pin/unpin node position',
			'Shift + drag: Pin node in new position',
			'Drag pinned node: Move its pin',
			'Drag unpinned node: Move it; it stays unpinned',
			'Click canvas: Close side panel',
			'Hover: View node/link details (once the graph is still)'
		]);
	});

	// In a low canvas the instructions scroll (F18.13); the keyboard reaches them to scroll them
	it('lets the keyboard reach the instructions, after the close button', () => {
		open();
		const content = screen.getByRole('group', { name: 'Canvas help instructions' });
		expect(content.tabIndex).toBe(0);
		expect(content.classList.contains('help-content')).toBe(true);
		const close = screen.getByRole('button', { name: 'Close help', hidden: true });
		expect(close.compareDocumentPosition(content) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it('starts open on the first visit, sets the key and closes after about 10 s', async () => {
		open();
		await tick();
		expect(isOpen()).toBe(true);
		expect(toggle().getAttribute('aria-expanded')).toBe('true');
		expect(localStorage.getItem(KEY)).not.toBeNull();
		vi.advanceTimersByTime(9_900);
		await tick();
		expect(isOpen()).toBe(true);
		vi.advanceTimersByTime(100);
		await tick();
		expect(isOpen()).toBe(false);
		expect(toggle().getAttribute('aria-expanded')).toBe('false');
	});

	it.each([
		['a drag or click', (el: HTMLElement) => fireEvent.pointerDown(el)],
		['a mouse press', (el: HTMLElement) => fireEvent.mouseDown(el)],
		['a touch', (el: HTMLElement) => fireEvent.touchStart(el)],
		['a zoom', (el: HTMLElement) => fireEvent.wheel(el, { deltaY: 100 })],
		['a click alone (assistive technology)', (el: HTMLElement) => fireEvent.click(el)]
	])('closes on the first visit at the first graph interaction: %s', async (_, interact) => {
		open();
		await tick();
		expect(isOpen()).toBe(true);
		// On an element inside the graph whose own handler stops the event (as d3's do)
		const node = document.createElement('div');
		graph.appendChild(node);
		for (const type of ['pointerdown', 'mousedown', 'touchstart', 'wheel', 'click'])
			node.addEventListener(type, (e) => e.stopImmediatePropagation());
		await interact(node);
		expect(isOpen()).toBe(false);
		// The timeout no longer applies
		vi.advanceTimersByTime(20_000);
		await tick();
		expect(isOpen()).toBe(false);
	});

	it('starts closed once seen; a graph interaction or the timeout opens nothing', async () => {
		localStorage.setItem(KEY, '1');
		open();
		await tick();
		expect(isOpen()).toBe(false);
		expect(toggle().getAttribute('aria-expanded')).toBe('false');
		await fireEvent.pointerDown(graph);
		vi.advanceTimersByTime(20_000);
		await tick();
		expect(isOpen()).toBe(false);
	});

	it('starts closed when the storage cannot be used', async () => {
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new Error('disabled');
		});
		open();
		await tick();
		expect(isOpen()).toBe(false);
	});

	it('starts closed when the key cannot be stored (it would open on every visit)', async () => {
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('full');
		});
		open();
		await tick();
		expect(isOpen()).toBe(false);
	});

	it('opens and closes with the "?" button, which controls the box', async () => {
		localStorage.setItem(KEY, '1');
		open();
		expect(toggle().getAttribute('aria-controls')).toBe(box().id);
		await fireEvent.click(toggle());
		expect(isOpen()).toBe(true);
		expect(toggle().getAttribute('aria-expanded')).toBe('true');
		await fireEvent.click(toggle());
		expect(isOpen()).toBe(false);
		expect(toggle().getAttribute('aria-expanded')).toBe('false');
	});

	it('puts the "?" button before the box, so reading on after it reaches the help', () => {
		open();
		expect(toggle().compareDocumentPosition(box()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it('a box the user opened stays open past the timeout and graph interactions', async () => {
		localStorage.setItem(KEY, '1');
		open();
		await fireEvent.click(toggle());
		await fireEvent.pointerDown(graph);
		vi.advanceTimersByTime(20_000);
		await tick();
		expect(isOpen()).toBe(true);
	});

	it('closes with its close button and gives the focus to the "?" button', async () => {
		localStorage.setItem(KEY, '1');
		open();
		await fireEvent.click(toggle());
		const closeButton = screen.getByRole('button', { name: 'Close help' });
		closeButton.focus();
		await fireEvent.click(closeButton);
		expect(isOpen()).toBe(false);
		expect(toggle().getAttribute('aria-expanded')).toBe('false');
		expect(document.activeElement).toBe(toggle());
	});

	it('closes with Escape in the box, without passing it on to the page', async () => {
		localStorage.setItem(KEY, '1');
		open();
		await fireEvent.click(toggle());
		const pageEscape = vi.fn();
		window.addEventListener('keydown', pageEscape);
		try {
			const closeButton = screen.getByRole('button', { name: 'Close help' });
			closeButton.focus();
			await fireEvent.keyDown(closeButton, { key: 'Escape' });
			expect(isOpen()).toBe(false);
			expect(document.activeElement).toBe(toggle());
			expect(pageEscape).not.toHaveBeenCalled();
		} finally {
			window.removeEventListener('keydown', pageEscape);
		}
	});

	it('closes with Escape elsewhere on the page (also the first visit box)', async () => {
		open();
		await tick();
		expect(isOpen()).toBe(true);
		await fireEvent.keyDown(document.body, { key: 'Escape' });
		expect(isOpen()).toBe(false);
		vi.advanceTimersByTime(20_000);
		await tick();
		expect(isOpen()).toBe(false);
	});

	it('stops listening to the graph when it is gone', async () => {
		open();
		await tick();
		const remove = vi.spyOn(graph, 'removeEventListener');
		cleanup();
		expect(remove.mock.calls.map((c) => c[0]).sort()).toEqual([
			'click',
			'mousedown',
			'pointerdown',
			'touchstart',
			'wheel'
		]);
	});
});
