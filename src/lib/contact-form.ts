// Limits and choices shared by the contact form (/about) and POST /api/contact.

export const CONTACT_MESSAGE_TYPES = [
	'General Inquiry',
	'Bug Report',
	'Feature Request',
	'Question',
	'Other'
] as const;

export type ContactMessageType = (typeof CONTACT_MESSAGE_TYPES)[number];

export const DEFAULT_CONTACT_MESSAGE_TYPE: ContactMessageType = 'General Inquiry';

/** Maximum length of each field, in characters (as counted by `maxlength`). */
export const CONTACT_FIELD_LIMITS = {
	name: 100,
	email: 254,
	message: 5000
} as const;
