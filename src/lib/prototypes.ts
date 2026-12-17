import { error } from '@sveltejs/kit';
import { env } from '$env/dynamic/public';

/**
 * Whether the unfinished prototype page (/dashboards) is served and linked.
 * Off unless `PUBLIC_ENABLE_PROTOTYPES` is `true` (decision 14).
 */
export function prototypesEnabled(): boolean {
	return env.PUBLIC_ENABLE_PROTOTYPES === 'true';
}

/** Throws a 404 for a prototype route while the prototypes are off. */
export function requirePrototypes(): void {
	if (!prototypesEnabled()) error(404, 'Not found');
}
