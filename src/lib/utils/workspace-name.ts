/**
 * The name the backend stores a workspace under when asked to switch to `name`
 * (`WorkspaceService.create_workspace`): the last part of an http(s) URI, with every character
 * other than a letter, a digit or `-` replaced by `-`. Two names that give the same stored name
 * are the same workspace: switching to either opens it, or creates it if it doesn't exist.
 */
export function storedWorkspaceName(name: string): string {
	let local = name;
	if (local.startsWith('http://') || local.startsWith('https://')) {
		const parts = local.replace(/#/g, '/').split('/');
		local = [...parts].reverse().find((part) => part) ?? local;
	}
	return Array.from(local, (c) => (/^[\p{L}\p{N}-]$/u.test(c) ? c : '-')).join('');
}

/** The workspace among `workspaces` that switching to `name` would open, if any. */
export function existingWorkspace<T extends { name: string }>(
	name: string,
	workspaces: T[]
): T | undefined {
	const stored = storedWorkspaceName(name);
	return workspaces.find((w) => w.name === stored);
}
