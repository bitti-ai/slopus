import { ComboBox, type ComboBoxProps } from "../ui/ComboBox";

/** Inspector rows supply their own label. */
export function GeneratorSelector({ className = "", status, showLabel = true, ...props }: ComboBoxProps<string> & {
  status?: { state: string; label: string; detail: string };
  showLabel?: boolean;
}) {
  return <span className={`generator-runtime ${className}${status ? ` generator-runtime--${status.state}` : ""}`}>
    {showLabel && <span className="generator-runtime__label" aria-hidden="true">Generator:</span>}
    {status && <i role="img" aria-label={status.label} data-tooltip={status.detail} />}
    <ComboBox {...props} className="generator-template" />
  </span>;
}
