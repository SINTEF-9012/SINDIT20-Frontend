// Server-side helpers for POST /api/contact: request size limit, field validation,
// escaping for the HTML mail body, and a per-client rate limit.

import {
	CONTACT_FIELD_LIMITS,
	CONTACT_MESSAGE_TYPES,
	DEFAULT_CONTACT_MESSAGE_TYPE,
	type ContactMessageType
} from '$lib/contact-form';

/** Largest request body accepted, in bytes. The fields' limits fit well within it. */
export const CONTACT_MAX_BODY_BYTES = 64 * 1024;

/** Messages a client may send per window (counted per server process, see README). */
export const CONTACT_RATE_LIMIT = 5;
export const CONTACT_RATE_WINDOW_MS = 10 * 60 * 1000;
/**
 * Clients tracked at most; the oldest entries are dropped beyond this. Expired entries are
 * dropped on every request.
 */
export const CONTACT_RATE_MAX_CLIENTS = 10_000;

export type ContactFields = {
	name: string;
	email: string | null;
	type: ContactMessageType;
	message: string;
};

export type Validation = { ok: true; fields: ContactFields } | { ok: false; error: string };

/**
 * Reads the request body as text, keeping at most `maxBytes`. Returns null when the body is
 * larger. A larger body is read to its end and dropped rather than cancelled: on adapter-node,
 * cancelling the stream destroys the connection, and the 413 would never reach the client.
 * How much is read at most is bounded by the adapter's own `BODY_SIZE_LIMIT` (512 KiB by
 * default), past which the adapter ends the stream with an error.
 */
export async function readBodyWithLimit(
	request: Request,
	maxBytes: number
): Promise<string | null> {
	if (!request.body) return '';

	const declared = Number(request.headers.get('content-length'));
	let tooLarge = Number.isFinite(declared) && declared > maxBytes;
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > maxBytes) tooLarge = true;
			if (!tooLarge) chunks.push(value);
		}
	} catch {
		// The adapter's body size limit, or the client went away.
		return null;
	}
	if (tooLarge) return null;
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder().decode(bytes);
}

// Control characters, including CR/LF and the Unicode line and paragraph separators:
// none of them belongs in a value that ends up in a mail header.
// eslint-disable-next-line no-control-regex
const HEADER_UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

