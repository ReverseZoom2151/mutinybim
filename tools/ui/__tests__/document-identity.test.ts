/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "@jest/globals";
import { makeDisposition, verdictFor } from "../action-retry-safety";
import {
  checkDocument,
  parseDocumentIdentity,
  readDocumentIdentity,
  type DocumentCheckResult,
  type DocumentIdentity,
} from "../document-identity";

const MAIN = "A1B2C3D4E5F60718293A4B5C6D7E8F90";
const LOADER = "0F1E2D3C4B5A69788796A5B4C3D2E1F0";
const FRAME = "FRAME000000000000000000000000001";
const FRAME_LOADER = "FLOAD00000000000000000000000001";

const page: DocumentIdentity = { mainFrameId: MAIN, loaderId: LOADER, url: "http://127.0.0.1:5173/editor?sheet=A-101" };
const inFrame: DocumentIdentity = {
  ...page,
  frame: { frameId: FRAME, loaderId: FRAME_LOADER, url: "http://127.0.0.1:5173/panel" },
};

function refusalOf(result: DocumentCheckResult): { code: string; message: string } {
  if (result.decision !== "refuse") throw new Error("expected a refusal");
  expect(result.delivery).toBe("not_delivered");
  return result;
}

describe("checkDocument", () => {
  it("passes the same loader with no change reported", () => {
    expect(checkDocument(page, { ...page })).toEqual({ decision: "allow", changes: [] });
  });

  it("refuses a new loader id as stale_document, and the loop looks again", () => {
    const result = checkDocument(page, { ...page, loaderId: "NEWLOADER0000000000000000000000" });
    expect(refusalOf(result).code).toBe("stale_document");
    if (result.decision !== "refuse") return;
    const verdict = verdictFor({
      action: { verb: "click" },
      outcome: result.outcome,
      disposition: makeDisposition(result.delivery),
    });
    expect(verdict.verdict).toBe("look_again");
  });

  it("refuses a reload to the same URL, since the loader is new", () => {
    expect(refusalOf(checkDocument(page, { ...page, loaderId: "RELOADED000000000000000000000000" })).code).toBe(
      "stale_document",
    );
  });

  it("refuses a replaced main frame", () => {
    expect(refusalOf(checkDocument(page, { ...page, mainFrameId: "OTHERMAIN0000000000000000000000" })).code).toBe(
      "stale_document",
    );
  });

  it("refuses an unread or missing id as not delivered, on either side", () => {
    const { loaderId: _dropped, ...noLoader } = page;
    expect(refusalOf(checkDocument(page, noLoader)).code).toBe("document_unread");
    expect(refusalOf(checkDocument(noLoader, page)).code).toBe("document_unread");
    const { mainFrameId: _gone, ...noMain } = page;
    expect(refusalOf(checkDocument(page, noMain)).code).toBe("document_unread");
    const { url: _url, ...noUrl } = page;
    expect(refusalOf(checkDocument(page, noUrl)).code).toBe("document_unread");
    // Two missing ids are never a match.
    expect(refusalOf(checkDocument(noLoader, noLoader)).code).toBe("document_unread");
  });

  it("reports a hash change but does not refuse it", () => {
    expect(checkDocument(page, { ...page, url: `${page.url}#grid-3` })).toEqual({
      decision: "allow",
      changes: [{ frame: "main", kind: "hash_change" }],
    });
  });

  it("reports a history push on the same loader but does not refuse it", () => {
    expect(checkDocument(page, { ...page, url: "http://127.0.0.1:5173/editor?sheet=A-102" })).toEqual({
      decision: "allow",
      changes: [{ frame: "main", kind: "history_push" }],
    });
  });

  it("never quotes a URL, which can carry a token", () => {
    const secret = { ...page, url: "http://127.0.0.1:5173/editor?token=s3cr3t" };
    const result = checkDocument(secret, { ...secret, loaderId: "NEWLOADER0000000000000000000000" });
    expect(refusalOf(result).message).not.toContain("s3cr3t");
  });

  describe("a frame action is bound to its own frame", () => {
    it("passes the same frame and loader", () => {
      expect(checkDocument(inFrame, { ...inFrame, frame: { ...inFrame.frame } })).toEqual({
        decision: "allow",
        changes: [],
      });
    });

    it("refuses another frame, even when the main document is the same", () => {
      const live = { ...inFrame, frame: { ...inFrame.frame, frameId: "FRAME000000000000000000000000002" } };
      expect(refusalOf(checkDocument(inFrame, live)).code).toBe("stale_document");
    });

    it("refuses the same frame with a new loader", () => {
      const live = { ...inFrame, frame: { ...inFrame.frame, loaderId: "FLOAD00000000000000000000000002" } };
      expect(refusalOf(checkDocument(inFrame, live)).code).toBe("stale_document");
    });

    it("refuses a frame action whose frame was not read back", () => {
      const { frame: _frame, ...live } = inFrame;
      expect(refusalOf(checkDocument(inFrame, live)).code).toBe("document_unread");
      const { loaderId: _l, ...frameNoLoader } = inFrame.frame ?? {};
      expect(refusalOf(checkDocument(inFrame, { ...inFrame, frame: frameNoLoader })).code).toBe("document_unread");
    });

    it("refuses a main frame action read back as a frame action", () => {
      expect(refusalOf(checkDocument(page, inFrame)).code).toBe("stale_document");
    });

    it("still checks the main frame", () => {
      const live = { ...inFrame, loaderId: "NEWLOADER0000000000000000000000" };
      expect(refusalOf(checkDocument(inFrame, live)).code).toBe("stale_document");
    });

    it("reports a hash change inside the frame", () => {
      const live = { ...inFrame, frame: { ...inFrame.frame, url: "http://127.0.0.1:5173/panel#tab-2" } };
      expect(checkDocument(inFrame, live)).toEqual({ decision: "allow", changes: [{ frame: "frame", kind: "hash_change" }] });
    });
  });
});

