import { expect, test } from "@playwright/test";
import { codeBlockCopyTitle, isFencedCodeBlock } from "../../src/features/conversation/code-block-rules";

test("a fenced block gets a copy button and inline code does not", () => {
  expect(isFencedCodeBlock("language-ts", "const a = 1;\n")).toBe(true);
  expect(isFencedCodeBlock(undefined, "line one\nline two")).toBe(true);
  // A word in a sentence, which markdown gives no language class and no newline.
  expect(isFencedCodeBlock(undefined, "npm test")).toBe(false);
  expect(isFencedCodeBlock("", "copy")).toBe(false);
});

test("the button names itself for screen readers and on hover", () => {
  expect(codeBlockCopyTitle(false)).toBe("复制代码");
  expect(codeBlockCopyTitle(true)).toBe("已复制");
});
