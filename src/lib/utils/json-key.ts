/**
 * A text field for one key of a JSON object that is edited as text (F8.8): the JSON text stays
 * the source of truth, the field reads the key from it and writes the key into it.
 */

function objectOf(json: string): Record<string, unknown> | null {
	if (!json.trim()) return {};
	try {
		const parsed: unknown = JSON.parse(json);
		return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

/**
 * The key's text in a JSON object's text: '' when the text is empty or has no such key; null
 * when the field can't edit it (the text isn't a JSON object, or the key's value isn't a string).
 */
export function stringKeyOf(json: string, key: string): string | null {
	const object = objectOf(json);
	if (object === null) return null;
	const value = object[key];
	if (value === undefined || value === null) return '';
	return typeof value === 'string' ? value : null;
}

/**
 * The JSON object's text with the key set to the trimmed value, or left out when the value is
 * blank; '' when nothing is left. null when the text isn't a JSON object.
 */
export function withStringKey(json: string, key: string, value: string): string | null {
	const object = objectOf(json);
	if (object === null) return null;
	const trimmed = value.trim();
	const updated = { ...object };
	if (trimmed) updated[key] = trimmed;
	else delete updated[key];
	return Object.keys(updated).length > 0 ? JSON.stringify(updated, null, 2) : '';
}
