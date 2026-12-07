import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/svelte';
import type { S3ObjectProperty } from '$lib/types';

// F5.1 review finding 3: the S3 property's Upload button is enabled only when a file is chosen.

vi.mock('$apis/sindit-backend/kg', () => ({ deleteNode: vi.fn(), updateNode: vi.fn() }));

import DisplayS3Property from '$lib/components/display-s3-property.svelte';

const property: S3ObjectProperty = {
	id: 'urn:sindit:s3:report',
	nodeType: 'S3ObjectProperty',
	propertyName: 'Report',
	description: '',
	bucket: 'b',
	key: 'k',
	urlMode: 'upload',
	propertyValue: 'http://s3.test/put-url'
};

// jsdom can't build a FileList; the component reads it through `item`
function fileList(files: File[]): FileList {
	const list = {
		length: files.length,
		item: (i: number) => files[i] ?? null
	} as unknown as FileList;
	files.forEach((file, i) => Object.assign(list, { [i]: file }));
	return list;
}

async function chooseFiles(container: HTMLElement, files: File[]) {
	const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
	Object.defineProperty(input, 'files', { value: fileList(files), configurable: true });
	await fireEvent.change(input);
}

afterEach(() => cleanup());

describe('S3 property upload', () => {
	it('keeps Upload disabled when the file choice is empty', async () => {
		const { container, getByRole } = render(DisplayS3Property, { props: { property } });
		await waitFor(() => expect(container.querySelector('input[type="file"]')).not.toBeNull());

		await chooseFiles(container, []);

		expect((getByRole('button', { name: 'Upload' }) as HTMLButtonElement).disabled).toBe(true);
	});

	it('enables Upload once a file is chosen', async () => {
		const { container, getByRole } = render(DisplayS3Property, { props: { property } });
		await waitFor(() => expect(container.querySelector('input[type="file"]')).not.toBeNull());

		await chooseFiles(container, [new File(['x'], 'report.txt', { type: 'text/plain' })]);

		expect((getByRole('button', { name: 'Upload' }) as HTMLButtonElement).disabled).toBe(false);
	});
});
