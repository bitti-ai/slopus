import { Fragment, useRef, type ReactNode } from "react";
import type { PromptSegment } from "../../lib/project";
import { ContentDialog } from "../ui";

/** The exact prompt the engine is sent, in a ContentDialog. Ctrl+A inside the
 *  prompt selects the prompt alone (not the whole window), so it can be
 *  copied in one go. */
export function DebugPromptDialog({ sceneTitle, segments, onClose, title = "Debug prompt", promptLabel = "The compiled MiniMax H3 prompt", controls, additionalFields = [] }: {
  sceneTitle: string;
  segments: PromptSegment[];
  onClose: () => void;
  title?: string;
  promptLabel?: string;
  controls?: ReactNode;
  additionalFields?: { label: string; value: string }[];
}) {
  const prompt = useRef<HTMLPreElement>(null);
  const fields = [{ label: promptLabel, segments }, ...additionalFields.map(({ label, value }) =>
    ({ label, segments: [{ kind: "brief" as const, value }] }))];

  return <ContentDialog title={title} closeText="Close" onClose={onClose} width={880} className="debug-prompt-dialog" initialFocus={prompt}>
    <p className="debug-prompt-dialog__scene">{sceneTitle}</p>
    {controls}
    {/* Render compiler segments directly to preserve the exact engine prompt. */}
    {fields.map((field, i) => <Fragment key={field.label}>
      {fields.length > 1 && <h3 className="debug-prompt-dialog__field">{field.label}</h3>}
      <pre
        ref={i === 0 ? prompt : undefined}
        tabIndex={0}
        className="compiled-prompt__text"
        aria-label={field.label}
        onKeyDown={(event) => {
          if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "a") return;
          event.preventDefault();
          const selection = window.getSelection();
          if (!selection) return;
          const range = document.createRange();
          range.selectNodeContents(event.currentTarget);
          selection.removeAllRanges();
          selection.addRange(range);
        }}
      >{field.segments.map((segment, index) =>
        <span key={index} className={`prompt-part prompt-part--${segment.kind}`}>{segment.value}</span>)}</pre>
    </Fragment>)}
  </ContentDialog>;
}
