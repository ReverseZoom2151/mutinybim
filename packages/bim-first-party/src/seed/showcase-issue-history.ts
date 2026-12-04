// SPDX-License-Identifier: Apache-2.0
import { issuedPackageScopePlan, type Command } from "@permitzip/bim-kernel";

/** Draw the real review planning state using deliberately unsigned synthetic evidence. */
export function showcaseIssueHistoryPlate(): readonly Command[] {
  const first = issuedPackageScopePlan({
    series: "demo-building", issueName: "Drawing review A", issuer: "demo-issuer",
    distribution: { purpose: "Coordination", recipientGroups: ["Project reviewers"] },
  });
  const next = issuedPackageScopePlan({ ...first.scope, issueName: "Drawing review B",
    supersedes: { slot: first.slot, receipt: "sha256:" + "a".repeat(64) } });
  return [
    { type: "create_sheet", sheetId: "sheet-g053-history", number: "G-053", name: "ISSUE HISTORY REVIEW",
      discipline: "general", group: "Coordination", sortOrder: 815 },
    { type: "create_text_note", itemId: "note-g053-history", ownerId: "sheet-g053-history", at: { x: 41, y: 58 }, width: 650,
      paragraphs: [
        { runs: [{ text: "SYNTHETIC ISSUE HISTORY • UNISSUED PLAN", bold: true }] },
        { runs: [{ text: `Slot ${first.slot} — ${first.scope.issueName}. Distribution scope: ${first.scope.distribution.recipientGroups.join(", ")}.` }] },
        { runs: [{ text: `Slot ${next.slot} — ${next.scope.issueName}. Supersedes exact slot ${first.slot}. The older packet is not overwritten.` }] },
        { runs: [{ text: "A local issuer signs the verified package index. Reopening its archive checks the signed original and independent review." }] },
        { runs: [{ text: "Changed-sheet scope: use revision-issue-review to see linked sheets. Review each disposition and the changed drawing index with the printable package." }] },
        { runs: [{ text: "This example selects issue scope only. It does not issue, send or grant access to any file." }] },
      ],
    },
  ];
}
