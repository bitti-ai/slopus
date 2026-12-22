import { useRef, type ReactNode, type RefObject } from "react";
import { Flyout } from "../ui";
import { ChevronDown14 } from "../ui/icons";

export function GenerationMenu({ control, open, onOpenChange, disabled, initialFocus, scene, children }: {
  control: RefObject<HTMLDivElement | null>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled?: boolean;
  initialFocus?: RefObject<HTMLInputElement | null>;
  scene?: boolean;
  children: ReactNode;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const label = scene ? "Scene generation actions" : "Generation options";
  return <>
    <button ref={trigger} type="button" className={`primary-button ${scene ? "scene" : "image"}-generation-options`}
      aria-label={label} aria-haspopup="dialog" aria-expanded={open} data-tooltip={label}
      disabled={disabled} onClick={() => onOpenChange(!open)}>
      <ChevronDown14 aria-hidden="true" style={{ transform: "rotate(180deg)" }} />
    </button>
    <Flyout open={open} anchor={trigger} matchWidthOf={control} placement="top" gap={8}
      aria-label={label} initialFocus={initialFocus} onClose={() => onOpenChange(false)}
      className={scene ? "scene-generation-actions" : "image-generation-options-panel"}>
      {children}
    </Flyout>
  </>;
}
