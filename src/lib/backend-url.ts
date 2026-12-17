import { env } from '$env/dynamic/public';

/**
 * The backend's URL as people and other services outside this frontend reach it: the About
 * page's link and the dataspace form's default "SINDIT API Base URL" (an EDC connector calls
 * it). `PUBLIC_SINDIT_BACKEND_PUBLIC_URL` when set; otherwise `PUBLIC_SINDIT_BACKEND_API`, the
 * URL this frontend's server calls, which in Docker is an internal name such as
 * `http://sindit:9017` that nobody outside reaches.
 */
export function publicBackendUrl(): string {
	return (
		env.PUBLIC_SINDIT_BACKEND_PUBLIC_URL?.trim() || env.PUBLIC_SINDIT_BACKEND_API?.trim() || ''
	);
}

/**
 * Whether `publicBackendUrl()` is one a browser can open: only when
 * `PUBLIC_SINDIT_BACKEND_PUBLIC_URL` is set. `PUBLIC_SINDIT_BACKEND_API` may be an internal name
 * (`http://sindit:9017` in the backend's Compose setup), so the About page shows it as text, not
 * as a link (F14.5).
 */
export function backendUrlIsPublic(): boolean {
	return Boolean(env.PUBLIC_SINDIT_BACKEND_PUBLIC_URL?.trim());
}
