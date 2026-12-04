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

const XSD = 'http://www.w3.org/2001/XMLSchema#';

// Integer datatypes with their bounds (undefined: unbounded), checked with BigInt
const INTEGER_BOUNDS = new Map<string, [bigint | undefined, bigint | undefined]>(
	Object.entries({
		integer: [undefined, undefined],
		nonPositiveInteger: [undefined, 0n],
		negativeInteger: [undefined, -1n],
		nonNegativeInteger: [0n, undefined],
		positiveInteger: [1n, undefined],
		long: [-(2n ** 63n), 2n ** 63n - 1n],
		int: [-(2n ** 31n), 2n ** 31n - 1n],
		short: [-(2n ** 15n), 2n ** 15n - 1n],
		byte: [-128n, 127n],
		unsignedLong: [0n, 2n ** 64n - 1n],
		unsignedInt: [0n, 2n ** 32n - 1n],
		unsignedShort: [0n, 65535n],
		unsignedByte: [0n, 255n]
	})
);
// Lexical forms of XML Schema 1.1, after whitespace is collapsed
const INTEGER = /^[+-]?\d+$/;
const DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;
const FLOATING = /^([+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?|[+-]?INF|NaN)$/;
const BOOLEAN = /^(true|false|1|0)$/;

/** The local name of an XSD datatype ("xsd:int" or the full IRI), else undefined. */
function xsdName(type: unknown): string | undefined {
	if (typeof type !== 'string') return undefined;
	if (type.startsWith(XSD)) return type.slice(XSD.length);
	if (type.startsWith('xsd:')) return type.slice('xsd:'.length);
	return undefined;
}

/**
 * Whether the (trimmed) text is a valid lexical form of a numeric or boolean XSD datatype;
 * other datatypes are not checked.
 */
function validForDatatype(text: string, name: string): boolean {
	const bounds = INTEGER_BOUNDS.get(name);
	if (bounds) {
		if (!INTEGER.test(text)) return false;
		const n = BigInt(text);
		const [min, max] = bounds;
		return (min === undefined || n >= min) && (max === undefined || n <= max);
	}
	if (name === 'decimal') return DECIMAL.test(text);
	if (name === 'float' || name === 'double') return FLOATING.test(text);
	if (name === 'boolean') return BOOLEAN.test(text);
	return true;
}

/**
 * The value to send for the edited text of a field whose stored value was `original`: a
 * number, boolean, record or list again when it was one, otherwise the text; a JSON-LD literal
 * keeps its other keys (datatype, language) with the new value, whose text must be a valid
 * lexical form of a numeric or boolean XSD datatype (INF and NaN stay text: JSON has no number
 * for them). Text that is not a number or
 * boolean is sent as text; text that is not a JSON record (or list) where one was stored throws.
 */
export function fromFormText(text: string, original: unknown, field = 'The value'): unknown {
	if (isLiteral(original)) {
		const name = xsdName((original as Record<string, unknown>)['@type']);
		if (name !== undefined && !validForDatatype(text.trim(), name)) {
			throw new Error(`${field} must be a valid xsd:${name}, as the stored value is one.`);
		}
		return { ...original, '@value': fromFormText(text, original['@value'], field) };
	}
	if (typeof original === 'number') {
		const t = text.trim();
		const n = Number(t);
		// An integer whose JSON number wouldn't read back as the same integer (past 2^53, as
		// JSON writes the shortest digits) stays text, as it was typed
		if (INTEGER.test(t) && String(n) !== BigInt(t).toString()) return text;
		return t !== '' && Number.isFinite(n) ? n : text;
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
