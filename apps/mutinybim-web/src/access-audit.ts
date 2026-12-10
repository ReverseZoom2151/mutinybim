import type { ShareRole, ShareRow, TeamGrant } from "./db";
import type { AnsweredInvitation } from "./model-invitations";

/** One way into the model, and the existing record that explains it. */
export type AccessReason =
  | { readonly kind: "owner"; readonly name: string; readonly email: string }
  | { readonly kind: "share"; readonly name: string; readonly email: string; readonly role: ShareRole; readonly since: string; readonly latestAcceptedAt?: string }
  | { readonly kind: "team"; readonly role: ShareRole; readonly since: string };

/** What the owner's "who can open this model" card shows. Read only, built from records the app already keeps. */
export interface AccessAudit {
  readonly reasons: readonly AccessReason[];
  /** Stored printed, issued and exported files. Everyone in `reasons` can download them. */
  readonly files: number;
  /** Answered, cancelled and replaced invitations, newest first. */
  readonly history: readonly Omit<AnsweredInvitation, "answered_by">[];
}

/**
 * Explains every current way into a model from the grant rows themselves.
 * A recorded invitation answer supplies context, not proof it created the
 * current grant. A share can outlive an ownership handover or be recreated.
 * Team grants are listed by role and date only:
 * the owner is not shown a team's name or members.
 */
export function accessAudit(owner: { readonly display_name: string; readonly email: string }, shares: readonly ShareRow[],
  teams: readonly TeamGrant[], history: readonly AnsweredInvitation[], files: number): AccessAudit {
  const accepted = new Map<string, AnsweredInvitation>();
  for (const invite of history) {
    if (invite.state !== "accepted" || !invite.answered_by) continue;
    const seen = accepted.get(invite.answered_by);
    if (!seen || seen.answered_at < invite.answered_at) accepted.set(invite.answered_by, invite);
  }
  const reasons: AccessReason[] = [{ kind: "owner", name: owner.display_name, email: owner.email }];
  for (const s of shares) {
    const invite = accepted.get(s.user_id);
    reasons.push({ kind: "share", name: s.display_name, email: s.email, role: s.role, since: s.created_at,
      ...(invite ? { latestAcceptedAt: invite.answered_at } : {}) });
  }
  for (const t of teams) reasons.push({ kind: "team", role: t.role, since: t.created_at });
  return { reasons, files, history: history.map(({ id, email, role, state, created_at, answered_at }) => ({ id, email, role, state, created_at, answered_at })) };
}
