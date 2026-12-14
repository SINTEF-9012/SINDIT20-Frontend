import type { DataspaceManagement } from '$lib/types';
import { writable, get } from 'svelte/store';
import { getContext, setContext } from 'svelte';
import { getToastState } from '$lib/components/states/toast-state.svelte';
import { currentScope, isCurrentScope, throwIfStale } from '$lib/session-state';
import { isStaleResponse } from '$lib/errors';
import {
	getAllDataspaces as getAllDataspacesQuery,
	createDataspaceManagement as createDataspaceManagementQuery,
	testDataspaceConnection as testDataspaceConnectionQuery,
	syncDataspace as syncDataspaceQuery,
	deleteDataspaceManagement as deleteDataspaceManagementQuery,
	unpublishFromDataspace as unpublishFromDataspaceQuery,
	publishToDataspace as publishToDataspaceQuery,
	type DataspacePushResult
} from '$apis/sindit-backend/dataspace';

/** A push's counts, and each node whose offer is not as listed with its reason, if given. */
export type DataspacePush = Omit<DataspacePushResult, 'failed'> & {
	failed: Map<string, string | undefined>;
};

const DATASPACES_STATE_KEY = Symbol('dataspaces');

export class DataspacesState {
	dataspaces = writable<DataspaceManagement[]>([]);
	private toastState: ReturnType<typeof getToastState>;

	constructor() {
		this.toastState = getToastState();
	}

	destroy() {
		this.dataspaces.set([]);
	}

	getDataspace(id: string): DataspaceManagement | undefined {
		return get(this.dataspaces).find((d) => d.id === id);
	}

	getAllDataspaces(): DataspaceManagement[] {
		return get(this.dataspaces);
	}

	addDataspace(dataspace: DataspaceManagement) {
		this.dataspaces.update((list) => [...list, dataspace]);
	}

	updateDataspace(updated: DataspaceManagement) {
		this.dataspaces.update((list) => list.map((d) => (d.id === updated.id ? updated : d)));
	}

	deleteDataspace(id: string) {
		this.dataspaces.update((list) => list.filter((d) => d.id !== id));
	}

	async updateDataspacesFromBackend() {
		try {
			const scope = currentScope();
			const backendNodes = await getAllDataspacesQuery();
			// Signed out or switched workspace meanwhile: the list belongs to the earlier one
			if (!isCurrentScope(scope)) return;
			this.dataspaces.set(
				backendNodes.map((node: StoredDataspace) => toDataspace(node, node.uri ?? node.id))
			);
		} catch (err) {
			if (!isStaleResponse(err)) console.error('Failed to load dataspaces from backend:', err);
			throw err;
		}
	}

	// The mutations below change the list only in the session scope they started in; an
	// answer from an earlier one rejects with StaleResponseError (FE-05)
	/**
	 * Tests the connection; the backend answers 200 also for a failed test, so the answer's
	 * `healthy` is the result (FE-16). Returns it, with the backend's reason for a failure.
	 */
	async testConnection(id: string): Promise<{ healthy: boolean; reason?: string }> {
		const scope = currentScope();
		const result = await testDataspaceConnectionQuery(id);
		throwIfStale(scope, 'dataspace test');
		const healthy = result?.healthy === true;
		const reason = typeof result?.reason === 'string' && result.reason ? result.reason : undefined;
		const current = this.getDataspace(id);
		if (current) this.updateDataspace({ ...current, isActive: healthy });
		return { healthy, reason };
	}

	/**
	 * Pushes the dataspace's published nodes to its connector again (backend `sync`, FE-51):
	 * offers them anew and removes offers the dataspace no longer lists. Returns the counts,
	 * and in `failed` each node whose offer is not as listed with the backend's reason
	 * (undefined: none given; backend d8c501f, F12.1; empty when the answer has no `failed`),
	 * or undefined when the answer doesn't give the counts.
	 */
	async push(id: string): Promise<DataspacePush | undefined> {
		const scope = currentScope();
		const result = await syncDataspaceQuery(id);
		throwIfStale(scope, 'dataspace push');
		const counts = ['local', 'remote', 'published', 'removed'] as const;
		const answer = result as Partial<Record<string, unknown>> | null | undefined;
		if (!counts.every((k) => Number.isInteger(answer?.[k]))) return undefined;
		const failedAnswer = failedObject(result.failed);
		const failed = new Map(
			Object.keys(failedAnswer ?? {}).map((uri) => [uri, reasonOf(failedAnswer!, uri)])
		);
		const { local, remote, published, removed } = result;
		return { local, remote, published, removed, failed };
	}

