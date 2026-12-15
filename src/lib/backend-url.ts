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
