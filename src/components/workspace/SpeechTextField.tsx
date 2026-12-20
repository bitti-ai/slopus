import type { ComponentProps } from "react";
import { speechCues, splitSpeechCues } from "../../lib/speechCues";
import { PromptTextField, type PromptTokenFormat } from "./PromptTextField";

const cueFormat: PromptTokenFormat = {
  kind: "tag",
  split: splitSpeechCues,
  key: cue => cue.id,
  token: key => `[${key}]`,
};

export function SpeechTextField(props: Pick<ComponentProps<typeof PromptTextField>,
  "value" | "onChange" | "inputRef" | "aria-label" | "disabled" | "onCtrlEnter" | "maxLength" | "rows" | "placeholder">) {
  return <PromptTextField maxLength={30000} {...props} format={cueFormat} references={speechCues}
    referenceButtonLabel="Emotion & delivery" />;
}