	async delete(id: string) {
		const scope = currentScope();
		await deleteDataspaceManagementQuery(id);
		throwIfStale(scope, 'dataspace delete');
		this.deleteDataspace(id);
	}

	/**
	 * Unpublishes an asset. The backend drops it from the dataspace's list whatever the
	 * connector did and names the assets the connector deleted (FE-16), and since d8c501f the
	 * reason for each other one (`failed`, F12.1). Returns the URIs asked for (the asset and the
	 * answer's `requested`) not named as unpublished (none when the unpublish succeeded), their
	 * `reasons` (undefined when the answer has no `failed`, as 2.2.0's), and those whose offer
	 * partners may still see (`stillOffered`: all of them without reasons; with reasons, all
	 * but `agreements kept` and `not published`). Those asked for whose offer is gone leave the
	 * list shown; the others stay until the list is loaded again.
	 */
	async unpublishAsset(
		dataspaceId: string,
		assetUri: string
	): Promise<{
		notUnpublished: string[];
		reasons: Map<string, string> | undefined;
		stillOffered: string[];
	}> {
		const scope = currentScope();
		const result = await unpublishFromDataspaceQuery(dataspaceId, [assetUri]);
		throwIfStale(scope, 'dataspace unpublish');
		const confirmed = new Set(uriList(result?.unpublished));
		const asked = [...new Set([assetUri, ...uriList(result?.requested)])];
		const notUnpublished = asked.filter((u) => !confirmed.has(u));
		const reasons = failedObject(result?.failed)
			? failureReasons(result.failed, notUnpublished)
			: undefined;
		const stillOffered = notUnpublished.filter((u) => !OFFER_GONE.has(reasons?.get(u) ?? ''));
		// Those asked for whose offer is gone leave the list shown
		const offered = new Set(stillOffered);
		const removed = new Set(asked.filter((u) => !offered.has(u)));
		const current = this.getDataspace(dataspaceId);
		if (current && removed.size > 0) {
			const updated: DataspaceManagement = {
				...current,
				dataspaceAssets: (current.dataspaceAssets ?? []).filter((a) => !removed.has(a.uri ?? a))
			};
			this.updateDataspace(updated);
		}
		return { notUnpublished, reasons, stillOffered };
	}

	/**
	 * Publishes assets. The backend names those the connector confirmed publishing (FE-16):
	 * only these are added to the list shown; the others are returned as `notPublished`, and
	 * the backend's reason for each, when it gives one, in `reasons` (its `failed`, F8.7).
	 */
	async publishAssets(
		dataspaceId: string,
		nodeUris: string[]
	): Promise<{ published: string[]; notPublished: string[]; reasons: Map<string, string> }> {
		const scope = currentScope();
		const result = await publishToDataspaceQuery(dataspaceId, nodeUris);
		throwIfStale(scope, 'dataspace publish');
		const confirmed = new Set(uriList(result?.published));
		const published = nodeUris.filter((u) => confirmed.has(u));
		const notPublished = nodeUris.filter((u) => !confirmed.has(u));
		const reasons = failureReasons(result?.failed, notPublished);
		const current = this.getDataspace(dataspaceId);
		if (current && published.length > 0) {
			const existingUris = new Set((current.dataspaceAssets ?? []).map((a) => a.uri ?? a));
			const newAssets = [
				...(current.dataspaceAssets ?? []),
				...published.filter((u) => !existingUris.has(u)).map((u) => ({ uri: u }))
			];
			const updated: DataspaceManagement = { ...current, dataspaceAssets: newAssets };
			this.updateDataspace(updated);
		}
		return { published, notPublished, reasons };
	}

