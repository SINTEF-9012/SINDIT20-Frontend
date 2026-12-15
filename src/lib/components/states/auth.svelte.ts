import { get, writable } from 'svelte/store';
import { setContext, getContext } from 'svelte';
import { getToastState } from '$lib/components/states/toast-state.svelte';
import { browser } from '$app/environment';
import { restoreLogin, startLogin } from '$lib/session-state';
import { SIGN_IN_HEADER } from '$lib/errors';
import { provideTabSignIn } from '$lib/tab-sign-in';
import {
	clearStoredPins,
	ensurePinsSignIn,
	startPinsSignIn,
	storedPinsSignIn
} from '$lib/utils/canvas-pins';

// Profile data only. The access token stays in the proxy's HTTP-only cookie and
// is never kept in the page (FE-07).
export interface AuthUser {
	username: string;
	email?: string;
	full_name?: string;
}

const STORAGE_KEY = 'sindit_auth_user';

// Keep only the profile fields, so nothing else (such as a token saved by an
// earlier version) is restored or written back.
function toProfile(value: unknown): AuthUser | null {
	if (!value || typeof value !== 'object') return null;
	const { username, email, full_name } = value as Record<string, unknown>;
	if (typeof username !== 'string' || !username) return null;
	const user: AuthUser = { username };
	if (typeof email === 'string' && email) user.email = email;
	if (typeof full_name === 'string' && full_name) user.full_name = full_name;
	return user;
}

// The proxy's id of a sign-in (a UUID, `session_id`); anything else counts as none
const SIGN_IN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function signInIdOf(value: unknown): string | null {
	return typeof value === 'string' && SIGN_IN_ID.test(value) ? value : null;
}

// The stored entry: the profile and the id of the proxy sign-in it belongs to, written in one
// step, so a tab never restores a profile with another sign-in's id (F10.2b), and the sign-in
// marker written with it, so a restored tab can tell whether a sign-in has started since (F10.5)
function storedEntry(user: AuthUser, signIn: string | null, marker: string | null): string {
	if (!signIn) return JSON.stringify(user);
	return JSON.stringify(marker ? { ...user, signIn, marker } : { ...user, signIn });
}

function markerOf(value: unknown): string | null {
	return typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : null;
}

interface StoredEntry {
	user: AuthUser;
	signIn: string;
	marker: string;
}

/**
 * A stored profile entry with the proxy's sign-in id and the sign-in marker, or null. An entry
 * stored before sign-in ids (F10.2b) or markers (F10.5) lacks one of them and counts as signed out
 * (F11.5, owner decision 2026-12-14): its session can't be checked against the proxy's.
 */
function parseEntry(saved: string | null): StoredEntry | null {
	if (!saved) return null;
	try {
		const value = JSON.parse(saved);
		const user = toProfile(value);
		const signIn = signInIdOf(value?.signIn);
		const marker = markerOf(value?.marker);
		return user && signIn && marker ? { user, signIn, marker } : null;
	} catch {
		return null;
	}
}

// A stored entry that holds a profile but isn't complete (stored before sign-in ids or markers):
// the proxy's sign-in id it names, if any; null for no profile at all
function olderEntry(saved: string): { signIn: string | null } | null {
	try {
		const value = JSON.parse(saved);
		return toProfile(value) ? { signIn: signInIdOf(value?.signIn) } : null;
	} catch {
		return null;
	}
}

/** The proxy's sign-in id of a stored profile entry, or null for none (or one stored before). */
function entrySignIn(saved: string | null): string | null {
	return parseEntry(saved)?.signIn ?? null;
}

function storedEntrySignIn(): string | null {
	try {
		return entrySignIn(localStorage.getItem(STORAGE_KEY));
	} catch {
		return null;
	}
}

/** The username of the sign-in this browser holds (shared by its tabs), or null. */
export function storedProfileUsername(): string | null {
	try {
		const saved = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY);
		return parseEntry(saved)?.user.username ?? null;
	} catch {
		return null;
	}
}

const STORAGE_REFUSED =
	'This browser could not store the sign-in (its site storage is not writable). Please allow it and sign in again.';

