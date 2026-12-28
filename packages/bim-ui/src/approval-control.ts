/**
 * The one marker every approval control carries.
 *
 * An approval control is anything a person uses to approve, decline, apply,
 * merge, sign or verify a change someone else proposed, or to change who has
 * to approve. Computer-use policy refuses any action on an element inside it,
 * so no agent can approve its own work by clicking. The marker is a fixed
 * attribute, not a label, so it does not change when the words do.
 *
 * Put it on the smallest element that holds every control of the decision.
 * A dialog or confirmation opened from it is drawn in a portal outside that
 * element, so mark its content as well.
 */
export const APPROVAL_CONTROL_ATTRIBUTE = "data-mutiny-approval-control";

/** Finds marked elements and anything inside them: `el.closest(APPROVAL_CONTROL_SELECTOR)`. */
export const APPROVAL_CONTROL_SELECTOR = `[${APPROVAL_CONTROL_ATTRIBUTE}]`;

/** What the marked control decides. Traces record it; policy refuses every kind the same way. */
export const APPROVAL_CONTROL_KINDS = [
  "agent-proposal",
  "assistant-approval",
  "branch-approval-rule",
  "branch-merge",
  "branch-protection",
  "change-order-answer",
  "copy-accept-back",
  "merge-approval",
  "provenance-override",
  "pull-request-merge",
  "pull-request-review",
  "requirement-verify",
  "responsibility",
  "sign-off",
] as const;

export type ApprovalControlKind = (typeof APPROVAL_CONTROL_KINDS)[number];

/** Spread onto the element that holds an approval decision: `<div {...approvalControl("merge-approval")}>`. */
export function approvalControl(kind: ApprovalControlKind): { readonly [APPROVAL_CONTROL_ATTRIBUTE]: ApprovalControlKind } {
  return { [APPROVAL_CONTROL_ATTRIBUTE]: kind };
}