	/**
	 * Creates or updates a dataspace (the backend saves both through one endpoint). Its answer
	 * says only whether the node was saved (FE-52): `result` not true is a failure. The list
	 * is then read again, so it shows the node as stored, with the values the server set
	 * (`isActive`); if that read fails, the fields sent are shown (over the entry already
	 * listed, whose server-kept fields stay). Returns the node shown. Only an edit passes
	 * `overwrite`: a new dataspace under a URI the workspace holds is refused (NodeExistsError).
	 */
	async create(
		node: Partial<DataspaceManagement> & { uri?: string },
		overwrite: boolean = false
	): Promise<DataspaceManagement | undefined> {
		const scope = currentScope();
		const answer = await createDataspaceManagementQuery(node, overwrite);
		throwIfStale(scope, 'dataspace create');
		if (answer?.result !== true) throw new Error('The backend did not save the dataspace.');
		let reloaded = true;
		try {
			await this.updateDataspacesFromBackend();
		} catch (err) {
			if (isStaleResponse(err)) throw err;
			reloaded = false;
		}
		throwIfStale(scope, 'dataspace create');
		const id = node.uri;
		if (!id) return undefined;
		const listed = this.getDataspace(id);
		if (reloaded) return listed;
		const sent = toDataspace(node, id);
		if (!listed) {
			this.addDataspace(sent);
			return sent;
		}
		// The backend keeps these itself (the workspace is always the caller's)
		const shown: DataspaceManagement = {
			...sent,
			isActive: listed.isActive,
			sinditWorkspaceUri: listed.sinditWorkspaceUri,
			dataspaceAssets: listed.dataspaceAssets
		};
		this.updateDataspace(shown);
		return shown;
	}
}

/** A dataspace node as the backend lists it (any field may be missing). */
type StoredDataspace = Partial<DataspaceManagement> & { uri?: string };

/** A dataspace as the list shows it, from a backend node (or the fields sent to create one). */
function toDataspace(node: StoredDataspace, id: string | undefined): DataspaceManagement {
	return {
		id: id ?? crypto.randomUUID(),
		nodeType: 'DataspaceManagement',
		label: node.label ?? '',
		endpoint: node.endpoint ?? '',
		dataspaceDescription: node.dataspaceDescription ?? '',
		authenticationType: node.authenticationType ?? '',
		authenticationKeyPath: node.authenticationKeyPath ?? '',
		isActive: node.isActive ?? false,
		sinditApiBaseUrl: node.sinditApiBaseUrl ?? '',
		sinditWorkspaceUri: node.sinditWorkspaceUri ?? '',
		sinditCallbackKeyPath: node.sinditCallbackKeyPath ?? '',
		dataspaceAssets: node.dataspaceAssets ?? []
	};
}

/** The strings of a URI list in a backend answer (none if it isn't a list). */
function uriList(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((u): u is string => typeof u === 'string') : [];
}

/** An unpublish reason after which the connector offers the asset no more (F12.1). */
const OFFER_GONE = new Set(['agreements kept', 'not published']);

/** An answer's `failed` (URI -> reason), if it is an object. */
function failedObject(failed: unknown): Record<string, unknown> | undefined {
	return failed && typeof failed === 'object' && !Array.isArray(failed)
		? (failed as Record<string, unknown>)
		: undefined;
}

/** The reason `failed` gives for `uri`: a text that isn't blank, trimmed; else undefined. */
function reasonOf(failed: Record<string, unknown>, uri: string): string | undefined {
	if (!Object.hasOwn(failed, uri)) return undefined;
	const reason: unknown = failed[uri];
	return typeof reason === 'string' && reason.trim() ? reason.trim() : undefined;
}

/**
 * The reasons an answer's `failed` (URI -> reason) gives for the URIs not done: the text ones
 * that aren't blank, trimmed; anything else (not an object, other URIs) is left out.
 */
function failureReasons(failed: unknown, uris: string[]): Map<string, string> {
	const reasons = new Map<string, string>();
	const answer = failedObject(failed);
	if (!answer) return reasons;
	for (const uri of uris) {
		const reason = reasonOf(answer, uri);
		if (reason) reasons.set(uri, reason);
	}
	return reasons;
}

export function getDataspacesState(): DataspacesState {
	return getContext<DataspacesState>(DATASPACES_STATE_KEY);
}

export function setDataspacesState(): DataspacesState {
	const state = new DataspacesState();
	setContext(DATASPACES_STATE_KEY, state);
	return state;
}
