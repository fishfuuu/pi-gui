/**
 * Whether a `code` element from markdown is a fenced block or a word inside a sentence.
 *
 * Only fenced blocks get a copy button: putting one on every `inline` word would clutter the prose
 * and copy a fragment nobody meant to take.
 */
export function isFencedCodeBlock(className: string | undefined, text: string): boolean {
  if (className && /(^|\s)language-/.test(className)) return true;
  return text.includes("\n");
}

/** Spoken and hover text only: the button itself is the copy icon, matching the message actions. */
export function codeBlockCopyTitle(copied: boolean): string {
  return copied ? "已复制" : "复制代码";
}
