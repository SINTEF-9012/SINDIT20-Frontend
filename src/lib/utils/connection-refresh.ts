// The messages for a connection refresh or test the backend runs in the background (X-05),
// shared by the connections page and the create and update dialogs.
import {
	refreshConnectionByUri,
	waitForRefresh,
	type RefreshOutcome,
	type RefreshUnknown
} from '$apis/sindit-backend/connection';
import { ApiError, RefreshRunningError, isStaleResponse } from '$lib/errors';
import type { LogLevel } from '$lib/types';

export type RefreshMessage = [title: string, message: string, level: LogLevel];

/** Whether a wait for a refresh ended without knowing whether the refresh has ended. */
export function isRefreshUnknown(outcome: unknown): outcome is RefreshUnknown {
	return (
		typeof outcome === 'object' &&
		outcome !== null &&
		(outcome as { outcome?: unknown }).outcome === 'unknown'
	);
}

/** Why the test of connection `name` was not started: `err` from `refreshConnectionByUri`. */
export function testNotStartedMessage(err: unknown, name: string): RefreshMessage {
	if (err instanceof RefreshRunningError) {
		return [
			'Refresh Already Running',
			`Another refresh of your connections is running in this workspace. Test "${name}" again when it has finished.`,
			'info'
		];
	}
	if (err instanceof ApiError && err.statusCode === 404) {
		return ['Test Failed', `"${name}" is no longer in this workspace.`, 'error'];
	}
	const reason = err instanceof Error ? `: ${err.message}` : '.';
	return ['Test Failed', `Could not test "${name}"${reason}`, 'error'];
}

/**
 * The test of connection `name` was started but its end is not known (`waitForRefresh`); when
 * its status could not be read, why (F10.1).
 */
export function testNotEndedMessage(
	outcome: 'still-running' | RefreshUnknown,
	name: string
): RefreshMessage {
	return outcome === 'still-running'
		? [
				'Test Still Running',
				`The test of "${name}" has not finished yet: its status shows what is known now.`,
				'warning'
			]
		: [
				'Test Status Unknown',
				`Could not read whether the test of "${name}" has finished: its status shows what is known now. ${outcome.reason}`,
				'warning'
			];
}

/**
 * Tests a connection the user just saved (created or updated), in the background: starts its
 * refresh, waits for the refresh status, and reads the list again even when the refresh was not
 * started, so the saved values show. Says when the test was refused or its end is not known;
 * a failed list read is left to the Connections page. Nothing more once `stop` says so.
 */
export async function testAfterSave(
	connectionUri: string,
	name: string,
	replace: boolean,
	options: {
		stop: () => boolean;
		reload: () => Promise<unknown>;
		notify: (message: RefreshMessage) => void;
	}
): Promise<void> {
	const { stop, reload, notify } = options;
	let outcome: RefreshOutcome | 'not-started';
	try {
		await refreshConnectionByUri(connectionUri, replace);
		outcome = await waitForRefresh({ stop });
	} catch (err) {
		if (isStaleResponse(err) || stop()) return;
		notify(testNotStartedMessage(err, name));
		outcome = 'not-started';
	}
	if (outcome === 'cancelled' || stop()) return;
	try {
		await reload();
	} catch (err) {
		if (!isStaleResponse(err)) console.error('Error loading connections:', err);
		return;
	}
	if (stop()) return;
	if (outcome === 'still-running' || isRefreshUnknown(outcome)) {
		notify(testNotEndedMessage(outcome, name));
	}
}
