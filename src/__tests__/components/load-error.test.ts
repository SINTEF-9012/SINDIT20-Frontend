import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import LoadError from '$lib/components/load-error.svelte';

// The failure's sentence and its reason are read as two sentences, with one space between (F9.5)

afterEach(() => cleanup());

describe('LoadError', () => {
	it('puts one space between the message and the reason', () => {
		const { getByRole } = render(LoadError, {
			props: {
				message: 'The vault secrets could not be loaded.',
				reason: 'The service is unavailable. Try again later.'
			}
		});
		expect(getByRole('alert').querySelector('p')?.textContent).toBe(
			'The vault secrets could not be loaded. The service is unavailable. Try again later.'
		);
	});

	it('shows only the message without a reason', () => {
		const { getByRole } = render(LoadError, {
			props: { message: 'The vault secrets could not be loaded.' }
		});
		expect(getByRole('alert').querySelector('p')?.textContent).toBe(
			'The vault secrets could not be loaded.'
		);
	});
});
