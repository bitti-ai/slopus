import { useLayoutEffect, useRef } from "react";

export interface BackNavigation { label: string; location: string; run: () => void }
export type BackNavigationChange = (navigation: BackNavigation | null) => void;

/** A mounted view temporarily supplies the application back button's action. */
export function useBackNavigation(onChange: BackNavigationChange | undefined, label: string | null, run: () => void, location = label) {
  const action = useRef(run);
  action.current = run;
  useLayoutEffect(() => {
    onChange?.(label && location ? { label, location, run: () => action.current() } : null);
    return () => onChange?.(null);
  }, [onChange, label, location]);
}
