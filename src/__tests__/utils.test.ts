import { env } from '$env/dynamic/public';
import { it, expect } from 'vitest';
import {
	getBackendUri,
	getNodeIdFromBackendUri,
	getNodeClassTypeFromBackendClassUri,
	getWorkspaceDictFromUri
} from '$lib/utils';

const API_BASE_URI = env.PUBLIC_SINDIT_BACKEND_API_BASE_URI;

it('getBackendUri', () => {
	const id = 'test';
	const uri = getBackendUri(id);

	expect(uri).toBe(`${API_BASE_URI}${id}`);
});

it('getNodeIdFromBackendUri', () => {
	const id = 'test';
	const uri = `${API_BASE_URI}${id}`;
	const nodeId = getNodeIdFromBackendUri(uri);

	expect(nodeId).toBe(id);
});

it('getNodeClassTypeFromBackendClassUri', () => {
	const test_class = 'test_class';
	const class_uri = `test#${test_class}`;
	const result = getNodeClassTypeFromBackendClassUri(class_uri);

	expect(result).toBe(test_class);
});

it('getWorkspaceDictFromUri', () => {
	const workspace = 'workspace';
	const workspaceUri = `test#${workspace}`;
	const result = getWorkspaceDictFromUri(workspaceUri);

	expect(result).toEqual({
		name: workspace,
		uri: workspaceUri
	});
});

it('gets the backend settings from the test setup, without a .env (F5.3)', () => {
	expect(env.PUBLIC_SINDIT_BACKEND_API).toBe('http://localhost:9017');
	expect(API_BASE_URI).toBe('http://');
	expect(process.env.PUBLIC_SINDIT_BACKEND_API_BASE_URI).toBe(API_BASE_URI);
});
