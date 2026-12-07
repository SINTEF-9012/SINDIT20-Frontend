import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { selectedNodeId } from '$lib/stores';
import type { AbstractAsset } from '$lib/types';

// F5.1 review finding 1: an asset the backend returns without `assetProperties` opens the node
// drawer with no properties instead of throwing.

vi.mock('$apis/sindit-backend/kg', () => ({ createAbstractNode: vi.fn() }));

import InfoDrawerNodeHarness from './harness/InfoDrawerNodeHarness.svelte';

afterEach(() => {
	cleanup();
	selectedNodeId.set('');
});

describe('node drawer', () => {
	it('opens for an asset without assetProperties', () => {
		const asset: AbstractAsset = {
			id: 'asset-without-properties',
			nodeName: 'Pump',
			description: '',
			position: { x: 0, y: 0 },
			nodeType: 'AbstractAsset'
		};
		selectedNodeId.set(asset.id);

		const { getByDisplayValue, queryByText } = render(InfoDrawerNodeHarness, {
			props: {
				onStates: ({ nodesState }) => nodesState.addVisualizableNode(asset)
			}
		});

		expect(getByDisplayValue('asset-without-properties')).toBeTruthy();
		expect(queryByText('Streaming Properties')).toBeNull();
	});
});
