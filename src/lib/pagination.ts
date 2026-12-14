/**
 * Pagination utilities for handling paginated API responses
 */

import { AuthError, SignInChangedError, StaleResponseError } from '$lib/errors';

export interface PaginationOptions {
	depth?: number;
	skip?: number;
	limit?: number;
}

export interface PaginationState {
	currentPage: number;
	pageSize: number;
	totalItems: number | null;
	hasMore: boolean;
	isLoading: boolean;
}

/**
 * Fetch all items by repeatedly calling a paginated API endpoint
 * until a page comes back empty.
 *
 * The backend pages the stored URIs and may return fewer items than asked for while more
 * follow (a node it can't load is left out), so a short page is not the end, and the next
 * page starts a full page size further on, not after the items received (X-04). The list
 * routes give no total, so the end is an empty page.
 *
 * The knowledge-graph lists backend B3.10 fills (`kg/nodes`, `kg/nodes_by_type`,
 * `kg/relationship`) return full pages until the last, so with `shortPageEnds` a short page
 * also ends the list: one request when the list fits in a page (F8.6, decision 26). Only with a
 * backend that has B3.10; any other list keeps the empty-page end.
 *
 * @param fetchFn - Function that fetches a page of items
 * @param depth - Depth parameter for queries
 * @param pageSize - Number of items per page (default: 100)
 * @param options - `shortPageEnds`: a page shorter than `pageSize` is the last
 * @returns Array of all items
 */
export async function fetchAllPages<T>(
	fetchFn: (depth: number, skip: number, limit: number) => Promise<T[]>,
	depth: number = 1,
	pageSize: number = 100,
	options: { shortPageEnds?: boolean } = {}
): Promise<T[]> {
	const allItems: T[] = [];
	let skip = 0;
	let hasMore = true;

	while (hasMore) {
		const items = await fetchFn(depth, skip, pageSize);

		if (items.length === 0) {
			hasMore = false;
		} else {
			allItems.push(...items);
			skip += pageSize;
			if (options.shortPageEnds && items.length < pageSize) hasMore = false;
		}
	}

	return allItems;
}

/**
 * Create a pagination controller for managing paginated data fetching
 */
export class PaginationController<T> {
	private items: T[] = [];
	private currentPage: number = 0;
	private pageSize: number;
	private depth: number;
	private hasMore: boolean = true;
	private isLoading: boolean = false;
	private fetchFn: (depth: number, skip: number, limit: number) => Promise<T[]>;

	constructor(
		fetchFn: (depth: number, skip: number, limit: number) => Promise<T[]>,
		options: { pageSize?: number; depth?: number } = {}
	) {
		this.fetchFn = fetchFn;
		this.pageSize = options.pageSize ?? 20;
		this.depth = options.depth ?? 1;
	}

	/**
	 * Load the next page of items
	 */
	async loadNextPage(): Promise<T[]> {
		if (this.isLoading || !this.hasMore) {
			return [];
		}

		this.isLoading = true;
		try {
			const skip = this.currentPage * this.pageSize;
			const newItems = await this.fetchFn(this.depth, skip, this.pageSize);

			// Only an empty page ends the list: a short one may come before more (X-04)
			if (newItems.length === 0) {
				this.hasMore = false;
			}

			this.items.push(...newItems);
			this.currentPage++;

			return newItems;
		} finally {
			this.isLoading = false;
		}
	}

	/**
	 * Load all remaining pages
	 */
	async loadAll(): Promise<T[]> {
		while (this.hasMore && !this.isLoading) {
			await this.loadNextPage();
		}
		return this.items;
	}

	/**
	 * Reset pagination to initial state
	 */
	reset(): void {
		this.items = [];
		this.currentPage = 0;
		this.hasMore = true;
		this.isLoading = false;
	}

	/**
	 * Get all currently loaded items
	 */
	getItems(): T[] {
		return this.items;
	}

	/**
	 * Get pagination state
	 */
	getState(): PaginationState {
		return {
			currentPage: this.currentPage,
			pageSize: this.pageSize,
			totalItems: this.items.length,
			hasMore: this.hasMore,
			isLoading: this.isLoading
		};
	}
}

/**
 * Fetch items with retry logic for handling transient failures
 */
export async function fetchWithRetry<T>(
	fetchFn: () => Promise<T>,
	maxRetries: number = 3,
	delayMs: number = 1000
): Promise<T> {
	let lastError: Error | null = null;

	for (let attempt = 0; attempt < maxRetries; attempt++) {
		try {
			return await fetchFn();
		} catch (error) {
			lastError = error instanceof Error ? error : new Error(String(error));

			// Don't retry on authentication errors, nor a request whose sign-in or workspace ended,
			// nor one the proxy refused for another sign-in than the tab's (F11.1)
			if (
				error instanceof AuthError ||
				error instanceof StaleResponseError ||
				error instanceof SignInChangedError
			) {
				throw lastError;
			}

			// Wait before retrying (exponential backoff)
			if (attempt < maxRetries - 1) {
				await new Promise((resolve) => setTimeout(resolve, delayMs * Math.pow(2, attempt)));
			}
		}
	}

	throw lastError || new Error('Failed after retries');
}