describe("reading the identity at the boundary", () => {
  const tree = {
    frameTree: {
      frame: { id: MAIN, loaderId: LOADER, url: "http://127.0.0.1:5173/editor", urlFragment: "#grid-3", mimeType: "text/html" },
      childFrames: [
        { frame: { id: "OTHER", loaderId: "OTHERLOADER", url: "http://127.0.0.1:5173/ad" } },
        {
          frame: { id: "PARENT", loaderId: "PARENTLOADER", url: "http://127.0.0.1:5173/p" },
          childFrames: [{ frame: { id: FRAME, loaderId: FRAME_LOADER, url: "http://127.0.0.1:5173/panel" } }],
        },
      ],
    },
  };

  it("reads the main frame from Page.getFrameTree, fragment included", () => {
    expect(readDocumentIdentity(tree)).toEqual({
      ok: true,
      identity: { mainFrameId: MAIN, loaderId: LOADER, url: "http://127.0.0.1:5173/editor#grid-3" },
    });
  });

  it("reads a nested frame's own ids", () => {
    const read = readDocumentIdentity(tree, FRAME);
    expect(read.ok && read.identity.frame).toEqual({
      frameId: FRAME,
      loaderId: FRAME_LOADER,
      url: "http://127.0.0.1:5173/panel",
    });
  });

  it("refuses a repeated child id and an empty loader even if both records agree", () => {
    const duplicate = { frameTree: { ...tree.frameTree, childFrames: [...tree.frameTree.childFrames, ...tree.frameTree.childFrames] } };
    const read = readDocumentIdentity(duplicate, FRAME);
    if (!read.ok) throw new Error("expected a readable main frame");
    expect(refusalOf(checkDocument(inFrame, read.identity)).code).toBe("document_unread");
    const empty = { ...page, loaderId: "" };
    expect(refusalOf(checkDocument(empty, empty)).code).toBe("document_unread");
  });

  it("leaves a frame that is not in the tree unread, so the check refuses it", () => {
    const seen = readDocumentIdentity(tree, FRAME);
    const live = readDocumentIdentity({ frameTree: { frame: tree.frameTree.frame } }, FRAME);
    if (!seen.ok || !live.ok) throw new Error("expected both reads to parse");
    expect(live.identity.frame).toEqual({ frameId: FRAME });
    expect(refusalOf(checkDocument(seen.identity, live.identity)).code).toBe("document_unread");
  });

  it("leaves a missing loader id unread rather than empty", () => {
    const read = readDocumentIdentity({ frameTree: { frame: { id: MAIN, url: "http://127.0.0.1:5173/" } } });
    expect(read.ok && read.identity).toEqual({ mainFrameId: MAIN, url: "http://127.0.0.1:5173/" });
  });

  it("refuses a reply that is not a frame tree", () => {
    const read = readDocumentIdentity({ frameTree: "nope" });
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.refusal.code).toBe("document_unread");
  });

  it("parses a stored record, accepts a field a newer driver adds, and refuses a bad id", () => {
    const stored = parseDocumentIdentity({ ...inFrame, readAt: 12 });
    expect(stored.ok && stored.identity).toEqual(inFrame);
    const bad = parseDocumentIdentity({ ...page, loaderId: 42 });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.refusal.code).toBe("document_unread");
      expect(bad.refusal.message).toContain("loaderId");
    }
    expect(parseDocumentIdentity({ ...page, loaderId: "" }).ok).toBe(false);
  });
});
