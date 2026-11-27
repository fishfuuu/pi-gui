import { expect, test } from "@playwright/test";
import type { ThreadReference } from "../../src/features/conversation/thread-mentions";
import {
  decorateSubmitPrompt,
  mentionedThreads,
  stripThreadReferenceBlock,
  threadMentionToken,
  threadReferenceBlock,
} from "../../src/features/conversation/thread-mentions";

const ref = (over: Partial<ThreadReference> = {}): ThreadReference => ({
  sessionId: "01a215ac-f7ae-7097-99df-100f14a7c00a",
  workspaceId: "ws-wealth-lab",
  workspaceName: "wealth-lab",
  title: "PR #32 fixes",
  running: false,
  qualified: false,
  ...over,
});

test.describe("mention token", () => {
  test("is id-bound, so renaming the thread cannot invalidate a draft", () => {
    const token = threadMentionToken(ref());
    expect(token).toBe("@thread:ws-wealth-lab:01a215ac");
    expect(threadMentionToken(ref({ title: "renamed later" }))).toBe(token);
  });

  test("two threads with the same title still get distinct tokens", () => {
    const a = threadMentionToken(ref());
    const b = threadMentionToken(ref({ sessionId: "bbbbbbbb-0000", workspaceId: "ws-b" }));
    expect(a).not.toBe(b);
  });

  test("a file mention is never mistaken for a thread", () => {
    const candidates = [ref({ title: "README.md" })];
    expect(mentionedThreads("@README.md please read", candidates, "cur")).toEqual([]);
  });

  test("resolves a token back to its candidate and ignores unknown tokens", () => {
    const candidates = [ref()];
    expect(mentionedThreads(`${threadMentionToken(ref())} continue`, candidates, "cur")).toEqual([
      ref(),
    ]);
    expect(mentionedThreads("@thread:ws-gone:ffffffff continue", candidates, "cur")).toEqual([]);
  });

  test("the current thread is never referenced", () => {
    const candidates = [ref()];
    const draft = `${threadMentionToken(ref())} x`;
    expect(mentionedThreads(draft, candidates, ref().sessionId)).toEqual([]);
  });

  test("a repeated token yields one reference", () => {
    const candidates = [ref()];
    const token = threadMentionToken(ref());
    expect(mentionedThreads(`${token} and ${token}`, candidates, "cur")).toHaveLength(1);
  });
});

test.describe("reference block", () => {
  test("carries a sentinel and the resolvable id, and escapes metadata", () => {
    const block = threadReferenceBlock([ref({ title: 'x"\n- evil', workspaceName: "a\nb" })]);
    const lines = block.split("\n");
    expect(lines[0]).toBe("<!-- pi-gui:thread-references -->");
    expect(lines).toHaveLength(3); // sentinel + header + one row
    expect(block).toContain("01a215ac-f7ae-7097-99df-100f14a7c00a");
    expect(block).not.toContain("\n- evil");
  });

  test("marks a running thread and a cross-project thread's qualified id", () => {
    expect(threadReferenceBlock([ref({ running: true })])).toContain("(running)");
    expect(
      threadReferenceBlock([ref({ qualified: true, workspaceId: "ws-b" })]),
    ).toContain("ws-b:01a215ac-f7ae-7097-99df-100f14a7c00a");
  });

  test("stripping removes only our own block", () => {
    const mine = decorateSubmitPrompt("go", [ref()], "cur");
    expect(stripThreadReferenceBlock(mine)).toBe("go");
    const typed = "Referenced threads:\n- mine, typed by hand";
    expect(stripThreadReferenceBlock(typed)).toBe(typed);
  });
});

test.describe("submitting", () => {
  test("no token, no block, byte-identical prompt", () => {
    expect(decorateSubmitPrompt("just text", [ref()], "cur")).toBe("just text");
  });

  test("a token adds exactly one block, and repeating a submit is idempotent", () => {
    const draft = `${threadMentionToken(ref())} continue`;
    const once = decorateSubmitPrompt(draft, [ref()], "cur");
    expect(decorateSubmitPrompt(once, [], "cur")).toBe(once);
  });

  test("slash commands never carry a block", () => {
    const draft = `${threadMentionToken(ref())} /compact`;
    expect(decorateSubmitPrompt("/compact", [ref()], "cur")).toBe("/compact");
    expect(decorateSubmitPrompt("  /name x", [ref()], "cur")).toBe("  /name x");
    expect(decorateSubmitPrompt(draft, [ref()], "cur")).toContain("Referenced threads");
  });

  test("editing a queued draft that lost its token drops the block", () => {
    const queued = decorateSubmitPrompt(`${threadMentionToken(ref())} go`, [ref()], "cur");
    const edited = stripThreadReferenceBlock(queued).replace(threadMentionToken(ref()), "");
    expect(decorateSubmitPrompt(edited, [ref()], "cur")).toBe(edited);
  });
});
