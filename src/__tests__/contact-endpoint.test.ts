// @vitest-environment node
import { describe, it, vi, expect, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { getRequest, setResponse } from '@sveltejs/kit/node';
import { POST } from '../routes/api/contact/+server';
import {
	CONTACT_MAX_BODY_BYTES,
	CONTACT_RATE_LIMIT,
	CONTACT_RATE_WINDOW_MS,
	RateLimiter,
	contactRateLimiter
} from '$lib/server/contact';
import { CONTACT_FIELD_LIMITS } from '$lib/contact-form';

// FE-41: the recipients come only from CONTACT_RECIPIENTS; without it the endpoint answers
// 503 and sends nothing (no built-in fallback recipient).
// FE-42: request and field sizes are limited, header fields are single-line, and each
// client may send only a few messages per window.
// FE-43: every field is escaped in the HTML mail body.

const env = vi.hoisted(() => ({}) as Record<string, string | undefined>);
const sendMail = vi.hoisted(() => vi.fn());

vi.mock('$env/dynamic/private', () => ({ env }));
vi.mock('nodemailer', () => ({
	default: { createTransport: vi.fn(() => ({ sendMail })) }
}));

type MailOptions = {
	from: unknown;
	to: string[];
	replyTo?: unknown;
	subject: string;
	text: string;
	html: string;
};

function configure() {
	env.GMAIL_USER = 'sender@example.test';
	env.GMAIL_APP_PASSWORD = 'app-password';
	env.CONTACT_RECIPIENTS = 'team@example.test, second@example.test';
}

let clientCounter = 0;

function post(body: unknown, options: { client?: string; raw?: string } = {}) {
	const client = options.client ?? `198.51.100.${++clientCounter}`;
	const request = new Request('http://frontend.test/api/contact', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: options.raw ?? JSON.stringify(body)
	});
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return POST({ request, getClientAddress: () => client } as any);
}

const valid = {
	name: 'Ada',
	email: 'ada@example.test',
	type: 'Bug Report',
	message: 'Hello'
};

function sentMail(): MailOptions {
	expect(sendMail).toHaveBeenCalledTimes(1);
	return sendMail.mock.calls[0][0] as MailOptions;
}

