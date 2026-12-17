// The pages that show the data of the account signed in: the header shows their tabs only then,
// and signed out the root layout shows a hint to sign in instead of them, so they send no
// request the proxy would refuse (F14.8).
export const SIGN_IN_PAGES = ['/workspaces', '/connections', '/canvas', '/dataspaces', '/vault'];

/** Whether the page of route `routeId` (SvelteKit's route id) needs a sign-in, also the pages below it. */
export function needsSignIn(routeId: string | null | undefined): boolean {
	if (!routeId) return false;
	return SIGN_IN_PAGES.some((page) => routeId === page || routeId.startsWith(`${page}/`));
}
