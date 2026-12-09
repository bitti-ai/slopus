import { SliderNumberInput, GENERATION_STEPS_RANGE } from "./SliderNumberInput";
import { imageSettings } from "../../lib/imageSettings";
import { useEffect, useMemo, useState } from "react";
import { CHARACTER_SHEET_HEIGHTS, CHARACTER_SHEET_ORDER, CHARACTER_SHEET_VIEWS, characterSheetDimensions, characterSheetPresetHeight, characterSheetViewDimensions, characterSheetViewIndices, characterSheetViews, compileCharacterSheet, emptyCharacterSheetOptions, type CharacterSheetOptions } from "../../lib/characterSheet";
import type { ProjectAsset, ProjectConfig } from "../../lib/project";
import { ComboBox, InfoBar, ItemHeader, PropRow, ToggleSwitch } from "../ui";
import { Dismiss16, Sparkle16 } from "../ui/icons";
import { PromptTextField, type PromptReference } from "./PromptTextField";
import { TemplateDebugPrompt } from "./TemplateDebugPrompt";
import { generationStepsForTemplate } from "../../lib/settings";

export function CharacterSheetSettings({ config, source, references, missingLabel, defaultSteps, modelType, disabledReason, busy, initialOptions, onChange, onExecute, onClose }: {
  config: ProjectConfig; source: ProjectAsset; references: PromptReference[]; missingLabel: (id: string) => string;
  defaultSteps: number; disabledReason: string | null; busy: boolean;
  modelType?: string;
  initialOptions?: CharacterSheetOptions;
  onChange?: (options: CharacterSheetOptions) => void;
  onExecute: (options: CharacterSheetOptions) => void; onClose: () => void;
}) {
  const [options, setOptions] = useState<CharacterSheetOptions>(() => ({ ...emptyCharacterSheetOptions(), height: characterSheetDimensions(imageSettings(config).resolution)[0].height,
    steps: defaultSteps, seed: config.imageScene?.seed ?? -1, ...initialOptions, ...(initialOptions ? { height: characterSheetPresetHeight(initialOptions.height) } : {}),
    // Older submitted sheets always generated all four views.
    ...(initialOptions && !initialOptions.views ? { views: { closeUp: true, front: true, side: true, back: true } } : {}) }));
  useEffect(() => {
    if (initialOptions) setOptions({ ...initialOptions, height: characterSheetPresetHeight(initialOptions.height), views: initialOptions.views ?? { closeUp: true, front: true, side: true, back: true } });
  }, [initialOptions]);
  // Submitted snapshots store actual pixels; editable settings store preset heights.
  const dimensions = busy && initialOptions?.height !== undefined ? characterSheetViewDimensions(initialOptions.height)
    : characterSheetDimensions(imageSettings(config).resolution, options.height, modelType);
  const resolutionOptions = busy && initialOptions?.height !== undefined ? [{ value: initialOptions.height, label: `${initialOptions.height} px high` }]
    : CHARACTER_SHEET_HEIGHTS.map((height) => ({ value: height, label: `${characterSheetDimensions(imageSettings(config).resolution, height, modelType)[0].height} px high` }));
  const selectedViews = characterSheetViews(options);
  const indices = characterSheetViewIndices(options);
  const [error, setError] = useState<string | null>(null);
  const steps = generationStepsForTemplate(options.steps ?? defaultSteps, { modelType: modelType ?? "minimax-h3" });
  const compiled = useMemo(() => {
    try { return { views: compileCharacterSheet(config, source, "cache/character-sheet-preview/1.png", { ...options, steps }, modelType), error: null }; }
    catch (reason) { return { views: null, error: reason instanceof Error ? reason.message : String(reason) }; }
  }, [config, source, options, steps, modelType]);
  const validation = compiled.error;
  const update = <K extends keyof CharacterSheetOptions,>(field: K, value: CharacterSheetOptions[K]) => {
    const next = { ...options, [field]: value };
    setOptions(next); onChange?.(next); setError(null);
  };
  return <aside className="image-inspector image-template-settings" aria-label="Character sheet settings">
    <ItemHeader name="Character sheet" meta="Template" actions={<button type="button" className="icon-button" aria-label="Close template settings" data-tooltip="Back to image settings" onClick={onClose}><Dismiss16 aria-hidden="true" /></button>} />
    <form className="image-template-settings__form" onSubmit={(event) => {
      event.preventDefault();
      if (disabledReason || validation || busy) return;
      try { setError(null); onExecute({ ...options, steps }); }
      catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    }}>
      <div className="image-inspector__fields image-template-settings__fields">
        <p className="image-inspector__caption">Source: {source.name}</p>
        {CHARACTER_SHEET_VIEWS.map((view) => <PropRow key={view.id} label={view.label} htmlFor={`character-sheet-${view.id}`}
          tooltip={`Combine selected views into one image: a square waist-up close up and full-body front, side, or back views.${view.id === "front" ? " When enabled, the front view provides the outfit reference for other views; otherwise each view uses the source image." : ""}`}>
          <ToggleSwitch id={`character-sheet-${view.id}`} aria-label={view.label} checked={selectedViews[view.id]} disabled={busy}
            onChange={(checked) => update("views", { ...selectedViews, [view.id]: checked })} />
        </PropRow>)}
        <PropRow label="Resolution" htmlFor="character-sheet-resolution" tooltip="Width follows the selected view proportions."><ComboBox id="character-sheet-resolution" aria-label="Character sheet resolution" value={busy ? initialOptions?.height ?? options.height : options.height} disabled={busy}
          options={resolutionOptions} onChange={(height) => update("height", height)} /></PropRow>
        <p className="image-inspector__caption">Sheet size: {indices.reduce((width, index) => width + dimensions[index].width, 0)} × {dimensions[0].height} px.</p>
        <PropRow label="Steps" htmlFor="character-sheet-steps" tooltip="All selected views use the same step count."><SliderNumberInput id="character-sheet-steps" aria-label="Steps" {...GENERATION_STEPS_RANGE} required disabled={busy || modelType === "h3_image"}
          value={steps} onCommit={(steps) => update("steps", steps)} /></PropRow>
        <PropRow label="Seed" htmlFor="character-sheet-seed" tooltip="Use -1 for a random seed. All selected views use the same seed."><input id="character-sheet-seed" className="text-field" type="number" min="-1" max={Number.MAX_SAFE_INTEGER} step="1" required disabled={busy}
          value={Number.isNaN(options.seed) ? "" : options.seed} onChange={(event) => update("seed", event.target.valueAsNumber)} /></PropRow>
        <div className="image-inspector__area"><span tabIndex={0} data-tooltip="Use the prompt and references for clothing and other details. Leave it blank to keep the source appearance.">Prompt</span>
          <PromptTextField aria-label="Character sheet prompt" value={options.prompt} onChange={(value) => update("prompt", value)} references={references} missingLabel={missingLabel} disabled={busy} placeholder="Describe the character, clothing, accessories, style, or lighting…" />
        </div>
        {(validation || error) && <InfoBar severity="error" title="Couldn't prepare the template" message={validation ?? error ?? ""} />}
      </div>
      <div className="image-template-settings__footer">
        <TemplateDebugPrompt name="Character sheet" prompts={compiled.views ? CHARACTER_SHEET_ORDER.filter((index) => indices.includes(index)).map((index) => ({ label: CHARACTER_SHEET_VIEWS[index].label, prompt: compiled.views![index].prompt })) : []} />
        {disabledReason && <p className="image-inspector__caption">{disabledReason}</p>}
        <button type="submit" className="primary-button" disabled={Boolean(disabledReason || validation || busy)}><Sparkle16 aria-hidden="true" />{busy ? "Executing…" : "Execute"}</button>
      </div>
    </form>
  </aside>;
}
