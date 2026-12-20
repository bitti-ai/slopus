import { PropRow } from "../ui";
import { SliderNumberInput } from "./SliderNumberInput";

export function ImageSrCreativity({ value, onChange, disabled }: {
  value: number; onChange: (value: number) => void; disabled?: boolean;
}) {
  return <PropRow label="Creativity" value={value} defaultValue={4} resetLabel="Reset creativity"
    onReset={disabled ? undefined : () => onChange(4)}
    tooltip="Higher values let ImageSR generate more detail. Each frame is processed independently. The export resolution determines the scale.">
    <SliderNumberInput aria-label="ImageSR creativity" minimum={0} maximum={8} integer
      value={value} disabled={disabled} onCommit={onChange} />
  </PropRow>;
}