export class AuthState {
	user = writable<AuthUser | null>(null);
	isAuthenticated = writable<boolean>(false);
	loading = writable<boolean>(false);
	error = writable<string | null>(null);
	/** The last sign-in failed because the username or password was refused (not an outage). */
	credentialsRefused = writable<boolean>(false);
	private toastState: ReturnType<typeof getToastState>;
	// Counts successful sign-ins and sign-outs, so a session check that started before
	// one of them does not change the state afterwards.
	private sessionChanges = 0;
	/** The browser sign-in this tab's session belongs to; the canvas stores pins only while it is current */
	pinsSignIn: string | null = null;
	/**
	 * The proxy's id of the sign-in this tab's profile belongs to (from the login answer, or
	 * restored with the profile); vault writes name it and the proxy refuses them for another
	 * sign-in (F10.2b). Kept per tab: another tab's sign-in doesn't change it. Null if not known.
	 */
	signInId: string | null = null;
	// The sign-in id this tab wrote for its last sign-in attempt: a session check doesn't take it
	// for another tab's sign-in (F10.2)
	private attemptedSignIn: string | null = null;
	// A sign-in attempt runs; a session check's 401 meanwhile clears the browser's profile and
	// pins only once the attempt failed (F10.2)
	private signingIn = false;
	private clearAfterAttempt = false;
	// Told when another tab signs in or out (F10.5); a change seen during this tab's own sign-in
	// attempt is checked once the attempt has ended
	private otherSignIn: (() => void) | null = null;
	// The sign-in marker stored with the restored profile (null: no profile restored)
	private profileMarker: string | null = null;
	private checkAfterAttempt = false;
	/**
	 * The page loaded with a profile stored before sign-in ids or markers, which counts as signed
	 * out (F11.5): the layout shows the sign-in dialog and says that a new sign-in is needed.
	 */
	signInAfterUpdate = false;

	constructor() {
		this.toastState = getToastState();
		// Restore the profile from localStorage if available
		if (browser) {
			const savedUser = localStorage.getItem(STORAGE_KEY);
			if (savedUser) {
				const entry = parseEntry(savedUser);
				if (entry) {
					const { user, signIn, marker } = entry;
					const profile = storedEntry(user, signIn, marker);
					if (profile !== savedUser) {
						// Rewrite the entry so a token saved by an earlier version is dropped
						try {
							localStorage.setItem(STORAGE_KEY, profile);
						} catch {
							// Storage not writable: remove the old entry; the profile stays in memory
							localStorage.removeItem(STORAGE_KEY);
						}
					}
					this.user.set(user);
					this.signInId = signIn;
					this.profileMarker = marker;
					this.pinsSignIn = ensurePinsSignIn();
					// No write until a lookup names the active workspace
					restoreLogin();
					// Validate the session cookie before setting authenticated
					this.validateSession();
				} else {
					// A profile stored before sign-in ids or markers counts as signed out (F11.5): it is
					// removed, its proxy session ended, and the page asks to sign in again. Other tabs
					// take its removal for no change. Not JSON or no profile: removed, nothing else.
					const older = olderEntry(savedUser);
					localStorage.removeItem(STORAGE_KEY);
					if (older) {
						this.signInAfterUpdate = true;
						void this.endEarlierSession(older.signIn);
					}
				}
			}
		}
	}

