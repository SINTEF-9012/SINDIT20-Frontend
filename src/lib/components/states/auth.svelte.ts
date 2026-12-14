import { writable } from 'svelte/store';
import { setContext, getContext } from 'svelte';
import { getToastState } from '$lib/components/states/toast-state.svelte';
import { browser } from '$app/environment';
import { restoreLogin, startLogin } from '$lib/session-state';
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

/** The username of the sign-in this browser holds (shared by its tabs), or null. */
export function storedProfileUsername(): string | null {
	try {
		const saved = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY);
		return saved ? (toProfile(JSON.parse(saved))?.username ?? null) : null;
	} catch {
		return null;
	}
}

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
	// The sign-in id this tab wrote for its last sign-in attempt: a session check doesn't take it
	// for another tab's sign-in (F10.2)
	private attemptedSignIn: string | null = null;
	// A sign-in attempt runs; a session check's 401 meanwhile clears the browser's profile and
	// pins only once the attempt failed (F10.2)
	private signingIn = false;
	private clearAfterAttempt = false;

	constructor() {
		this.toastState = getToastState();
		// Restore the profile from localStorage if available
		if (browser) {
			const savedUser = localStorage.getItem(STORAGE_KEY);
			if (savedUser) {
				let user: AuthUser | null = null;
				try {
					user = toProfile(JSON.parse(savedUser));
				} catch {
					// Not valid JSON: the entry is removed below
				}
				if (user) {
					const profile = JSON.stringify(user);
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
					this.pinsSignIn = ensurePinsSignIn();
					// No write until a lookup names the active workspace
					restoreLogin();
					// Validate the session cookie before setting authenticated
					this.validateSession();
				} else {
					localStorage.removeItem(STORAGE_KEY);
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
		let signInId = browser ? startPinsSignIn() : null;
		this.attemptedSignIn = signInId;
		this.signingIn = true;
		try {
			// Call backend API for authentication (login endpoint)
			const res = await fetch('/api/proxy?endpoint=login', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ username, password })
			});
			// The answer may have set the new cookie: a fresh id, so a tab loaded during the request
			// (which took the first id for the session it restored) doesn't take this one for its own
			if (browser) {
				signInId = startPinsSignIn();
				this.attemptedSignIn = signInId;
			}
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
			if (data?.success !== true) throw new Error('Sign-in failed');
			// A new session exists from here on (a failed attempt changes nothing)
			this.sessionChanges++;
			this.clearAfterAttempt = false;
			// A 401 to a request of an earlier sign-in no longer signs this one out; writes
			// wait until a lookup names the active workspace
			startLogin();
			// The proxy keeps the token in an HTTP-only cookie; the page stores only the profile.
			const user: AuthUser = { username };
			// Fetch full user profile; ignore failures (fields are optional)
			try {
				const meRes = await fetch('/api/proxy?endpoint=users/me');
				if (meRes.ok) {
					const me = await meRes.json();
					if (me.email) user.email = me.email;
					if (me.full_name) user.full_name = me.full_name;
				}
			} catch {
				// The email and full name are optional; sign in without them
			}
			this.user.set(user);
			this.isAuthenticated.set(true);
			if (browser) {
				this.pinsSignIn = signInId;
				localStorage.setItem(STORAGE_KEY, JSON.stringify(user));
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
		}
	}

	async validateSession() {
		const startedAt = this.sessionChanges;
		// The browser's sign-in when the check started (another tab may sign in meanwhile)
		const signInAt = browser ? storedPinsSignIn() : null;
		let status: number | null = null;
		try {
			// Call a lightweight endpoint to verify the session is still valid
			const res = await fetch('/api/proxy?endpoint=ws/get', {
				method: 'GET'
			});
			status = res.status;
		} catch {
			// No answer (network error): the session could not be checked
		}
		// Signed in or out while the check was running: its answer is out of date
		if (this.sessionChanges !== startedAt) return;
		if (status === 401) {
			// The proxy or the backend rejected the session: clear state
			this.user.set(null);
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
		// Valid, or not checkable right now (backend or token service down, 5xx,
		// timeout): keep the session. Only a 401 signs out (FE-10); a later API call
		// that gets one signs out through authenticatedFetch.
		this.isAuthenticated.set(true);
	}

	/** Removes the browser's profile and pins, as a sign-out does. */
	private clearBrowserSession() {
		localStorage.removeItem(STORAGE_KEY);
		clearStoredPins();
	}

	async signOut() {
		this.sessionChanges++;
		this.pinsSignIn = null;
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
	return state;
}

export function getAuthState() {
	return getContext<ReturnType<typeof setAuthState>>(KEY);
}
