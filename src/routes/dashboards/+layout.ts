import { requirePrototypes } from '$lib/prototypes';

// A prototype: only served with PUBLIC_ENABLE_PROTOTYPES=true
export const load = () => {
	requirePrototypes();
};
