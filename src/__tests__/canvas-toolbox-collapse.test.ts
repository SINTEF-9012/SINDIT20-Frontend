import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import ToolboxHarness from './harness/ToolboxHarness.svelte';

// F18.12: below 600 px the expanded tools lie over the canvas and its toolbar, so they carry
// their own button to collapse them; beside the canvas they have none.

afterEach(() => cleanup());

describe('the canvas tools collapse button (F18.12)', () => {
	it('collapses the tools lying over the canvas', async () => {
		const onCollapse = vi.fn();
		const { getByTitle } = render(ToolboxHarness, { props: { onCollapse } });

		await fireEvent.click(getByTitle('Collapse Tools'));

		expect(onCollapse).toHaveBeenCalledOnce();
	});

	it('has no button beside the canvas', () => {
		const { queryByTitle } = render(ToolboxHarness);

		expect(queryByTitle('Collapse Tools')).toBeNull();
	});
});
