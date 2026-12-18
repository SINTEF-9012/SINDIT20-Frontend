import { describe, it, expect } from 'vitest';
import { render, waitFor } from '@testing-library/svelte';
import LayoutConfirmHarness from './harness/LayoutConfirmHarness.svelte';

// Confirmation dialogs are readable in light and dark mode (F17.5): Skeleton's dialog inherits
// the theme's font colours, which are swapped in src/theme.ts (light text in light mode, dark
// text in dark mode), so the root layout gives the dialog its own text colour for each mode.
// The contrast itself is measured in a browser (headless check on the built server).

describe('confirmation dialog of the root layout', () => {
	it('sets its own text colour for light and dark mode', async () => {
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
		// Dark text on the light dialog, light text on the dark one (surface-100 / surface-800)
		expect(dialog.classList).toContain('bg-surface-100-800-token');
		expect(dialog.classList).toContain('text-surface-900');
		expect(dialog.classList).toContain('dark:text-surface-50');
	});
});