	async signIn(username: string, password: string) {
		this.loading.set(true);
		this.error.set(null);
		this.credentialsRefused.set(false);
		// The new sign-in's marker is written before the login request: the proxy replaces the
		// browser's session cookie with its answer, and other tabs send vault writes only while the
		// marker is the one they started with (F10.2, owner decision 2026-12-14), so it must
		// change before the cookie does. A failed sign-in leaves it changed: other signed-in tabs
		// then refuse vault writes and store no pins until they are reloaded.
		this.attemptedSignIn = browser ? startPinsSignIn() : null;
		this.signingIn = true;
		try {
			// Without a stored marker the profile couldn't be stored either (F11.5): no login is sent
			if (browser && !this.attemptedSignIn) throw new Error(STORAGE_REFUSED);
			// Call backend API for authentication (login endpoint)
			const res = await fetch('/api/proxy?endpoint=login', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ username, password })
			});
			if (!res.ok) {
				const data = await res.json().catch(() => null);
				// Only a 401 means the password was refused; anything else is the service
				this.credentialsRefused.set(res.status === 401);
				throw new Error(
					data?.error ||
						(res.status === 401
							? 'Sign-in failed'
							: 'The sign-in service is not available. Please try again later.')
				);
			}
			// Accept only the proxy's acknowledgement, not any 2xx page
			const data = await res.json().catch(() => null);
			// The proxy's id of this sign-in, needed for vault writes (F10.2b)
			const signInId = signInIdOf(data?.signIn);
			if (data?.success !== true || !signInId) throw new Error('Sign-in failed');
			// A new session exists from here on (a failed attempt changes nothing)
			this.sessionChanges++;
			this.clearAfterAttempt = false;
			// A 401 to a request of an earlier sign-in no longer signs this one out; writes
			// wait until a lookup names the active workspace
			startLogin();
			// The proxy keeps the token in an HTTP-only cookie; the page stores only the profile.
			const user: AuthUser = { username };
			// Fetch full user profile; ignore failures (fields are optional)
			let meRes: Response | null = null;
			try {
				meRes = await fetch('/api/proxy?endpoint=users/me');
			} catch {
				// The email and full name are optional; sign in without them
			}
			const meSignIn = meRes?.ok ? meRes.headers.get(SIGN_IN_HEADER) : null;
			// The profile only with this sign-in's id, so they always come together
			if (meRes?.ok && meSignIn === signInId) {
				try {
					const me = await meRes.json();
					if (me.email) user.email = me.email;
					if (me.full_name) user.full_name = me.full_name;
				} catch {
					// Not a profile: sign in without the optional fields
				}
			}
			// Superseded: the profile was answered for another sign-in, or another tab has started a
			// sign-in (or signed out) since this attempt wrote its marker, which ends this sign-in
			// at the proxy. Checked after the last wait, right before anything is published: nothing
			// of it is stored, so the newer sign-in keeps its marker and profile (F10.2b).
			const overtaken = browser && storedPinsSignIn() !== this.attemptedSignIn;
			if ((meSignIn !== null && meSignIn !== signInId) || overtaken) {
				// The profile lookup still answered for this attempt: the browser's session is this
				// sign-in (its login answer came last), which no tab shows. It ends, and the browser
				// is signed out; the other sign-in's marker stays, so one still on its way can finish
				// (F10.5, owner decision D1 2026-12-14).
				if (overtaken && meSignIn === signInId) {
					await this.signOutBrowser(signInId, true);
					throw new Error(
						'Another sign-in in this browser replaced this one, and the browser was signed out. Please sign in again.'
					);
				}
				throw new Error(
					'Another sign-in in this browser replaced this one. Please reload the page.'
				);
			}
			// A fresh id together with the new profile: a tab loaded before (which restored the
			// earlier profile and took the first id) doesn't take this session for its own. A profile
			// stored without it would count as signed out (F11.5), so the sign-in fails without it.
			const marker = browser ? startPinsSignIn() : null;
			if (browser && !marker) {
				// The proxy has signed in already: that sign-in ends too
				await this.sendLogout(signInId);
				throw new Error(STORAGE_REFUSED);
			}
			this.user.set(user);
			this.signInId = signInId;
			this.isAuthenticated.set(true);
			if (browser) {
				this.pinsSignIn = marker;
				this.profileMarker = marker;
				localStorage.setItem(STORAGE_KEY, storedEntry(user, signInId, marker));
			}
			this.toastState.add('Signed in', `Welcome back, ${user.full_name || username}!`, 'info');
		} catch (err) {
			this.error.set((err as Error).message || 'Sign-in failed');
			this.isAuthenticated.set(false);
			// A session check's 401 during the attempt, and no other tab signed in since
			if (this.clearAfterAttempt && storedPinsSignIn() === this.attemptedSignIn)
				this.clearBrowserSession();
		} finally {
			this.signingIn = false;
			this.clearAfterAttempt = false;
			this.loading.set(false);
			if (this.checkAfterAttempt) {
				this.checkAfterAttempt = false;
				this.checkOtherTabs();
			}
		}
	}

	/**
	 * Calls `changed` when another tab of this browser has signed in or out, so the stored profile
	 * (`sindit_auth_user`) no longer belongs to the sign-in this tab shows (F10.5). The entry is
	 * written once per successful sign-in, together with the proxy's id of it, and removed on
	 * sign-out: a failed or overtaken attempt doesn't change it, a tab that loads and rewrites the
	 * same sign-in's entry is ignored (so is removing or writing a profile stored before sign-in
	 * ids or markers while this tab shows none: it counts as signed out, F11.5), and `storage`
	 * events come from other tabs only, so this tab's own sign-in or sign-out never calls it. During this tab's own sign-in attempt the
	 * check waits until the attempt has ended (reloading then could take the earlier profile for
	 * the attempt's new session). Returns a function that stops watching.
	 */
	watchOtherTabs(changed: () => void): () => void {
		if (!browser) return () => {};
		const onStorage = (event: StorageEvent) => {
			if (event.storageArea && event.storageArea !== localStorage) return;
			// `key` null: another tab cleared the storage
			if (event.key !== null && event.key !== STORAGE_KEY) return;
			if (event.key !== null && entrySignIn(event.oldValue) === entrySignIn(event.newValue)) return;
			this.checkOtherTabs();
		};
		this.otherSignIn = changed;
		window.addEventListener('storage', onStorage);
		return () => {
			window.removeEventListener('storage', onStorage);
			if (this.otherSignIn === changed) this.otherSignIn = null;
		};
	}

	// The browser's stored sign-in no longer the one this tab shows (its proxy id; null when signed
	// out, or for a profile stored before sign-in ids or markers): tell the watcher
	private checkOtherTabs() {
		if (this.signingIn) {
			this.checkAfterAttempt = true;
			return;
		}
		const shown = get(this.user) ? this.signInId : null;
		if (storedEntrySignIn() !== shown) this.otherSignIn?.();
	}

	async validateSession() {
		const startedAt = this.sessionChanges;
		// The browser's sign-in when the check started (another tab may sign in meanwhile)
		const signInAt = browser ? storedPinsSignIn() : null;
		let status: number | null = null;
		// The proxy's id of the browser's session (F10.5)
		let sessionSignIn: string | null = null;
		try {
			// Call a lightweight endpoint to verify the session is still valid
			const res = await fetch('/api/proxy?endpoint=ws/get', {
				method: 'GET'
			});
			status = res.status;
			if (res.ok) sessionSignIn = signInIdOf(res.headers.get(SIGN_IN_HEADER));
		} catch {
			// No answer (network error): the session could not be checked
		}
		// Signed in or out while the check was running: its answer is out of date
		if (this.sessionChanges !== startedAt) return;
		if (status === 401) {
			// The proxy or the backend rejected the session: clear state
			this.user.set(null);
			this.signInId = null;
			this.isAuthenticated.set(false);
			// The browser's profile and pins only if no tab signed in again since the check started
			// (this tab's own sign-in attempt meanwhile is not another tab's: once it failed)
			if (!browser) return;
			const signInNow = storedPinsSignIn();
			if (signInNow === signInAt) this.clearBrowserSession();
			else if (signInNow !== null && signInNow === this.attemptedSignIn) {
				if (this.signingIn) this.clearAfterAttempt = true;
				else this.clearBrowserSession();
			}
			return;
		}
		// The browser's session is another sign-in than the profile this tab restored (e.g. a sign-in
		// overtaken in another tab whose login answer came last): the profile is never taken as
		// signed in (F10.5, owner decision D1 2026-12-14).
		if (
			browser &&
			this.signInId !== null &&
			sessionSignIn !== null &&
			sessionSignIn !== this.signInId
		) {
			// While the marker is still the one stored with the profile, the browser is signed out,
			// and the other tabs load the start page; so does this one, which gets no storage event
			// for its own change
			if (this.profileMarker !== null && storedPinsSignIn() === this.profileMarker) {
				if (await this.signOutBrowser(sessionSignIn, false)) {
					this.toastState.add(
						'Signed out',
						'The session in this browser belonged to another sign-in. Please sign in again.',
						'info'
					);
					this.otherSignIn?.();
				}
				return;
			}
			// A sign-in started since (in another tab, maybe still on its way) holds the session and
			// stores its own profile when it is done (this tab then reloads): this tab shows none
			this.signOutTab();
			// Or another tab has already signed the browser out (it removed the profile and marker
			// before this check ended, so no storage event follows): this tab goes where it went
			if (localStorage.getItem(STORAGE_KEY) === null) this.otherSignIn?.();
			return;
		}
		// Valid, or not checkable right now (backend or token service down, 5xx,
		// timeout): keep the session. Only a 401 signs out (FE-10); a later API call
		// that gets one signs out through authenticatedFetch.
		this.isAuthenticated.set(true);
	}

	/**
	 * Signs the browser out when its session is sign-in `signIn`, which no tab shows (owner decision
	 * D1): this tab, the proxy's sign-in (only that one: a newer sign-in that holds the browser's
	 * session by now is left alone, and so are the profile and pins then), the stored profile and
	 * pins (`keepSignIn`: not the sign-in marker). Other tabs notice the profile going and load the
	 * start page; they hold no profile then, so nothing signs out again. Nor are they removed when
	 * another tab has stored a profile or written a marker while the logout was on its way.
	 * Returns whether the profile is gone (removed here, or already by another tab).
	 */
	private async signOutBrowser(signIn: string, keepSignIn: boolean): Promise<boolean> {
		this.signOutTab();
		// What the cleanup may remove: not a profile or marker another tab writes meanwhile
		const profileBefore = localStorage.getItem(STORAGE_KEY);
		const markerBefore = storedPinsSignIn();
		let ended = true;
		try {
			const res = await fetch('/api/proxy?endpoint=logout', {
				method: 'POST',
				credentials: 'same-origin',
				headers: { [SIGN_IN_HEADER]: signIn }
			});
			const data = await res.json().catch(() => null);
			ended = data?.ended !== false;
		} catch {
			// Not known whether it ended: the profile goes anyway
		}
		if (!ended) return false;
		// Already removed (another tab that found the same session): nothing left to remove, and this
		// tab goes to the start page as well
		if (localStorage.getItem(STORAGE_KEY) === null) return true;
		// Another tab signed in or started to meanwhile: its profile, pins and marker stay
		if (localStorage.getItem(STORAGE_KEY) !== profileBefore || storedPinsSignIn() !== markerBefore)
			return false;
		localStorage.removeItem(STORAGE_KEY);
		clearStoredPins(keepSignIn);
		return true;
	}

	/**
	 * Ends the proxy session of a profile stored before this version, once, when the page drops it
	 * (F11.5, owner decision 2026-12-14, round 1 of !67): a logout that names the profile's sign-in
	 * id if it has one (the proxy ends only that sign-in), else one by the cookies alone. That one
	 * is not sent once another tab has stored a current profile (its sign-in holds the cookies);
	 * a sign-in of another tab still on its way can be ended (accepted: the user signs in again).
	 * A failure changes nothing: the page shows the sign-in dialog either way.
	 */
	private async endEarlierSession(signIn: string | null) {
		if (!signIn && storedEntrySignIn() !== null) return;
		await this.sendLogout(signIn);
	}

	// A logout that names the sign-in to end (the proxy ends only that one), or by the cookies alone
	private async sendLogout(signIn: string | null) {
		try {
			await fetch('/api/proxy?endpoint=logout', {
				method: 'POST',
				credentials: 'same-origin',
				...(signIn ? { headers: { [SIGN_IN_HEADER]: signIn } } : {})
			});
		} catch {
			// Not ended: the session ends at its expiry or the next sign-in
		}
	}

	// This tab shows no sign-in; the browser's storage is left alone
	private signOutTab() {
		this.sessionChanges++;
		this.pinsSignIn = null;
		this.signInId = null;
		this.user.set(null);
		this.isAuthenticated.set(false);
	}

	/** Removes the browser's profile and pins, as a sign-out does. */
	private clearBrowserSession() {
		localStorage.removeItem(STORAGE_KEY);
		clearStoredPins();
	}

	async signOut() {
		this.sessionChanges++;
		this.pinsSignIn = null;
		this.signInId = null;
		this.user.set(null);
		this.isAuthenticated.set(false);
		if (browser) {
			localStorage.removeItem(STORAGE_KEY);
			clearStoredPins();
		}
		try {
			await fetch('/api/proxy?endpoint=logout', {
				method: 'POST',
				credentials: 'same-origin'
			});
		} catch {
			// Ignore errors, just clear local state
		}
		this.toastState.add('Signed out', 'You have been signed out.', 'info');
	}
}

const KEY = Symbol('AuthState');

export function setAuthState() {
	const state = new AuthState();
	setContext(KEY, state);
	// The tab's requests name its sign-in, so the proxy can refuse them for another one (F11.1)
	provideTabSignIn(() => state.signInId);
	return state;
}

export function getAuthState() {
	return getContext<ReturnType<typeof setAuthState>>(KEY);
}
