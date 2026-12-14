import type { Link, Relationship } from '$lib/types';
import { getContext, setContext } from 'svelte';
import { getToastState } from '$lib/components/states/toast-state.svelte';
import { writable, get } from 'svelte/store';

export class Links {
	links = writable<Link[]>([]);
	relationships = writable<Relationship[]>([]);
	private toastState: ReturnType<typeof getToastState>;

	constructor() {
		this.toastState = getToastState();
	}

	destroy() {
		// this.deleteAllLinks();
		this.links.set([]);
		this.relationships.set([]);
	}

	// Get a link by id
	getLink(id: string) {
		const links = get(this.links);
		return links.find((link) => link.id === id);
	}

	// Update a link by id
	updateLink(id: string, updatedLink: Link) {
		const links = get(this.links);
		const linkId = links.findIndex((link) => link.id === id);
		updatedLink.id = id;
		this.links.update((links) => [
			...links.slice(0, linkId),
			updatedLink,
			...links.slice(linkId + 1)
		]);
		this.toastState.add('Link updated', `Link "${id}" updated`, 'info');
	}

	// Delete a link by index
	deleteLink(id: string) {
		const links = get(this.links);
		if (!links.find((link) => link.id === id)) {
			this.toastState.add('Link not found', `Link "${id}" not found`, 'error');
			return;
		} else {
			this.links.update((links) => [...links.filter((link) => link.id !== id)]);
			this.toastState.add('Link deleted', `Link "${id}" has been deleted`, 'info');
		}
	}

	// Get all links
	getAllLinks() {
		return this.links;
	}

	// Set relationships from backend
	setRelationships(relationships: Relationship[]) {
		this.relationships.set(relationships);
	}

	// Add a single relationship to the store
	addRelationship(relationship: Relationship) {
		this.relationships.update((rels) => [...rels, relationship]);
	}

	// Get all relationships
	getAllRelationships() {
		return this.relationships;
	}
}

// Unique key to store the state in the Svelte context
const LINKS_KEY = Symbol('LINKS');

export function setLinksState() {
	const linkState = new Links();
	setContext(LINKS_KEY, linkState);
	return linkState;
}

export function getLinksState() {
	return getContext<ReturnType<typeof setLinksState>>(LINKS_KEY);
}
