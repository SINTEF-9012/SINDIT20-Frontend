import { describe, it, beforeEach, expect } from 'vitest';
import { render } from '@testing-library/svelte';
import Layout from '../../routes/+layout.svelte';

describe('Node component', () => {
	beforeEach(() => {
		render(Layout);
	});

	//TODO: implement tests for Node component
	it('notest', () => {
		expect(true).toBe(true);
	});
});
