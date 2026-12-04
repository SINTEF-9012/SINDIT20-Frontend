// Values in edit forms. A form edits text; the backend stores numbers, booleans and records
// too, and its update (POST /kg/node) changes only the keys it is sent: a key with null is
// cleared, a missing key is left as it is.

function isLiteral(value: unknown): value is { '@value': unknown } {
	return typeof value === 'object' && value !== null && '@value' in value;
}

/** The text a form field shows for a stored value: '' for none, records and lists as JSON. */
export function toFormText(value: unknown): string {
	if (value == null) return '';
	if (typeof value === 'string') return value;
	// A JSON-LD literal carries its value under "@value"
	if (isLiteral(value)) return toFormText(value['@value']);
	if (typeof value === 'object') return JSON.stringify(value);
	return String(value);
}

const INTEGER_TYPES = [
	'integer',
	'int',
	'long',
	'short',
	'byte',
	'nonnegativeinteger',
	'positiveinteger',
	'nonpositiveinteger',
	'negativeinteger',
	'unsignedlong',
	'unsignedint',
	'unsignedshort',
	'unsignedbyte'
];
const NUMBER_TYPES = ['decimal', 'float', 'double'];

/** Throws if the text is not valid for a literal's numeric or boolean XSD datatype. */
function checkDatatype(text: string, literal: Record<string, unknown>, field: string): void {
	const type = literal['@type'];
	if (typeof type !== 'string') return;
	const name = type.slice(Math.max(type.lastIndexOf('#'), type.lastIndexOf(':')) + 1).toLowerCase();
	const t = text.trim();
	const n = Number(t);
	const valid = INTEGER_TYPES.includes(name)
		? t !== '' && Number.isInteger(n)
		: NUMBER_TYPES.includes(name)
			? t !== '' && Number.isFinite(n)
			: name === 'boolean'
				? ['true', 'false', '1', '0'].includes(t.toLowerCase())
				: true;
	if (!valid) throw new Error(`${field} must be a valid ${name}, as the stored value is one.`);
}

/**
 * The value to send for the edited text of a field whose stored value was `original`: a
 * number, boolean, record or list again when it was one, otherwise the text; a JSON-LD literal
 * keeps its other keys (datatype, language) with the new value, which must be valid for a
 * numeric or boolean XSD datatype. Text that is not a number or
 * boolean is sent as text; text that is not a JSON record (or list) where one was stored throws.
 */
export function fromFormText(text: string, original: unknown, field = 'The value'): unknown {
	if (isLiteral(original)) {
		const value = fromFormText(text, original['@value'], field);
		checkDatatype(text, original, field);
		return { ...original, '@value': value };
	}
	if (typeof original === 'number') {
		const n = Number(text);
		return text.trim() !== '' && Number.isFinite(n) ? n : text;
	}
	if (typeof original === 'boolean') {
		const lower = text.trim().toLowerCase();
		return lower === 'true' ? true : lower === 'false' ? false : text;
	}
	if (typeof original === 'object' && original !== null) {
		const list = Array.isArray(original);
		const kind = list ? 'list' : 'record';
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch {
			throw new Error(`${field} must be a JSON ${kind}, as the stored value is one.`);
		}
		const sameShape = list
			? Array.isArray(parsed)
			: typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
		if (!sameShape) throw new Error(`${field} must be a JSON ${kind}, as the stored value is one.`);
		return parsed;
	}
	return text;
}

/**
 * Puts a field into an update payload only if the user changed it: null when it was cleared,
 * else `toValue` of the trimmed text. An unchanged field is left out, so the stored value
 * keeps its type.
 */
export function putIfChanged(
	payload: Record<string, unknown>,
	key: string,
	text: string,
	initialText: string,
	toValue: (text: string) => unknown = (t) => t
): void {
	const trimmed = text.trim();
	if (trimmed === initialText.trim()) return;
	payload[key] = trimmed === '' ? null : toValue(trimmed);
}
