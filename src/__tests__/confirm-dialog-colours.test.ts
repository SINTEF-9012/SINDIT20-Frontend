import { describe, it, expect } from 'vitest';
import { render, waitFor } from '@testing-library/svelte';
import LayoutConfirmHarness from './harness/LayoutConfirmHarness.svelte';

// Confirmation dialogs are readable in light and dark mode (F17.5): Skeleton's dialog inherits
// the theme's text colours, which are checked against its backgrounds (surface-100 in light mode,
// surface-800 in dark mode) in theme-font-colours.test.ts since the theme has them the right way
// round (F17.8). The contrast itself is measured in a browser (headless check on the built server).

describe('confirmation dialog of the root layout', () => {
	it("takes the theme's text colours on its surface background", async () => {
		const { container } = render(LayoutConfirmHarness, {
			props: { title: 'Delete secret?', message: 'Delete the secret at "mqtt/broker"?' }
		});
		const doc = container.ownerDocument;
		const dialog = await waitFor(() => {
			const el = doc.querySelector<HTMLElement>('[data-testid="modal"]');
			expect(el).not.toBeNull();
			return el!;
		});
		expect(dialog.querySelector('.modal-header')?.textContent).toBe('Delete secret?');
		expect(dialog.querySelector('.modal-body')?.textContent).toBe(
			'Delete the secret at "mqtt/broker"?'
		);
		// The surface backgrounds the theme's text colours are checked against, and not F17.5's own
		// text colours (text-surface-900, dark:text-surface-50)
		expect(dialog.classList).toContain('bg-surface-100-800-token');
		expect(Array.from(dialog.classList).filter((c) => /(^|:)text-surface-/.test(c))).toEqual([]);
	});
});
