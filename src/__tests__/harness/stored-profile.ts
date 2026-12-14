// The profile entry a sign-in stores (`sindit_auth_user`): the profile with the proxy's sign-in id
// and the sign-in marker it was stored with (F10.2b, F10.5). An entry without either was stored
// before them and counts as signed out (F11.5). Both values are made up.
export const STORED_SIGN_IN = '00000000-0000-4000-8000-00000000f115';
export const STORED_MARKER = 'stored-sign-in-marker';

export function storedProfile(
	profile: Record<string, unknown>,
	{ signIn = STORED_SIGN_IN, marker = STORED_MARKER }: { signIn?: string; marker?: string } = {}
): string {
	return JSON.stringify({ ...profile, signIn, marker });
}
