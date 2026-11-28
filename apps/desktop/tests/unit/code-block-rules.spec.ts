import { expect, test } from "@playwright/test";
import { codeBlockCopyLabel, isFencedCodeBlock } from "../../src/features/conversation/code-block-rules";

test("a fenced block gets a copy button and inline code does not", () => {
  expect(isFencedCodeBlock("language-ts", "const a = 1;\n")).toBe(true);
  expect(isFencedCodeBlock(undefined, "line one\nline two")).toBe(true);
  // A word in a sentence, which markdown gives no language class and no newline.
  expect(isFencedCodeBlock(undefined, "npm test")).toBe(false);
  expect(isFencedCodeBlock("", "copy")).toBe(false);
});

test("the button says what it just did", () => {
  expect(codeBlockCopyLabel(false)).toBe("复制");
  expect(codeBlockCopyLabel(true)).toBe("已复制");
});
