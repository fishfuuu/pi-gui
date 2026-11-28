import { useCallback, useEffect, useRef, useState } from "react";
import { CopyIcon } from "../../ui/icons";
import { codeBlockCopyTitle } from "./code-block-rules";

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
        aria-label={codeBlockCopyTitle(copied)}
        className="message__code-copy"
        data-copied={copied ? "true" : undefined}
        data-testid="code-copy"
        onClick={copy}
        title={codeBlockCopyTitle(copied)}
        type="button"
      >
        <CopyIcon />
      </button>
      <pre>
        <code className={className}>{text}</code>
      </pre>
    </div>
  );
}
