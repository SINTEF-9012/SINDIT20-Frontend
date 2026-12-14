/**
 * The backend's reasons for a node a publish, unpublish or push did not do (its `failed`, node
 * URI -> reason; backend develop d8c501f): fixed texts, never the connector's answer. A known
 * reason is shown with a short explanation of what it means for that action.
 */
export type DataspaceAction = 'publish' | 'unpublish' | 'push';

/** A node the answer names without a reason (or a node not done that the answer doesn't name). */
export const NO_REASON = 'no reason given';

const AGREEMENTS_KEPT =
	'A consumer has an agreement on this asset: the offer is withdrawn, the agreement stays.';
/** The reason for an asset on the connector that another dataspace or workspace published. */
export const OWNED_ELSEWHERE = 'owned by another dataspace or workspace';

const OWNED_ELSEWHERE_TEXT =
	'Another dataspace or workspace published this asset on the connector; it is left as it is.';

const EXPLANATIONS: Record<DataspaceAction, Map<string, string>> = {
	publish: new Map([
		[OWNED_ELSEWHERE, OWNED_ELSEWHERE_TEXT],
		[
			'dataspace not running',
			"The dataspace's connector is not running: nothing was offered; publish again once it runs."
		]
	]),
	unpublish: new Map([
		['agreements kept', AGREEMENTS_KEPT],
		['not published', 'The connector held no offer of it.'],
		[OWNED_ELSEWHERE, OWNED_ELSEWHERE_TEXT],
		[
			'dataspace not running',
			"The dataspace's connector is not running: the offer is withdrawn at the dataspace's next sync."
		]
	]),
	push: new Map([
		['agreements kept', AGREEMENTS_KEPT],
		[OWNED_ELSEWHERE, OWNED_ELSEWHERE_TEXT],
		[
			// Backend B8.3: only assets and properties are offered; a node of another class listed
			// before stays on the published list, and every push reports it, until it is unpublished.
			'not publishable',
			"This node can't be offered (only assets and properties can): its offer is withdrawn, and unpublishing it removes it from the published list."
		],
		[
			'old offer not withdrawn',
			'The node is offered, but its earlier offer (under the old asset id) is still on the connector; push again to withdraw it.'
		]
	])
};

/**
 * The text shown for a reason the backend gave for `action`: a known one with its explanation,
 * any other as it is, none as "no reason given".
 */
export function dataspaceReasonText(reason: string | undefined, action: DataspaceAction): string {
	if (!reason) return NO_REASON;
	const explanation = EXPLANATIONS[action].get(reason);
	return explanation ? `${reason}. ${explanation}` : reason;
}

/**
 * One line per node, `"<uri>": <reason text>`, for a message (toasts keep the line breaks and
 * scroll a long message): every node, none left out.
 */
export function reasonLines(
	entries: Iterable<[string, string | undefined]>,
	action: DataspaceAction
): string {
	return [...entries]
		.map(([uri, reason]) => `"${uri}": ${dataspaceReasonText(reason, action)}`)
		.join('\n');
}
