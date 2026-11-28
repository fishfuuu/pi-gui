import { useCallback, useEffect, useRef, useState } from "react";
import { codeBlockCopyLabel } from "./code-block-rules";

/**
 * A fenced code block with one copy button. The text is what the user sees: nothing is added to or
 * stripped from it beyond the trailing newline markdown appends.
 */
export function CodeBlock({ className, text }: { readonly className?: string; readonly text: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = useCallback(() => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => undefined);
  }, [text]);

  return (
    <div className="message__code">
      <button
        aria-label="复制代码"
        className="message__code-copy"
        data-copied={copied ? "true" : undefined}
        data-testid="code-copy"
        onClick={copy}
        type="button"
      >
        {codeBlockCopyLabel(copied)}
      </button>
      <pre>
        <code className={className}>{text}</code>
      </pre>
    </div>
  );
}
