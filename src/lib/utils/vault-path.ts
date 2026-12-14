/**
 * Why the backend would refuse a secret path, for the rules the page can tell before sending
 * (F11.6), else null. A secret path is one or more segments separated by `/`: no segment may be
 * empty (no leading, trailing or double slash) or `.`/`..`, and none may hold a backslash. The
 * backend's `check_secret_path` stays the authority for everything else (control characters,
 * percent-encoding); its reason is shown when it refuses a path. The path is never changed here:
 * a path is matched exactly elsewhere (a connection's password path, for example).
 */
export function secretPathProblem(path: string): string | null {
	const segments = path.split('/');
	if (segments.some((s) => s === ''))
		return 'The secret path has an empty segment (no leading, trailing or double slash)';
	if (segments.some((s) => s === '.' || s === '..'))
		return "The secret path has a '.' or '..' segment";
	if (path.includes('\\')) return 'The secret path contains a backslash';
	return null;
}
