import { needsSignIn } from '$lib/sign-in-pages';
import type { LayoutLoad } from './$types';

// Whether the page needs a sign-in, by its route (not the URL's spelling). The root layout gets it
// with the navigation, together with the page, so signed out it shows the hint before the page is
// created; the `page` store would tell it only after the page had mounted (F14.8).
export const load: LayoutLoad = ({ route }) => ({ signInRequired: needsSignIn(route.id) });
