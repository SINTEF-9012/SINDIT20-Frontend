import type { ModalSettings } from '@skeletonlabs/skeleton';

const HTML_ESCAPES: Record<string, string> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&#39;'
};

/** Text as HTML that shows it unchanged. */
export function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

/**
 * A confirmation dialog for the modal store that runs `onConfirm` only when the user confirms.
 * Title and message are plain text: Skeleton's modal renders both as HTML, so they are escaped
 * here (they may carry names users typed).
 */
export function confirmDialog(
	title: string,
	message: string,
	confirmText: string,
	onConfirm: () => void
): ModalSettings {
	return {
		type: 'confirm',
		title: escapeHtml(title),
		body: escapeHtml(message),
		buttonTextConfirm: confirmText,
		response: (confirmed: boolean) => {
			if (confirmed) onConfirm();
		}
	};
}
