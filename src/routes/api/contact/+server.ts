import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { env } from '$env/dynamic/private';
import nodemailer from 'nodemailer';
import { lookup } from 'node:dns';
import {
	CONTACT_MAX_BODY_BYTES,
	buildContactMail,
	contactRateLimiter,
	parseRecipients,
	readBodyWithLimit,
	validateContact
} from '$lib/server/contact';

const NOT_AVAILABLE = 'The contact form is not available at the moment.';

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
	// The recipients come only from configuration; without them the form is off.
	const recipients = parseRecipients(env.CONTACT_RECIPIENTS);
	if (recipients.length === 0) {
		console.error('Contact form disabled: CONTACT_RECIPIENTS is not set');
		return json({ error: NOT_AVAILABLE }, { status: 503 });
	}

	const gmailUser = env.GMAIL_USER;
	const gmailAppPass = env.GMAIL_APP_PASSWORD;
	if (!gmailUser || !gmailAppPass) {
		console.error('Contact form disabled: GMAIL_USER or GMAIL_APP_PASSWORD is not set');
		return json({ error: NOT_AVAILABLE }, { status: 503 });
	}

	const raw = await readBodyWithLimit(request, CONTACT_MAX_BODY_BYTES);
	if (raw === null) {
		return json({ error: 'The message is too large.' }, { status: 413 });
	}

	let body: unknown;
	try {
		body = JSON.parse(raw);
	} catch {
		return json({ error: 'Invalid request.' }, { status: 400 });
	}

	const result = validateContact(body);
	if (!result.ok) {
		return json({ error: result.error }, { status: 400 });
	}

	const retryAfter = contactRateLimiter.take(getClientAddress());
	if (retryAfter > 0) {
		return json(
			{ error: 'Too many messages. Please try again later.' },
			{ status: 429, headers: { 'Retry-After': String(retryAfter) } }
		);
	}

	const { name, email } = result.fields;
	const { subject, text, html } = buildContactMail(result.fields);

	const transporter = nodemailer.createTransport({
		host: 'smtp.gmail.com',
		port: 587,
		secure: false,
		lookup: (hostname, options, callback) => lookup(hostname, { ...options, family: 4 }, callback),
		auth: {
			user: gmailUser,
			pass: gmailAppPass
		},
		connectionTimeout: 10000,
		socketTimeout: 10000
	});

	try {
		await transporter.sendMail({
			from: { name: 'SINDIT Contact', address: gmailUser },
			to: recipients,
			...(email ? { replyTo: { name, address: email } } : {}),
			subject,
			text,
			html
		});
	} catch (err) {
		console.error('Failed to send email:', err);
		return json({ error: 'Failed to send email. Please try again later.' }, { status: 500 });
	}

	return json({ success: true });
};