beforeEach(() => {
	for (const key of Object.keys(env)) delete env[key];
	configure();
	sendMail.mockReset();
	sendMail.mockResolvedValue({});
	contactRateLimiter.clear();
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('POST /api/contact: recipients (FE-41)', () => {
	it('sends to the configured recipients only', async () => {
		const res = await post(valid);
		expect(res.status).toBe(200);
		expect(sentMail().to).toEqual(['team@example.test', 'second@example.test']);
	});

	it('answers 503 and sends nothing when CONTACT_RECIPIENTS is not set', async () => {
		delete env.CONTACT_RECIPIENTS;
		const res = await post(valid);
		expect(res.status).toBe(503);
		expect(sendMail).not.toHaveBeenCalled();
	});

	it('answers 503 when CONTACT_RECIPIENTS holds only separators and spaces', async () => {
		env.CONTACT_RECIPIENTS = ' , ,';
		const res = await post(valid);
		expect(res.status).toBe(503);
		expect(sendMail).not.toHaveBeenCalled();
	});

	it('answers 503 when the mail account is not configured', async () => {
		delete env.GMAIL_APP_PASSWORD;
		const res = await post(valid);
		expect(res.status).toBe(503);
		expect(sendMail).not.toHaveBeenCalled();
	});
});

describe('POST /api/contact: HTML body (FE-43)', () => {
	it('escapes markup in every field', async () => {
		const res = await post({
			name: '<b>Boss</b> & "Co"',
			email: "o'hara@example.test",
			type: 'Question',
			message: '<a href="https://evil.test">Reset your password</a>\n<script>x()</script>'
		});
		expect(res.status).toBe(200);
		const { html } = sentMail();
		expect(html).not.toContain('<b>');
		expect(html).not.toContain('<script>');
		expect(html).not.toContain('<a href="https://evil.test">');
		expect(html).toContain('&lt;b&gt;Boss&lt;/b&gt; &amp; &quot;Co&quot;');
		expect(html).toContain(
			'&lt;a href=&quot;https://evil.test&quot;&gt;Reset your password&lt;/a&gt;<br/>&lt;script&gt;x()&lt;/script&gt;'
		);
		expect(html).toContain('o&#39;hara@example.test');
	});

	it('keeps the plain-text part unescaped and sets the reply address as a structured address', async () => {
		await post({ ...valid, name: 'Ada "A" <Lovelace>' });
		const mail = sentMail();
		expect(mail.text).toContain('Name: Ada "A" <Lovelace>');
		expect(mail.replyTo).toEqual({ name: 'Ada "A" <Lovelace>', address: 'ada@example.test' });
	});

	it('rejects an email address that is not a plain address', async () => {
		for (const email of [
			'not-an-address',
			'a@b',
			'"x"@example.test',
			'a@example.test>, <b@example.test',
			'javascript:alert(1)@example.test',
			'a@example..test',
			'a@.example.test',
			'a@example.test.',
			'a@ex/ample.test',
			'a@-example.test',
			'a@example-.test'
		]) {
			const res = await post({ ...valid, email });
			expect(res.status, email).toBe(400);
		}
		expect(sendMail).not.toHaveBeenCalled();
	});

	it('accepts addresses with punctuation in the local part and non-ASCII domains', async () => {
		for (const email of [
			"o'hara+tag@sub.example.test",
			'ada@bücher.example',
			'a@xn--bcher-kva.example'
		]) {
			expect((await post({ ...valid, email })).status, email).toBe(200);
		}
	});

	it('rejects an unpaired surrogate with 400 without using a rate-limit slot', async () => {
		const client = '203.0.113.20';
		for (const field of ['email', 'name', 'message']) {
			const value = field === 'email' ? 'a\\ud800b@example.test' : 'Ada \\udc00';
			const raw = `{"name":"Ada","message":"Hi","email":"ada@example.test","${field}":"${value}"}`;
			expect((await post(null, { raw, client })).status, field).toBe(400);
		}
		expect(sendMail).not.toHaveBeenCalled();
		for (let i = 0; i < CONTACT_RATE_LIMIT; i++) {
			expect((await post(valid, { client })).status).toBe(200);
		}
	});

	it('accepts a message without an email address', async () => {
		const res = await post({ name: 'Ada', message: 'Hi' });
		expect(res.status).toBe(200);
		const mail = sentMail();
		expect(mail.replyTo).toBeUndefined();
		expect(mail.subject).toBe('[SINDIT] [General Inquiry] Message from Ada');
	});
});

describe('POST /api/contact: sizes and header fields (FE-42)', () => {
	it('answers 413 for a body larger than the limit', async () => {
		const res = await post(null, {
			raw: JSON.stringify({ ...valid, message: 'x'.repeat(CONTACT_MAX_BODY_BYTES) })
		});
		expect(res.status).toBe(413);
		expect(sendMail).not.toHaveBeenCalled();
	});

	it('answers 400 for each field over its limit and accepts each at its limit', async () => {
		for (const field of ['name', 'message'] as const) {
			const over = await post({ ...valid, [field]: 'x'.repeat(CONTACT_FIELD_LIMITS[field] + 1) });
			expect(over.status, field).toBe(400);
			const at = await post({ ...valid, [field]: 'x'.repeat(CONTACT_FIELD_LIMITS[field]) });
			expect(at.status, field).toBe(200);
		}
		const longEmail = `${'a'.repeat(CONTACT_FIELD_LIMITS.email)}@example.test`;
		expect((await post({ ...valid, email: longEmail })).status).toBe(400);
		expect(sendMail).toHaveBeenCalledTimes(2);
	});

	it('answers 400 for a body that is not JSON or not an object, and for non-string fields', async () => {
		expect((await post(null, { raw: '{not json' })).status).toBe(400);
		expect((await post(['Ada', 'Hello'])).status).toBe(400);
		expect((await post({ ...valid, name: { first: 'Ada' } })).status).toBe(400);
		expect((await post({ ...valid, message: 42 })).status).toBe(400);
		expect((await post({ ...valid, name: '   ' })).status).toBe(400);
		expect(sendMail).not.toHaveBeenCalled();
	});

	it('rejects line breaks and other control characters in the name and email (header injection)', async () => {
		for (const name of ['Ada\r\nBcc: victim@example.test', 'Ada\nX', 'Ada\u2028X', 'Ada\u0000']) {
			expect((await post({ ...valid, name })).status, JSON.stringify(name)).toBe(400);
		}
		for (const email of [
			'ada@example.test\r\nBcc: victim@example.test',
			'ada@exa\nmple.test',
			'ada@example.test\n',
			'\r\nada@example.test'
		]) {
			expect((await post({ ...valid, email })).status, JSON.stringify(email)).toBe(400);
		}
		expect(sendMail).not.toHaveBeenCalled();
	});

	it('accepts only the message types the form offers', async () => {
		const res = await post({ ...valid, type: 'Urgent]\r\nBcc: victim@example.test' });
		expect(res.status).toBe(400);
		expect((await post({ ...valid, type: 'Feature Request' })).status).toBe(200);
		expect(sentMail().subject).toBe('[SINDIT] [Feature Request] Message from Ada');
	});

	it('keeps line breaks in the message', async () => {
		await post({ ...valid, message: 'line 1\r\nline 2\nline 3' });
		const mail = sentMail();
		expect(mail.text).toContain('line 1\r\nline 2\nline 3');
		expect(mail.html).toContain('line 1<br/>line 2<br/>line 3');
	});
});

describe('POST /api/contact: rate limit (FE-42)', () => {
	it(`allows ${CONTACT_RATE_LIMIT} messages per client and window, then answers 429`, async () => {
		for (let i = 0; i < CONTACT_RATE_LIMIT; i++) {
			expect((await post(valid, { client: '203.0.113.7' })).status).toBe(200);
		}
		const limited = await post(valid, { client: '203.0.113.7' });
		expect(limited.status).toBe(429);
		expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
		expect(sendMail).toHaveBeenCalledTimes(CONTACT_RATE_LIMIT);

		// Another client is not affected.
		expect((await post(valid, { client: '203.0.113.8' })).status).toBe(200);
	});

	it('does not count rejected requests against the client', async () => {
		for (let i = 0; i < CONTACT_RATE_LIMIT + 2; i++) {
			await post({ ...valid, name: '' }, { client: '203.0.113.9' });
		}
		expect((await post(valid, { client: '203.0.113.9' })).status).toBe(200);
	});
});

describe('RateLimiter', () => {
	it('opens a new window after the old one ends', () => {
		const limiter = new RateLimiter(2, CONTACT_RATE_WINDOW_MS, 100);
		expect(limiter.take('a', 0)).toBe(0);
		expect(limiter.take('a', 1)).toBe(0);
		expect(limiter.take('a', 2)).toBe(Math.ceil((CONTACT_RATE_WINDOW_MS - 2) / 1000));
		expect(limiter.take('a', CONTACT_RATE_WINDOW_MS)).toBe(0);
	});

	it('drops expired entries on any later request, not only the same client', () => {
		const limiter = new RateLimiter(1, 1000, 100);
		limiter.take('a', 0);
		limiter.take('b', 500);
		expect(limiter.size).toBe(2);
		limiter.take('c', 1200); // 'a' expired
		expect(limiter.size).toBe(2);
		limiter.take('d', 1600); // 'b' expired
		expect(limiter.size).toBe(2);
	});

	it('keeps at most maxClients entries, dropping expired and then the oldest ones', () => {
		const limiter = new RateLimiter(1, 1000, 3);
		limiter.take('a', 0);
		limiter.take('b', 500);
		limiter.take('c', 600);
		limiter.take('d', 1200); // 'a' expired: dropped
		expect(limiter.size).toBe(3);
		expect(limiter.take('b', 1300)).toBeGreaterThan(0); // still limited
		limiter.take('e', 1300); // none expired: oldest ('b') dropped
		expect(limiter.size).toBe(3);
		expect(limiter.take('b', 1400)).toBe(0);
	});
});

// Through adapter-node's request conversion: an over-limit body that arrives in chunks while
// the client is still sending must still get its 413 (cancelling the body stream would
// destroy the connection first).
describe('POST /api/contact over a real HTTP connection', () => {
	async function withServer(run: (port: number) => Promise<void>) {
		const server = http.createServer(async (req, res) => {
			const request = await getRequest({
				request: req,
				base: 'http://localhost',
				bodySizeLimit: 512 * 1024
			});
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const response = await POST({ request, getClientAddress: () => '192.0.2.1' } as any);
			await setResponse(res, response);
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		try {
			await run((server.address() as AddressInfo).port);
		} finally {
			server.closeAllConnections();
			await new Promise((resolve) => server.close(resolve));
		}
	}

	function chunkedPost(port: number, chunks: string[]) {
		return new Promise<{ status: number; body: string }>((resolve, reject) => {
			const req = http.request(
				{
					host: '127.0.0.1',
					port,
					path: '/api/contact',
					method: 'POST',
					headers: { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' }
				},
				(res) => {
					let body = '';
					res.setEncoding('utf8');
					res.on('data', (c) => (body += c));
					res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
				}
			);
			req.on('error', reject);
			(async () => {
				for (const chunk of chunks) {
					req.write(chunk);
					await new Promise((r) => setTimeout(r, 5));
				}
				req.end();
			})();
		});
	}

	it('answers 413 to a chunked body over the limit', async () => {
		const message = 'x'.repeat(CONTACT_MAX_BODY_BYTES + 16 * 1024);
		const json = JSON.stringify({ ...valid, message });
		const chunks = json.match(/[\s\S]{1,8192}/g) ?? [];
		await withServer(async (port) => {
			const res = await chunkedPost(port, chunks);
			expect(res.status).toBe(413);
			expect(JSON.parse(res.body).error).toBeTruthy();
		});
		expect(sendMail).not.toHaveBeenCalled();
	});

	it('sends a chunked body within the limit', async () => {
		const json = JSON.stringify(valid);
		await withServer(async (port) => {
			const res = await chunkedPost(port, [json.slice(0, 10), json.slice(10)]);
			expect(res.status).toBe(200);
		});
		expect(sendMail).toHaveBeenCalledTimes(1);
	});
});