// A plain address: a local part without spaces, quotes, brackets, commas, semicolons or
// colons, one @, and a domain of at least two dot-separated labels of letters, digits and
// inner hyphens (control characters are rejected separately with HEADER_UNSAFE).
const EMAIL =
	/^[^\s@<>()[\]\\,;:"]+@(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?$/u;

// An unpaired UTF-16 surrogate: JSON can carry one, but it is not text (and
// encodeURIComponent throws on it).
const LONE_SURROGATE = /\p{Cs}/u;

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Checks the parsed request body; returns the fields to send or the error to show. */
export function validateContact(body: unknown): Validation {
	if (!isPlainObject(body)) return { ok: false, error: 'Invalid request.' };
	const { name, email, type, message } = body;

	if (typeof name !== 'string' || typeof message !== 'string' || !name.trim() || !message.trim()) {
		return { ok: false, error: 'Name and message are required.' };
	}
	for (const value of [name, message, email, type]) {
		if (typeof value === 'string' && LONE_SURROGATE.test(value)) {
			return { ok: false, error: 'Invalid characters in the message.' };
		}
	}
	if (name.length > CONTACT_FIELD_LIMITS.name) {
		return { ok: false, error: `Name must be at most ${CONTACT_FIELD_LIMITS.name} characters.` };
	}
	if (HEADER_UNSAFE.test(name)) {
		return { ok: false, error: 'Name must be a single line of text.' };
	}
	if (message.length > CONTACT_FIELD_LIMITS.message) {
		return {
			ok: false,
			error: `Message must be at most ${CONTACT_FIELD_LIMITS.message} characters.`
		};
	}

	let address: string | null = null;
	if (email !== undefined && email !== null && email !== '') {
		if (typeof email !== 'string') return { ok: false, error: 'Invalid email address.' };
		if (email.length > CONTACT_FIELD_LIMITS.email) {
			return {
				ok: false,
				error: `Email must be at most ${CONTACT_FIELD_LIMITS.email} characters.`
			};
		}
		// Control characters are checked before trimming, which would remove line breaks.
		address = email.trim();
		if (HEADER_UNSAFE.test(email) || !EMAIL.test(address)) {
			return { ok: false, error: 'Invalid email address.' };
		}
	}

	let messageType: ContactMessageType = DEFAULT_CONTACT_MESSAGE_TYPE;
	if (type !== undefined && type !== null && type !== '') {
		if (typeof type !== 'string' || !(CONTACT_MESSAGE_TYPES as readonly string[]).includes(type)) {
			return { ok: false, error: 'Invalid message type.' };
		}
		messageType = type as ContactMessageType;
	}

	return { ok: true, fields: { name: name.trim(), email: address, type: messageType, message } };
}

export function escapeHtml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

function mailtoHref(address: string): string {
	const at = address.lastIndexOf('@');
	const local = encodeURIComponent(address.slice(0, at));
	const domain = encodeURIComponent(address.slice(at + 1));
	return `mailto:${local}@${domain}`;
}

/** Subject, plain-text and HTML body of the mail; every field in the HTML is escaped. */
export function buildContactMail(fields: ContactFields) {
	const { name, email, type, message } = fields;
	const subject = `[SINDIT] [${type}] Message from ${name}`;
	const text = `Type: ${type}\nName: ${name}\nEmail: ${email ?? '(not provided)'}\n\nMessage:\n${message}`;
	const emailHtml = email
		? `<a href="${escapeHtml(mailtoHref(email))}">${escapeHtml(email)}</a>`
		: '(not provided)';
	const html = `<p><strong>Type:</strong> ${escapeHtml(type)}</p>
<p><strong>Name:</strong> ${escapeHtml(name)}</p>
<p><strong>Email:</strong> ${emailHtml}</p>
<hr/>
<p>${escapeHtml(message).replace(/\r\n|\r|\n/g, '<br/>')}</p>`;
	return { subject, text, html };
}

/** Recipients from CONTACT_RECIPIENTS (comma-separated); empty when unset or blank. */
export function parseRecipients(value: string | undefined): string[] {
	return (value ?? '')
		.split(',')
		.map((r) => r.trim())
		.filter((r) => r.length > 0);
}

/**
 * Fixed-window counter per client key, kept in memory: each server process counts on its
 * own, and a restart resets the counts.
 */
export class RateLimiter {
	private readonly entries = new Map<string, { count: number; resetAt: number }>();

	constructor(
		private readonly limit: number,
		private readonly windowMs: number,
		private readonly maxClients: number
	) {}

	/**
	 * Counts one request for `key`. Returns 0 when it is allowed, otherwise the seconds
	 * until the client may try again.
	 */
	take(key: string, now = Date.now()): number {
		this.dropExpired(now);
		const entry = this.entries.get(key);
		if (entry) {
			if (entry.count >= this.limit) return Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
			entry.count += 1;
			return 0;
		}
		this.makeRoom();
		this.entries.set(key, { count: 1, resetAt: now + this.windowMs });
		return 0;
	}

	clear(): void {
		this.entries.clear();
	}

	get size(): number {
		return this.entries.size;
	}

	// Entries are inserted when their window starts, and every window has the same length, so
	// the Map's insertion order is also the order in which they expire: drop from the front.
	private dropExpired(now: number): void {
		for (const [key, entry] of this.entries) {
			if (entry.resetAt > now) break;
			this.entries.delete(key);
		}
	}

	// Full of unexpired windows: drop the oldest ones.
	private makeRoom(): void {
		for (const key of this.entries.keys()) {
			if (this.entries.size < this.maxClients) break;
			this.entries.delete(key);
		}
	}
}

export const contactRateLimiter = new RateLimiter(
	CONTACT_RATE_LIMIT,
	CONTACT_RATE_WINDOW_MS,
	CONTACT_RATE_MAX_CLIENTS
);
