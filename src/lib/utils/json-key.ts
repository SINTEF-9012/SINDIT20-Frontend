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

/**
 * The record without the key when its value is a blank text (so the backend's default applies);
 * undefined when nothing is left. Anything else is returned as it is.
 */
export function withoutBlankKey<T>(value: T, key: string): T | undefined {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
	const record = value as Record<string, unknown>;
	const field = record[key];
	if (typeof field !== 'string' || field.trim()) return value;
	const rest = { ...record };
	delete rest[key];
	return Object.keys(rest).length > 0 ? (rest as T) : undefined;
}

function canonical(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonical);
	if (typeof value === 'object' && value !== null) {
		return Object.fromEntries(
			Object.keys(value)
				.sort()
				.map((k) => [k, canonical((value as Record<string, unknown>)[k])])
		);
	}
	return value;
}

/**
 * Whether two JSON texts hold the same value, whatever their key order and layout (a key removed
 * and added again by a field moves to the end); texts that aren't JSON are compared as text.
 */
export function sameJson(a: string, b: string): boolean {
	if (a.trim() === b.trim()) return true;
	if (!a.trim() || !b.trim()) return false;
	try {
		return JSON.stringify(canonical(JSON.parse(a))) === JSON.stringify(canonical(JSON.parse(b)));
	} catch {
		return false;
	}
}

/**
 * The JSON text as it would be sent, without a blank key (see withoutBlankKey); '' when nothing is
 * left. A text that isn't JSON is returned as it is.
 */
export function jsonWithoutBlankKey(json: string, key: string): string {
	if (!json.trim()) return '';
	try {
		const value = withoutBlankKey(JSON.parse(json) as unknown, key);
		return value === undefined ? '' : JSON.stringify(value);
	} catch {
		return json;
	}
}
