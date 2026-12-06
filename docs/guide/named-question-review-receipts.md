# Named review receipts on coordination questions

Assign a question to a named person using the existing Questions workflow and record the PDF input with a digest-pinned document evidence anchor. The last attached PDF locator is the one shown for review. A PDF marked as pending OCR cannot stand in for direct evidence. No source file is opened by the review action.

A reviewer who already has model edit access can choose **Record my named review of this exact input** when clarifying or recording a decision. The model stores the precise request and the decision time from its server, along with the ordinary answer. A model viewer can see the assignment but does not gain the right to answer. Neither sending an ordinary answer, writing a chat mention, nor running as someone’s agent creates a named receipt.

Read `documents.reviewNamedQuestionAssignment(ctx, questionId)` for the current named assignment, PDF digest and page, and the standing of recorded responses. Use the same model revision the question is open on. An input pin covers the recorded PDF anchors, the question wording, and the versions of the anchored native records. A forward changes who is assigned, even if the question is eventually forwarded back to the original reviewer. Changing the inputs invalidates a response without reassigning anyone or rewriting the question’s ordinary status. Reopen the answer dialog and verify the current input before resubmitting if the assignment or input moved while it was open.

These are native project review records, not signed approvals, proof of access to an attachment, new guest permissions, or a mechanism to declare external organization membership, deadlines, receipt timestamps, or delegated responsibility.
