/**
 * The backend's reasons for a node a publish, unpublish or push did not do (its `failed`, node
 * URI -> reason; backend develop d8c501f): fixed texts, never the connector's answer. A known
 * reason is shown with a short explanation of what it means for that action.
 */
export type DataspaceAction = 'publish' | 'unpublish' | 'push';

/** A node the answer names without a reason. */
export const NO_REASON = 'no reason given';

const AGREEMENTS_KEPT =
	'A consumer has an agreement on this asset: the offer is withdrawn, the agreement stays.';
const OWNED_ELSEWHERE =
	'Another dataspace or workspace published this asset on the connector; it is left as it is.';

const EXPLANATIONS: Record<DataspaceAction, Map<string, string>> = {
	publish: new Map([
		['owned by another dataspace or workspace', OWNED_ELSEWHERE],
		[
			'dataspace not running',
			"The dataspace's connector is not running: nothing was offered; publish again once it runs."
		]
	]),
	unpublish: new Map([
		['agreements kept', AGREEMENTS_KEPT],
		['not published', 'The connector held no offer of it.'],
		['owned by another dataspace or workspace', OWNED_ELSEWHERE],
		[
			'dataspace not running',
			"The dataspace's connector is not running: the offer is withdrawn at the dataspace's next sync."
		]
	]),
	push: new Map([
		['agreements kept', AGREEMENTS_KEPT],
		['owned by another dataspace or workspace', OWNED_ELSEWHERE],
		[
			'old offer not withdrawn',
			'The node is offered, but its earlier offer (under the old asset id) is still on the connector; push again to withdraw it.'
		]
	])
};

/**
 * The text shown for a reason the backend gave for `action`: a known one with its explanation,
 * any other as it is, none as `missing` ("no reason given").
 */
export function dataspaceReasonText(
	reason: string | undefined,
	action: DataspaceAction,
	missing: string = NO_REASON
): string {
	if (!reason) return missing;
	const explanation = EXPLANATIONS[action].get(reason);
	return explanation ? `${reason}. ${explanation}` : reason;
}

/** At most this many nodes are named in one message; the others are counted. */
const MAX_NAMED = 10;

/** One line per node, `"<uri>": <reason text>`, for a message (toasts keep the line breaks). */
export function reasonLines(
	entries: Iterable<[string, string | undefined]>,
	action: DataspaceAction
): string {
	const all = [...entries];
	const lines = all
		.slice(0, MAX_NAMED)
		.map(([uri, reason]) => `"${uri}": ${dataspaceReasonText(reason, action)}`);
	if (all.length > MAX_NAMED) lines.push(`and ${all.length - MAX_NAMED} more`);
	return lines.join('\n');
}
