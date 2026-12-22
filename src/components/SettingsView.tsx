import { musicDefaultSteps } from "../lib/music";
import { h3EncoderVariants, isSharedH3Field } from "../lib/h3Components";
import { invoke } from "@tauri-apps/api/core";
import { WeightQuantization } from "./WeightQuantization";
import { fileQuantization, matchingSources, sourceQuantization } from "../lib/quantization";
import { generatorOptions } from "./generatorOptions";
import { DEFAULT_VIDEO_SIGMA_SHIFT, DEFAULT_AUDIO_SIGMA_SHIFT, MIN_SIGMA_SHIFT, MAX_SIGMA_SHIFT, isSigmaShift, SAMPLER_LABELS, SCHEDULER_LABELS, type Sampler, type Scheduler } from "../lib/sampling";
import { AdditionalSafetensorsEditor } from "./AdditionalSafetensorsEditor";
import { GeneratorSharing } from "./GeneratorSharing";
import { OtherWeightsSettings } from "./OtherWeightsSettings";
import { GenerationPreviewSetting } from "./GenerationPreviewSetting";
import { H3ComponentSettings } from "./H3ComponentSettings";
import { AgentDock } from "./workspace/AgentDock";
import { useAgentPane } from "../lib/useAgentPane";
import { useShortcut } from "../lib/commands";
import { executeGeneratorCommands, type GeneratorCommand } from "../lib/agentGenerators";
import {
  Add20, Agent16, Agent16Filled, Agent20, Audio22, Back16, Check14, Check16, Check20, ChevronRight20, Delete16, Diagnostics16,
  Diagnostics16Filled, Download16, Download20, Error16, Error20, Flash20, Folder20, Gauge20, Gpu20, Image20, ModelFile20, More16,
  Options20, Palette16, Palette16Filled, Palette20, Refresh16, Refresh16Filled, Rename20, Reset16, Sparkle20, Spinner16,
  Spinner20, Steps20, TextFile20, Video16, Video16Filled, Video20, Worker16, Worker16Filled,
} from "./ui/icons";
import { WorkersSetting } from "./WorkersSettings";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { describeDiagnosticError, getMemoryLimits, revealDiagnosticLog, saveMemoryLimits, type MemoryLimits } from "../lib/diagnostics";
import { isTauri } from "../lib/persistence";
import { WeightSourcesEditor } from "./WeightSourcesEditor";
import { LoraEditor, LoraLibrary, TemplateLorasEditor } from "./LoraSettings";
import { OpenableCard } from "./OpenableCard";
import { TitleBar } from "./TitleBar";
import { effectiveLoras, downloadableTemplateLoras, loadLoras, subscribeLoras } from "../lib/loras";
import { chooseDownloadSource, retryWeightDownload, selectQuantization, type WeightGpu } from "../lib/weightDownloads";
import { getWeightDiscovery, startWeightDiscovery, subscribeWeightDiscovery } from "../lib/weightDiscovery";
import { getQueuedWeightDownloads, cancelWeightDownload, downloadTemplateWeights, getWeightDownloadState, refreshDownloadedWeights, removeTemplateWeights, subscribeWeightDownloads, updateWeightPath, weightDownloadProgress, type DownloadState } from "../lib/weightDownloads";
import { CHECKING_PROVIDERS, chooseEnginePath, getAgentModels, getEngineStatus, type ProviderStatus, type ModelStatus, type SlopfabStatus } from "../lib/runtime";
import {
  DRAMA3_MODEL_TYPE, EMPTY_ENGINE_SETTINGS, templateSamplingOptions, effectiveTemplateSampling, generatorPathFields, generatorModel, GENERATOR_MODELS, MOSS_MODEL_TYPE, FIBO_MODEL_TYPE, KREA_MODEL_TYPE,
  createGeneratorTemplate, defaultGeneratorTemplate,
  isEndpointProviderConfigured, loadAgentEndpointSettings,
  loadGeneratorTemplateSettings, saveAgentEndpointSettings, saveGeneratorTemplateSettings,
  isDownloadUrl, subscribeGeneratorTemplates, templateNeedsDownload, type WeightSource,
  loadDebugOptionsEnabled, saveDebugOptionsEnabled, subscribeDebugOptions,
  loadInferenceBackend, saveInferenceBackend, type AttentionMode, type InferenceBackend,
  type AgentEndpointSettings, type EndpointProviderId, type EndpointProviderSettings,
  type EnginePathField, type EnginePathId, type EngineSettings, type GeneratorTemplate, type GeneratorTemplateSettings,
} from "../lib/settings";
import { createProjectConfig, MAX_GENERATION_STEPS } from "../lib/project";
import { availableReferenceIconGenerators, loadReferenceIconAutomation, loadReferenceIconGeneratorId, referenceIconGenerator, saveReferenceIconAutomation, saveReferenceIconGeneratorId, subscribeReferenceIconAutomation } from "../lib/referenceIconSettings";
import { albumCoverGenerator, loadAlbumCoverGeneratorId, saveAlbumCoverGeneratorId } from "../lib/referenceIconSettings";
import { applyTheme, loadTheme, saveTheme, type ThemeChoice } from "../lib/theme";
import { runtimeLocationHint } from "../lib/platform";
import {
  ComboBox, ContextMenu, InfoBadge, InfoBar, NavItem, NavPane, ProgressBar, SettingsCard, SettingsExpander, SettingsGroup, SettingsRow,
  Splitter, TextField, ToggleSwitch, type InfoBarSeverity,
} from "./ui";

type PathState = "unset" | "checking" | "found" | "missing" | "download";

function pathState(field: EnginePathField, value: string, status: SlopfabStatus | null): PathState {
  if (!value.trim()) return "unset";
  if (isDownloadUrl(value)) return "download";
  if (!status) return "checking";
  const model: ModelStatus | undefined = status.models.find((item) => item.id === field.id);
  if (!model) return "checking";
  /* `available` is a file test on the Rust side, so a tokenizer FOLDER reads
     as unavailable even when it is perfectly fine. Don't call that missing. */
  if (!model.available && field.directory) return "found";
  return model.available ? "found" : "missing";
}

const stateLabel: Record<PathState, string> = {
  unset: "Not set",
  checking: "Checking…",
  found: "Found",
  missing: "Not found",
  download: "Download required",
};

/* Paths are long and the file name is the part that tells them apart, so the
   middle goes, not the end (Explorer does the same in narrow columns). */
export function middleEllipsis(text: string, max = 64): string {
  if (text.length <= max) return text;
  const tail = Math.ceil(max * 0.6);
  return `${text.slice(0, max - tail - 1)}…${text.slice(-tail)}`;
}

function templateSummary(template: GeneratorTemplate): string {
  const path = template.paths.transformer;
  const source = template.sources?.transformer?.find((entry) => entry.downloadedPath === path);
  const type = template.quantization?.transformer ?? (source ? sourceQuantization(source) : !isDownloadUrl(path) ? fileQuantization(path) : undefined);
  const precision = type ? ` · ${type}` : "";
  if (template.modelType === DRAMA3_MODEL_TYPE) return generatorModel(template.modelType).description + precision;
  const loras = downloadableTemplateLoras(effectiveLoras(template.loras, [], template.modelType));
  const pendingModels = generatorPathFields(template).some(({ id }) => isDownloadUrl(template.paths[id])
    || (!template.paths[id].trim() && (template.sources?.[id]?.length ?? 0) > 0));
  return `${template.defaultSteps} steps${precision}${loras.length && !pendingModels ? ` · Needs ${loras.map(({ name }) => name).join(", ")} LoRA${loras.length > 1 ? "s" : ""}` : ""}`;
}

const hasDownloadedWeights = (template: GeneratorTemplate) =>
  Object.entries(template.sources ?? {}).some(([id, sources]) => !isSharedH3Field(template.modelType, id) && sources.length > 0) || Boolean(template.additionalSafetensors?.length);

/* --- Shared pieces ---------------------------------------------------------- */

/* The one line that says what the weight downloader is doing, with its
   Cancel / Retry. It sits at the top of the page it concerns. */
function DownloadStatus({ state, templateName, onError }: { state: DownloadState; templateName?: string; onError: (message: string) => void }) {
  const text = state.error ?? (state.active
    ? state.phase === "preparing" ? "Preparing LoRA…"
      : `${state.completed}/${state.files} files · ${(state.downloaded / 1024 ** 3).toFixed(2)} GB${state.total ? ` / ${(state.total / 1024 ** 3).toFixed(2)} GB` : ""}`
    : state.preparePath ? "LoRA prepared" : "Download complete");
  return <div className="ui-settings-card settings-download-status" role="status">
    <span className="ui-settings-card__icon" aria-hidden="true">{state.error ? <Error20 /> : state.active ? <Download20 /> : <Check20 />}</span>
    <span className="ui-settings-card__text">
      <span className="ui-settings-card__header">{state.name ?? templateName}</span>
      <span className="ui-settings-card__description">{text}</span>
    </span>
    <span className="ui-settings-card__control">
      {state.active && state.phase !== "preparing" && <button type="button" className="secondary-button" onClick={() => void cancelWeightDownload().catch((reason) => onError(String(reason)))}>Cancel download</button>}
      {state.error && <button type="button" className="secondary-button" onClick={() => void retryWeightDownload()}>{state.phase === "preparing" ? "Retry preparation" : "Retry download"}</button>}
    </span>
  </div>;
}

/* --- Generator page --------------------------------------------------------- */

function LocalWeightSearch() {
  const search = useSyncExternalStore(subscribeWeightDiscovery, getWeightDiscovery);
  const running = search?.status === "running";
  let description = "Search local drives for missing template weights and link matching files.";
  if (running) description = search.cancelling ? "Cancelling search…" : "Follow or cancel the search in the work queue.";
  if (search?.status === "completed") description = `Search complete. Found ${search.found} new ${search.found === 1 ? "match" : "matches"}.`;
  if (search?.status === "cancelled") description = "Search cancelled. Slopus will try again on the next launch.";
  if (search?.status === "failed") description = `Search failed. ${search.error}`;
  return <SettingsCard icon={<Folder20 />} header="Local weights" description={<span role="status">{description}</span>}>
    <button type="button" className="secondary-button" disabled={running} onClick={() => void startWeightDiscovery("manual")}>
      {running ? "Searching…" : "Find local weights"}
    </button>
  </SettingsCard>;
}

function ReferenceIconSetting({ templates }: { templates: GeneratorTemplateSettings }) {
  const automation = useSyncExternalStore(subscribeReferenceIconAutomation, loadReferenceIconAutomation);
  const chosenId = useSyncExternalStore(subscribeReferenceIconAutomation, loadReferenceIconGeneratorId);
  const albumGeneratorId = useSyncExternalStore(subscribeReferenceIconAutomation, loadAlbumCoverGeneratorId);
  const available = availableReferenceIconGenerators(templates);
  const selected = referenceIconGenerator(templates, chosenId);
  const albumGenerator = albumCoverGenerator(templates, albumGeneratorId);
  return <SettingsGroup heading="Icons">
    <SettingsCard icon={<Sparkle20 />} header="Automatic reference icon generation">
      <ToggleSwitch checked={automation !== "disabled"} aria-label="Automatic reference icon generation" onChange={(on) => saveReferenceIconAutomation(on ? "ask" : "disabled")} />
    </SettingsCard>
    <SettingsCard icon={<Image20 />} header="Reference icon generator">
      <ComboBox aria-label="Reference icon generator" disabled={!available.length} value={selected?.id ?? ""} placeholder="No available generators"
        onChange={saveReferenceIconGeneratorId} options={generatorOptions(available)} />
    </SettingsCard>
    <SettingsCard icon={<Image20 />} header="Album cover generator">
      <ComboBox aria-label="Album cover generator" disabled={!available.length} value={albumGenerator?.id ?? ""} placeholder="No available generators"
        onChange={saveAlbumCoverGeneratorId} options={generatorOptions(available)} />
    </SettingsCard>
  </SettingsGroup>;
}

/* --- Appearance ------------------------------------------------------------------- */

const themeOptions: { value: ThemeChoice; label: string }[] = [
  { value: "system", label: "Use system setting" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

function AppearanceSetting() {
  const [choice, setChoice] = useState<ThemeChoice>(loadTheme);
  const pick = (next: ThemeChoice) => {
    setChoice(next);
    saveTheme(next);
    applyTheme(next);
  };
  return <SettingsCard icon={<Palette20 />} header="App theme" description="Select which app theme to display">
    <ComboBox aria-label="App theme" value={choice} onChange={pick} options={themeOptions} />
  </SettingsCard>;
}

/* --- Agents ------------------------------------------------------------------------ */

const endpointProviders: { id: EndpointProviderId; label: string; detail: string; icon: ReactNode; endpointPlaceholder: string; keyRequired: boolean }[] = [
  {
    id: "openrouter",
    label: "OpenRouter",
    detail: "Use models from openrouter.ai through its OpenAI-compatible API.",
    icon: <Agent20 />,
    endpointPlaceholder: "https://openrouter.ai/api/v1",
    keyRequired: true,
  },
  {
    id: "local",
    label: "Local OpenAI-compatible",
    detail: "Use a server on this computer or network that implements /models and /chat/completions.",
    icon: <Gpu20 />,
    endpointPlaceholder: "http://localhost:1234/v1",
    keyRequired: false,
  },
];

function PromptLlmSetting({ desktop }: { desktop: boolean }) {
  const [settings, setSettings] = useState<AgentEndpointSettings>(loadAgentEndpointSettings);
  const [models, setModels] = useState<Record<EndpointProviderId, string[]>>({ openrouter: [], local: [] });
  const [loading, setLoading] = useState<EndpointProviderId | null>(null);
  const [errors, setErrors] = useState<Partial<Record<EndpointProviderId, string>>>({});

  const update = (id: EndpointProviderId, field: keyof EndpointProviderSettings, value: string) => {
    setSettings((current) => {
      const next = { ...current, [id]: { ...current[id], [field]: value } };
      saveAgentEndpointSettings(next);
      return next;
    });
  };

  const discover = async (id: EndpointProviderId) => {
    setLoading(id);
    setErrors((current) => ({ ...current, [id]: undefined }));
    try {
      const found = await getAgentModels(id, settings[id]);
      setModels((current) => ({ ...current, [id]: found }));
      if (found.length === 0) setErrors((current) => ({ ...current, [id]: "The endpoint returned no models. You can still enter a model ID." }));
    } catch (reason) {
      setErrors((current) => ({ ...current, [id]: reason instanceof Error ? reason.message : String(reason) }));
    } finally {
      setLoading(null);
    }
  };

  return <SettingsGroup heading="Providers">
    <p className="settings-caption">Configured providers appear in Slop’s agent list. Endpoints and API keys stay on this computer.</p>
    {endpointProviders.map((provider) => {
      const value = settings[provider.id];
      const configured = isEndpointProviderConfigured(provider.id, value);
      const listId = `llm-models-${provider.id}`;
      return <SettingsExpander key={provider.id} className="llm-provider" icon={provider.icon} header={provider.label} description={provider.detail}
        control={<span className="llm-provider__status">{configured ? <><Check14 aria-hidden="true" /> Configured</> : "Not configured"}</span>}>
        <SettingsRow header="Endpoint">
          <TextField className="settings-field" aria-label={`${provider.label} endpoint`} value={value.endpoint} spellCheck={false} placeholder={provider.endpointPlaceholder} onChange={(next) => update(provider.id, "endpoint", next)} />
        </SettingsRow>
        <SettingsRow header="API key" description={provider.keyRequired ? undefined : "Optional"}>
          <TextField className="settings-field" type="password" aria-label={`${provider.label} API key`} value={value.apiKey} autoComplete="off" spellCheck={false} placeholder={provider.keyRequired ? "Required" : "Leave blank if not required"} onChange={(next) => update(provider.id, "apiKey", next)} />
        </SettingsRow>
        <SettingsRow header="Model">
          <TextField className="settings-field" list={listId} aria-label={`${provider.label} model`} value={value.model} spellCheck={false} placeholder="Select or enter a model ID" onChange={(next) => update(provider.id, "model", next)} />
          <datalist id={listId}>{models[provider.id].map((model) => <option value={model} key={model} />)}</datalist>
          <button type="button" className="secondary-button" disabled={!desktop || !value.endpoint.trim() || loading === provider.id} onClick={() => void discover(provider.id)} data-tooltip={desktop ? "Load models from this endpoint" : "Model discovery is available in the desktop app"}>
            {loading === provider.id ? <Spinner16 className="spin" /> : <Refresh16 />} Load models
          </button>
        </SettingsRow>
        {errors[provider.id] && <div className="settings-expander-message"><InfoBar severity="error" message={errors[provider.id]} /></div>}
      </SettingsExpander>;
    })}
  </SettingsGroup>;
}

/* --- Diagnostics ------------------------------------------------------------------- */

function memoryLimitMib(text: string, label: string) {
  const value = text.trim().replace(",", ".");
  if (!value) return null;
  const mib = Math.round(Number(value) * 1024);
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(value) || mib < 1 || mib > 0xffffffff) {
    throw new Error(`Enter a positive ${label} limit in GiB or clear the field for Auto.`);
  }
  return mib;
}

function MemoryLimitsSetting({ desktop }: { desktop: boolean }) {
  const [saved, setSaved] = useState<MemoryLimits>();
  const [vram, setVram] = useState("");
  const [ram, setRam] = useState("");
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    void getMemoryLimits().then((limits) => {
      if (disposed || !limits) return;
      setSaved(limits);
      setVram(limits.vramMib ? String(limits.vramMib / 1024) : "");
      setRam(limits.ramMib ? String(limits.ramMib / 1024) : "");
    }).catch((reason) => { if (!disposed) setError(describeDiagnosticError(reason)); });
    return () => { disposed = true; };
  }, [desktop]);

  const commit = async () => {
    if (!saved) return;
    setError(undefined);
    try {
      const limits = { vramMib: memoryLimitMib(vram, "VRAM"), ramMib: memoryLimitMib(ram, "RAM") };
      if (limits.vramMib === saved.vramMib && limits.ramMib === saved.ramMib) return;
      await saveMemoryLimits(limits);
      setSaved(limits);
    } catch (reason) { setError(describeDiagnosticError(reason)); }
  };
  const field = (label: string, value: string, onChange: (value: string) => void) => <label className="settings-memory-limit">
    {label}
    <TextField aria-label={`${label} limit (GiB)`} inputMode="decimal" width={76} placeholder="Auto" disabled={!saved}
      value={value} onChange={onChange} onBlur={() => void commit()}
      onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
  </label>;

  return <>
    <SettingsCard icon={<Gauge20 />} header="Memory limits (GiB)" description="Local CUDA only. Clear a field for Auto. Restart Slopus to apply changes.">
      {field("VRAM", vram, setVram)}
      {field("RAM", ram, setRam)}
    </SettingsCard>
    {error && <InfoBar severity="error" title="Memory limits" message={error} />}
  </>;
}

function DiagnosticsSetting({ desktop, status, onBackendChange }: { desktop: boolean; status: SlopfabStatus | null; onBackendChange: () => void }) {
  const [backend, setBackend] = useState(loadInferenceBackend);
  const cudaAvailable = status?.cudaAvailable === true;
  const debugEnabled = useSyncExternalStore(subscribeDebugOptions, loadDebugOptionsEnabled);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reveal = async () => {
    setOpening(true);
    setError(null);
    try {
      await revealDiagnosticLog();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setOpening(false);
    }
  };

  return <SettingsGroup>
    <SettingsCard icon={<Gpu20 />} header="GPU backend">
      <ComboBox aria-label="GPU backend" value={cudaAvailable ? backend : "vulkan"} disabled={!desktop || !cudaAvailable} onChange={(value) => {
        const next = value as InferenceBackend;
        saveInferenceBackend(next);
        setBackend(next);
        onBackendChange();
      }} options={[...(cudaAvailable ? [{ value: "cuda", label: "CUDA" }] : []), { value: "vulkan", label: "Vulkan" }]} />
    </SettingsCard>
    <MemoryLimitsSetting desktop={desktop} />
    <SettingsCard icon={<Options20 />} header="Enable debug options" description="Show Debug Prompt for scenes, images, music and speech, and Debug Icon Prompt in reference details">
      <ToggleSwitch checked={debugEnabled} aria-label="Enable debug options" onChange={saveDebugOptionsEnabled} />
    </SettingsCard>
    <SettingsCard icon={opening ? <Spinner20 className="spin" /> : <TextFile20 />} header="Show log file" actionIcon="external" disabled={!desktop || opening} onClick={() => void reveal()} />
    {error && <InfoBar severity="error" title="Couldn’t show the log file" message={error} onClose={() => setError(null)} />}
  </SettingsGroup>;
}

/* --- The page ------------------------------------------------------------------------ */

const TABS = [
  { id: "engine", label: "Generators", icon: Video16, selectedIcon: Video16Filled },
  { id: "workers", label: "Workers", icon: Worker16, selectedIcon: Worker16Filled },
  { id: "llms", label: "Agents", icon: Agent16, selectedIcon: Agent16Filled },
  { id: "appearance", label: "Appearance", icon: Palette16, selectedIcon: Palette16Filled },
  { id: "diagnostics", label: "Diagnostics", icon: Diagnostics16, selectedIcon: Diagnostics16Filled },
  { id: "updates", label: "Updates", icon: Refresh16, selectedIcon: Refresh16Filled },
] as const;
type TabId = (typeof TABS)[number]["id"];

const engineSeverity = (status: SlopfabStatus | null, desktop: boolean): InfoBarSeverity => {
  if (!desktop || !status || status.state === "demo") return "informational";
  if (status.state === "ready") return "success";
  if (status.state === "runtimeMissing") return "error";
  return "warning";
};

/* Settings is a page of the app window, below the title bar the shell draws:
   a 280px navigation pane with Back at its top, and a content column that
   reads like Windows Settings — a 28px title (a breadcrumb on sub-pages) over
   groups of one-setting-per-row cards. */
export interface SettingsNavigation { templateId: string; loraId?: string; otherWeightId?: string }
const modelPageLabel = (model: string) => model === "other" ? "Other" : model === MOSS_MODEL_TYPE ? "MOSS" : GENERATOR_MODELS.find(({ value }) => value === model)?.label ?? model;
const modelPageOrder = (id: string) => {
  const model = GENERATOR_MODELS.find(({ value }) => value === id);
  return model?.videoGeneration ? 0 : model?.musicGeneration || id === DRAMA3_MODEL_TYPE ? 2 : model?.imageGeneration ? 1 : 3;
};

export function SettingsView({ onClose, onProjects, updates, initialTab = "engine", titleBarActions, navigation, providers = CHECKING_PROVIDERS }: {
  onClose: () => void; onProjects?: () => void; updates?: ReactNode; initialTab?: TabId;
  /** App-wide title-bar buttons (the work queue), after Settings' own. */
  titleBarActions?: ReactNode;
  navigation?: SettingsNavigation;
  providers?: ProviderStatus[];
}) {
  /* The engine first: this screen exists because those paths have to be set
     before anything can be rendered. */
  const [tab, setTab] = useState<TabId>(initialTab);
  const [agentOpen, setAgentOpen] = useState(false);
  const [agentBusy, setAgentBusy] = useState(false);
  const agentPane = useAgentPane("settings.agent");
  const agentToggle = useRef<HTMLButtonElement>(null);
  const agentPaneRef = useRef<HTMLElement>(null);
  const [agentRecord] = useState(() => ({ folderPath: "", config: createProjectConfig({
    name: "Settings", prompt: "", aspectRatio: "16:9", resolution: "768p", targetDurationSeconds: 30,
  }) }));
  const toggleAgent = () => {
    setAgentOpen(!agentOpen);
    if (!agentOpen) requestAnimationFrame(() => (agentPaneRef.current?.querySelector<HTMLElement>("textarea:not(:disabled)")
      ?? agentPaneRef.current?.querySelector<HTMLElement>("button:not(:disabled)"))?.focus());
    else if (agentPaneRef.current?.contains(document.activeElement)) agentToggle.current?.focus();
  };
  useShortcut("Ctrl+Shift+A", toggleAgent, { allowInInput: true });
  const page = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const subpageHeading = useRef<HTMLHeadingElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const returnFocus = useRef<string | null>(null);
  const focusName = useRef(false);
  useEffect(() => { page.current?.focus(); }, []);
  const [templateSettings, setTemplateSettings] = useState<GeneratorTemplateSettings>(() => loadGeneratorTemplateSettings());
  const downloadState = useSyncExternalStore(subscribeWeightDownloads, getWeightDownloadState);
  const queuedDownloads = useSyncExternalStore(subscribeWeightDownloads, getQueuedWeightDownloads);
  const downloadPercent = downloadState ? weightDownloadProgress(downloadState) : 0;
  const [modelPage, setModelPage] = useState<string | null>(null);
  const [h3AdvancedPage, setH3AdvancedPage] = useState(false);
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [editingLoraId, setEditingLoraId] = useState<string | null>(null);
  useEffect(() => {
    if (!navigation) return;
    setTab("engine");
    setH3AdvancedPage(false);
    const template = loadGeneratorTemplateSettings().templates.find((template) => template.id === navigation.templateId);
    const lora = loadLoras().find((entry) => entry.id === navigation.loraId);
    setModelPage(navigation.otherWeightId ? "other" : template?.modelType ?? (lora ? lora.modelType ?? "minimax-h3" : null));
    setEditingTemplateId(template?.id ?? null);
    setEditingLoraId(lora?.id ?? null);
  }, [navigation]);
  const [showAdvancedOptions, setShowAdvancedOptions] = useState(false);
  const [editingPath, setEditingPath] = useState<EnginePathId | null>(null);
  const [pathMenu, setPathMenu] = useState<{ field: EnginePathField; anchor: HTMLElement } | null>(null);
  const [status, setStatus] = useState<SlopfabStatus | null>(null);
  const probeRevision = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const desktop = isTauri();

  const defaultTemplate = defaultGeneratorTemplate(templateSettings);
  const editingTemplate = templateSettings.templates.find((template) => template.id === editingTemplateId);
  const selectedTemplate = editingTemplate ?? defaultTemplate;
  const [, refreshSampling] = useState(0);
  useEffect(() => subscribeLoras(() => refreshSampling((revision) => revision + 1)), []);
  const samplingOptions = templateSamplingOptions(selectedTemplate);
  const sampling = effectiveTemplateSampling(selectedTemplate);
  const nonEuler = sampling.sampler !== "default" && sampling.sampler !== "euler";
  const settings = selectedTemplate.paths;
  const downloadedPathsKey = JSON.stringify(Object.values(selectedTemplate.sources ?? {}).flatMap((sources) => sources.map(({ downloadedPath }) => downloadedPath)));
  const downloading = downloadState?.active && downloadState.templateId === selectedTemplate.id;
  const [devices, setDevices] = useState<WeightGpu[]>([]);
  useEffect(() => {
    if (!desktop || !editingTemplateId) return;
    let active = true;
    void invoke<WeightGpu[]>("weight_download_hardware").then((result) => {
      if (active && Array.isArray(result)) setDevices(result);
    }).catch(() => { /* Unknown hardware uses the smallest eligible download. */ });
    return () => { active = false; };
  }, [desktop, editingTemplateId]);
  const generatorSections = [
    { id: "generators", title: "Generators", templates: templateSettings.templates.filter((template) => template.modelType === modelPage && !templateNeedsDownload(template)) },
    { id: "downloadable-generators", title: "Available to download", templates: templateSettings.templates.filter((template) => template.modelType === modelPage && templateNeedsDownload(template)) },
  ];

  useEffect(() => { setShowAdvancedOptions(false); setEditingPath(null); setPathMenu(null); }, [editingTemplateId]);

  useEffect(() => subscribeGeneratorTemplates(() => setTemplateSettings(loadGeneratorTemplateSettings())), []);
  useEffect(() => {
    const refresh = () => { void refreshDownloadedWeights().catch((reason) => setError(String(reason))); };
    refresh();
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 5000);
    return () => { window.removeEventListener("focus", refresh); window.clearInterval(timer); };
  }, []);

  const probe = useCallback((paths?: EngineSettings) => {
    const revision = ++probeRevision.current;
    void getEngineStatus(paths, selectedTemplate).then((next) => {
      if (revision === probeRevision.current) setStatus(next);
    }).catch(() => {
      if (revision === probeRevision.current) setStatus(null);
    });
  }, [selectedTemplate.modelType, selectedTemplate.attention, selectedTemplate.loras, selectedTemplate.mode, selectedTemplate.additionalSafetensors, selectedTemplate.motionCache, selectedTemplate.referenceCache]);

  /* Saved on every keystroke — there is no Save button here, so a half-typed
     path must never be the reason generation is still broken after a restart.
     The probe is deliberately NOT per keystroke: it touches the disk and loads
     the engine library. It runs when a field is left or a path is picked. */
  const update = (id: EnginePathId, value: string) => {
    setTemplateSettings((current) => {
      const next = {
        ...current,
        templates: current.templates.map((template) => template.id === selectedTemplate.id
          ? updateWeightPath(template, id, value)
          : template),
      };
      saveGeneratorTemplateSettings(next);
      return next;
    });
  };

  const quantizationKey = JSON.stringify(selectedTemplate.quantization);
  useEffect(() => { probe(settings); }, [probe, editingTemplateId, templateSettings.defaultTemplateId, downloadState?.completed, downloadedPathsKey, quantizationKey]);

  const updateSources = (id: EnginePathId, sources: WeightSource[]) => {
    const current = loadGeneratorTemplateSettings();
    const next = { ...current, templates: current.templates.map((template) => {
      if (template.id !== selectedTemplate.id) return template;
      const path = template.paths[id];
      const nextPath = !path || isDownloadUrl(path) ? (sources.find((source) => source.url === path)?.url ?? sources[0]?.url ?? "") : path;
      return { ...template, paths: { ...template.paths, [id]: nextPath }, sources: { ...template.sources, [id]: sources } };
    }) };
    saveGeneratorTemplateSettings(next);
    setTemplateSettings(next);
  };

  /* A new page opens at its top; a sub-page takes focus on its title (or on
     the name of a generator that was just created), and going back returns
     focus to the card that opened it. */
  useEffect(() => { if (body.current) body.current.scrollTop = 0; }, [tab, editingTemplateId, modelPage, h3AdvancedPage]);
  useEffect(() => {
    if (h3AdvancedPage) { subpageHeading.current?.focus(); return; }
    if (editingTemplateId) {
      if (focusName.current) { focusName.current = false; nameField.current?.focus(); nameField.current?.select(); }
      else subpageHeading.current?.focus();
      return;
    }
    const ref = returnFocus.current;
    returnFocus.current = null;
    const opener = ref && [...(body.current?.querySelectorAll<HTMLElement>("[data-open-ref]") ?? [])].find((element) => element.dataset.openRef === ref);
    if (opener) opener.focus();
    else if (modelPage) subpageHeading.current?.focus();
  }, [editingTemplateId, modelPage, h3AdvancedPage]);

  const openTemplate = (id: string) => { returnFocus.current = `template:${id}`; setH3AdvancedPage(false); setModelPage(templateSettings.templates.find((template) => template.id === id)!.modelType); setEditingTemplateId(id); };
  const leaveTemplate = () => { setModelPage(editingTemplate?.modelType ?? modelPage); setEditingTemplateId(null); };
  const leaveModel = () => { returnFocus.current = `model:${editingTemplate?.modelType ?? modelPage}`; setH3AdvancedPage(false); setEditingTemplateId(null); setModelPage(null); };
  const leaveAdvanced = () => { returnFocus.current = "h3-advanced"; setH3AdvancedPage(false); };

  const browse = async (field: EnginePathField) => {
    setError(null);
    try {
      const picked = await chooseEnginePath(field);
      if (!picked) return;
      update(field.id, picked);
      probe({ ...settings, [field.id]: picked });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const clearAll = () => {
    setTemplateSettings((current) => {
      const next = {
        ...current,
        templates: current.templates.map((template) => template.id === selectedTemplate.id
          ? { ...template, paths: { ...EMPTY_ENGINE_SETTINGS }, sources: {}, quantization: undefined }
          : template),
      };
      saveGeneratorTemplateSettings(next);
      return next;
    });
    probe({ ...EMPTY_ENGINE_SETTINGS });
  };

  const updateTemplate = (updates: Partial<Pick<typeof selectedTemplate, "sampler" | "scheduler" | "kreaVariant" | "videoVaeId" | "audioVaeId" | "editingModel" | "modelType" | "name" | "defaultSteps" | "videoSigmaShift" | "audioSigmaShift" | "attention" | "motionCache" | "referenceCache" | "loras" | "mode" | "additionalSafetensors">>) => {
    setTemplateSettings((current) => {
      const next = {
        ...current,
        templates: current.templates.map((template) => template.id === selectedTemplate.id ? { ...template, ...updates } : template),
      };
      saveGeneratorTemplateSettings(next);
      return next;
    });
  };

  const addTemplate = () => {
    const created = createGeneratorTemplate(`Generator ${templateSettings.templates.length + 1}`, modelPage ?? undefined);
    setTemplateSettings((current) => {
      const next = { ...current, templates: [...current.templates, created] };
      saveGeneratorTemplateSettings(next);
      return next;
    });
    focusName.current = true;
    returnFocus.current = `template:${created.id}`;
    setEditingTemplateId(created.id);
  };

  const removeTemplate = (id: string) => {
    const template = templateSettings.templates.find((template) => template.id === id);
    if (template && hasDownloadedWeights(template)) {
      void removeTemplateWeights(id).catch((reason) => setError(String(reason)));
      return;
    }
    if (templateSettings.templates.length <= 1) return;
    const remaining = templateSettings.templates.filter((template) => template.id !== id);
    const next: GeneratorTemplateSettings = {
      ...templateSettings,
      templates: remaining,
      defaultTemplateId: id === templateSettings.defaultTemplateId ? remaining[0].id : templateSettings.defaultTemplateId,
    };
    setTemplateSettings(next);
    saveGeneratorTemplateSettings(next);
    if (editingTemplateId === id) setEditingTemplateId(null);
  };

  const makeDefault = (id: string) => {
    if (templateSettings.templates.some((template) => template.id === id && templateNeedsDownload(template))) return;
    const next = { ...templateSettings, defaultTemplateId: id };
    setTemplateSettings(next);
    saveGeneratorTemplateSettings(next);
  };

  const missing = generatorPathFields(selectedTemplate).filter((field) => field.required && pathState(field, settings[field.id], status) !== "found");
  const tabHistory = useRef<{ tab: TabId; modelPage: string | null; editingTemplateId: string | null; h3AdvancedPage: boolean }[]>([]);
  const selectTab = (id: TabId) => {
    if (id === tab && !modelPage) return;
    tabHistory.current.push({ tab, modelPage, editingTemplateId, h3AdvancedPage });
    setTab(id);
    setH3AdvancedPage(false);
    setEditingTemplateId(null);
    setEditingLoraId(null);
    setModelPage(null);
  };
  const back = () => {
    if (h3AdvancedPage) return leaveAdvanced();
    if (editingTemplateId) return leaveTemplate();
    if (tab === "engine" && modelPage) return leaveModel();
    const previous = tabHistory.current.pop();
    if (!previous) return onClose();
    setTab(previous.tab);
    setModelPage(previous.modelPage);
    setEditingTemplateId(previous.editingTemplateId);
    setH3AdvancedPage(previous.h3AdvancedPage);
  };

  useShortcut("Alt+ArrowLeft", back, { allowInInput: true });

  const downloadStatus = downloadState && <DownloadStatus state={downloadState} onError={setError}
    templateName={templateSettings.templates.find((template) => template.id === downloadState.templateId)?.name} />;

  const quantizationPicker = (id: EnginePathId, label: string) => {
    if (id === "tokenizer") return null;
    const sharedEncoder = id === "textEncoder" && isSharedH3Field(selectedTemplate.modelType, id);
    const sources = sharedEncoder ? h3EncoderVariants(templateSettings.h3Components!) : selectedTemplate.sources?.[id] ?? [];
    return <WeightQuantization label={label} path={settings[id]} sources={sources} autoSources={selectedTemplate.sources?.[id]} devices={devices} value={selectedTemplate.quantization?.[id]}
      disabled={Boolean(downloading || editingPath === id || queuedDownloads.some((item) => item.templateId === selectedTemplate.id))}
      onChange={(choice) => {
        const current = loadGeneratorTemplateSettings();
        saveGeneratorTemplateSettings({ ...current, templates: current.templates.map((template) => template.id === selectedTemplate.id
          ? selectQuantization(template, id, choice, devices) : template) });
        setTemplateSettings(loadGeneratorTemplateSettings());
      }} />;
  };

  const pathCard = (field: EnginePathField) => {
    const value = settings[field.id];
    const displayPath = isDownloadUrl(value)
      ? chooseDownloadSource(matchingSources(selectedTemplate.sources?.[field.id], selectedTemplate.quantization?.[field.id]), devices)?.url ?? value
      : value;
    const state = pathState(field, value, status);
    const fieldDownload = downloading && downloadState?.field === field.id ? downloadState : null;
    const filePercent = fieldDownload?.total ? Math.floor(100 * fieldDownload.downloaded / fieldDownload.total) : undefined;
    const editing = editingPath === field.id;
    const description = editing
      ? <input
          id={`engine-${field.id}`}
          className="text-field settings-path__input"
          aria-label={field.label}
          value={value}
          spellCheck={false}
          autoFocus
          placeholder={field.directory ? "Folder on this computer or download URL" : "Local path or download URL"}
          onChange={(event) => update(field.id, event.target.value)}
          onBlur={() => { probe(settings); setEditingPath(null); }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== "Escape") return;
            event.preventDefault();
            event.currentTarget.blur();
          }}
        />
      : fieldDownload
        ? <>{filePercent === undefined ? "Downloading…" : `Downloading · ${filePercent}%`}<ProgressBar className="settings-progress" value={filePercent} aria-label={`Downloading ${field.label}`} /></>
        : displayPath.trim() ? <span className="settings-path__value" data-tooltip={displayPath}>{middleEllipsis(displayPath)}</span> : "Not set";
    return <div className={`settings-path settings-path--${state}`} key={field.id}>
      <SettingsCard
        icon={field.directory ? <Folder20 /> : <ModelFile20 />}
        header={<>{field.label}{!field.required && <span className="settings-path__optional"> (optional)</span>}</>}
        description={description}
      >
        {quantizationPicker(field.id, field.label)}
        {state !== "unset" && <span className="settings-path__state" data-tooltip={state === "found" ? "Found" : undefined}>
          {state === "found" ? <Check16 aria-hidden="true" /> : state === "missing" ? <Error16 aria-hidden="true" /> : null}
          <span className={state === "found" ? "sr-only" : undefined}>{stateLabel[state]}</span>
        </span>}
        <button type="button" className="secondary-button" onClick={() => void browse(field)} disabled={!desktop || Boolean(downloading)}
          aria-label={`Browse for ${field.label}`} data-tooltip={desktop ? undefined : "Browsing for files is available in the desktop app"}>
          Browse…
        </button>
        <button type="button" className="icon-button" aria-label={`More options for ${field.label}`} data-tooltip="More options" aria-haspopup="menu"
          disabled={Boolean(downloading)} onClick={(event) => setPathMenu({ field, anchor: event.currentTarget })}>
          <More16 />
        </button>
      </SettingsCard>
      {showAdvancedOptions && <WeightSourcesEditor label={field.label} tokenizer={field.id === "tokenizer"} sources={selectedTemplate.sources?.[field.id] ?? []} disabled={Boolean(downloading)} onChange={(sources) => updateSources(field.id, sources)} />}
    </div>;
  };

  const generatorEditor = editingTemplate && <>
    <GeneratorSharing key={`sharing:${selectedTemplate.id}`} templates={[selectedTemplate]}>{({ exportButton }) => <div className="settings-page__actions">
      {templateNeedsDownload(selectedTemplate) && <button type="button" className="primary-button" disabled={!desktop || downloading || queuedDownloads.some((item) => item.templateId === selectedTemplate.id)} onClick={() => void downloadTemplateWeights(selectedTemplate.id)}><Download16 /> {queuedDownloads.some((item) => item.templateId === selectedTemplate.id) ? "Queued for download" : "Download weights"}</button>}
      <button type="button" className="secondary-button" disabled={Boolean(downloading)} onClick={clearAll}><Reset16 /> Clear generator paths</button>
      <div className="settings-page__actions-end">{exportButton}</div>
    </div>}</GeneratorSharing>
    {downloadStatus}
    <InfoBar severity={engineSeverity(status, desktop)} title={engineHeadline(status, desktop)} message={<>
      {engineDetail(status, desktop, missing.length)}
      {status?.platform && <span className="settings-status__platform"> <b>Platform</b> <span>{status.platform}</span></span>}
    </>} />

    <SettingsGroup heading="General">
      <SettingsCard icon={<Rename20 />} header="Name">
        <input ref={nameField} className="text-field settings-field" aria-label="Generator name" value={selectedTemplate.name} onChange={(event) => updateTemplate({ name: event.target.value })} onBlur={() => { if (!selectedTemplate.name.trim()) updateTemplate({ name: "Untitled generator" }); }} />
      </SettingsCard>
      <SettingsCard icon={<Video20 />} header="Model" description={generatorModel(selectedTemplate.modelType).description}>
        <ComboBox aria-label="Generator model" value={selectedTemplate.modelType} options={[
          ...GENERATOR_MODELS,
          ...(!GENERATOR_MODELS.some(({ value }) => value === selectedTemplate.modelType) ? [{ value: selectedTemplate.modelType, label: selectedTemplate.modelType }] : []),
        ]} onChange={(modelType) => updateTemplate({ modelType, editingModel: generatorModel(modelType).imageEditing, kreaVariant: undefined, sampler: undefined, scheduler: undefined, ...(modelType === "ideogram4.6" || modelType === "h3_image" || modelType === MOSS_MODEL_TYPE || modelType === FIBO_MODEL_TYPE || modelType === KREA_MODEL_TYPE || generatorModel(modelType).musicGeneration ? { mode: "prompt", attention: "flash2", defaultSteps: modelType === "ideogram4.6" ? 12 : modelType === "h3_image" ? 6 : modelType === KREA_MODEL_TYPE ? 8 : generatorModel(modelType).musicGeneration ? musicDefaultSteps(modelType) : modelType === FIBO_MODEL_TYPE ? 4 : 50, motionCache: false, loras: [], audioSigmaShift: undefined, ...(modelType === "ideogram4.6" || modelType === "h3_image" || modelType === FIBO_MODEL_TYPE || generatorModel(modelType).musicGeneration ? { videoSigmaShift: undefined } : {}) } : {}) })} />
      </SettingsCard>
      {selectedTemplate.modelType === KREA_MODEL_TYPE && <SettingsCard icon={<Steps20 />} header="Sampling defaults" description="Match the recipe to your transformer weights. Raw uses CFG 3.5 and a resolution-dependent sigma shift; Turbo uses CFG 0.">
        <ComboBox aria-label="Krea sampling defaults" value={selectedTemplate.kreaVariant ?? "turbo"}
          options={[{ value: "turbo", label: "Turbo" }, { value: "raw", label: "Raw" }]}
          onChange={(value) => updateTemplate({ kreaVariant: value === "raw" ? "raw" : "turbo", defaultSteps: value === "raw" ? 52 : 8, videoSigmaShift: undefined })} />
      </SettingsCard>}
      {generatorModel(selectedTemplate.modelType).videoGeneration && <SettingsCard icon={<Video20 />} header="Mode">
        <ComboBox aria-label="Generator mode" value={selectedTemplate.mode ?? "prompt"} onChange={(value) => updateTemplate({ mode: value as GeneratorTemplate["mode"],
          ...(["pi-h3", "remake-swap", "remake-edit"].includes(value) ? { motionCache: false, videoSigmaShift: undefined, audioSigmaShift: undefined, sampler: undefined, scheduler: undefined } : {}) })}
          options={[{ value: "prompt", label: "Text prompt" }, { value: "animate", label: "Animate (reference video)" }, { value: "remake-swap", label: "Remake Swap" }, { value: "remake-edit", label: "Remake Edit" }, { value: "pi-h3", label: "pi-H3 DWD" }, { value: "h3-hybrid", label: "Hybrid DMAD-PDMD" }]} />
      </SettingsCard>}
      {selectedTemplate.modelType !== DRAMA3_MODEL_TYPE && <>
      <SettingsCard icon={<Options20 />} header="Editing model" description="Enable image editing and Zoom for weights that support editing.">
        <ToggleSwitch aria-label="Editing model" checked={generatorModel(selectedTemplate.modelType).imageEditing && selectedTemplate.editingModel !== false}
          disabled={!generatorModel(selectedTemplate.modelType).imageEditing || ["animate", "remake-swap", "remake-edit", "pi-h3"].includes(selectedTemplate.mode ?? "prompt")}
          onChange={(editingModel) => updateTemplate({ editingModel })} />
      </SettingsCard>
      <SettingsCard icon={<Steps20 />} header="Default steps">
        <input className="text-field settings-field settings-field--number" aria-label="Generator default steps" disabled={selectedTemplate.modelType === "h3_image"} type="number" min={2} max={MAX_GENERATION_STEPS} step={1} value={selectedTemplate.defaultSteps} onChange={(event) => {
          const value = Number(event.target.value);
          if (Number.isInteger(value) && value >= 2 && value <= MAX_GENERATION_STEPS) updateTemplate({ defaultSteps: value });
        }} />
      </SettingsCard>
      </>}
    </SettingsGroup>

    {selectedTemplate.modelType !== DRAMA3_MODEL_TYPE && <>
    <SettingsGroup heading="Sampling">
      <SettingsCard icon={<Steps20 />} header="Sampler" description={samplingOptions.reason ?? "Model default preserves the checkpoint and adapter recipe."}>
        <ComboBox aria-label="Generator sampler" value={sampling.sampler} disabled={samplingOptions.samplers.length === 1}
          options={samplingOptions.samplers.map((value) => ({ value, label: SAMPLER_LABELS[value] }))}
          onChange={(value) => updateTemplate({ sampler: value as Sampler, ...(value !== "default" && value !== "euler" ? { motionCache: false } : {}) })} />
      </SettingsCard>
      <SettingsCard icon={<Steps20 />} header="Scheduler" description="Model default preserves the trained schedule. Beta redistributes the sampling steps.">
        <ComboBox aria-label="Generator scheduler" value={sampling.scheduler} disabled={samplingOptions.schedulers.length === 1}
          options={samplingOptions.schedulers.map((value) => ({ value, label: SCHEDULER_LABELS[value] }))}
          onChange={(value) => updateTemplate({ scheduler: value as Scheduler })} />
      </SettingsCard>
      {(["videoSigmaShift", "audioSigmaShift"] as const).filter((key) => !["pi-h3", "remake-swap", "remake-edit"].includes(selectedTemplate.mode ?? "prompt") && generatorModel(selectedTemplate.modelType).sigmaShifts && (generatorModel(selectedTemplate.modelType).videoGeneration || key !== "audioSigmaShift")).map((key) => {
        const label = `${key === "videoSigmaShift" ? !generatorModel(selectedTemplate.modelType).videoGeneration ? "Image" : "Video" : "Audio"} sigma shift`;
        const fallback = selectedTemplate.modelType === KREA_MODEL_TYPE ? Math.exp(1.15) : selectedTemplate.modelType === MOSS_MODEL_TYPE ? 5 : key === "audioSigmaShift" ? DEFAULT_AUDIO_SIGMA_SHIFT : selectedTemplate.mode === "animate" ? 3 : DEFAULT_VIDEO_SIGMA_SHIFT;
        return <SettingsCard key={key} icon={<Steps20 />} header={label} description="Default for this generator. Scene values and active LoRA overrides take priority. Leave blank for the model default.">
          <input className="text-field settings-field settings-field--number" aria-label={`Generator ${label.toLowerCase()}`} type="number" min={MIN_SIGMA_SHIFT} max={MAX_SIGMA_SHIFT} step={0.1}
            placeholder={selectedTemplate.modelType === KREA_MODEL_TYPE && selectedTemplate.kreaVariant === "raw" ? "Auto" : String(fallback)} value={selectedTemplate[key] ?? ""} onChange={(event) => {
              const value = Number(event.target.value);
              if (!event.target.value || isSigmaShift(value)) updateTemplate({ [key]: event.target.value ? value : undefined });
            }} />
        </SettingsCard>;
      })}
    </SettingsGroup>

    <SettingsGroup heading="Performance">
      <SettingsCard icon={<Gauge20 />} header="Attention" description={selectedTemplate.attention === "sol" ? "Sol attention requires a CUDA GPU on the machine running generation." : undefined}>
        <ComboBox aria-label="Generator attention" value={selectedTemplate.attention} onChange={(value) => updateTemplate({ attention: value as AttentionMode })}
          options={selectedTemplate.modelType === "ideogram4.6" || selectedTemplate.modelType === "h3_image" || selectedTemplate.modelType === KREA_MODEL_TYPE || generatorModel(selectedTemplate.modelType).cudaOnly || generatorModel(selectedTemplate.modelType).musicGeneration ? [{ value: "flash2", label: "Flash attention" }] : [{ value: "exact", label: "Exact attention" }, { value: "flash2", label: "Flash attention" }, { value: "sage2", label: "Sage attention" }, { value: "sol", label: "Sol attention" }]} />
      </SettingsCard>
      {selectedTemplate.modelType === "minimax-h3" && <SettingsCard icon={<Flash20 />} header="Enable reference caching"
        description={<span id="reference-cache-help">{selectedTemplate.attention === "exact" ? "Unavailable with exact attention." : "Reuses reference calculations between steps on CUDA. Can speed up large references and may change image or audio details."}</span>}>
        <ToggleSwitch aria-label="Enable reference caching" aria-describedby="reference-cache-help"
          checked={selectedTemplate.attention !== "exact" && selectedTemplate.referenceCache !== false}
          disabled={selectedTemplate.attention === "exact"} onChange={(on) => updateTemplate({ referenceCache: on })} />
      </SettingsCard>}
      {generatorModel(selectedTemplate.modelType).motionCache && <SettingsCard icon={<Flash20 />} header="Enable MotionCache" description={<span id="motion-cache-help">{selectedTemplate.mode === "animate" ? "Unavailable in Animate mode" : nonEuler ? "Requires Euler sampling" : "Reuses similar denoising results to reduce computation. May affect detail and motion."}</span>}>
        <ToggleSwitch aria-label="Enable MotionCache" aria-describedby="motion-cache-help"
          checked={!nonEuler && !["animate", "remake-swap", "remake-edit", "pi-h3"].includes(selectedTemplate.mode ?? "prompt") && Boolean(selectedTemplate.motionCache)} disabled={nonEuler || ["animate", "remake-swap", "remake-edit", "pi-h3"].includes(selectedTemplate.mode ?? "prompt")}
          onChange={(on) => updateTemplate({ motionCache: on })} />
      </SettingsCard>}
    </SettingsGroup>
    </>}

    <SettingsGroup heading="Model files">
      {generatorPathFields(selectedTemplate).filter(({ id }) => !isSharedH3Field(selectedTemplate.modelType, id)).map(pathCard)}
      {isSharedH3Field(selectedTemplate.modelType, "textEncoder") && selectedTemplate.mode !== "animate" && <SettingsCard icon={<TextFile20 />} header="Text encoder" description="Shared by MiniMax H3 video and MiniMax H3 Image. Manage files under MiniMax H3 > Text Encoders.">
        {quantizationPicker("textEncoder", "Text encoder")}
        <ComboBox aria-label="Shared H3 text encoder" value={templateSettings.h3Components!.defaultTextEncoderId}
          options={templateSettings.h3Components!.templates.filter((entry) => entry.type === "textEncoder").map((entry) => ({ value: entry.id, label: entry.name }))}
          onChange={(defaultTextEncoderId) => saveGeneratorTemplateSettings({ ...templateSettings, h3Components: { ...templateSettings.h3Components!, defaultTextEncoderId } })} />
      </SettingsCard>}
      {selectedTemplate.modelType === "minimax-h3" && (["video", "audio"] as const).map((type) => {
        const key = type === "video" ? "videoVaeId" : "audioVaeId";
        const label = type === "video" ? "Video VAE" : "Audio VAE";
        return <SettingsCard key={type} icon={<ModelFile20 />} header={label}>
          {quantizationPicker(type === "video" ? "videoVae" : "audioVae", label)}
          <ComboBox aria-label={label} value={selectedTemplate[key] ?? ""}
            options={templateSettings.h3Components!.templates.filter((entry) => entry.type === type).map((entry) => {
              const precision = fileQuantization(entry.path);
              return { value: entry.id, label: entry.name, description: precision && !entry.name.includes(precision) && <span aria-hidden="true">{precision}</span> };
            })}
            onChange={(id) => updateTemplate({ [key]: id })} />
        </SettingsCard>;
      })}
    </SettingsGroup>

    <AdditionalSafetensorsEditor key={selectedTemplate.id} value={selectedTemplate.additionalSafetensors ?? []} disabled={Boolean(downloading)} animate={selectedTemplate.mode === "animate"} onChange={(additionalSafetensors) => updateTemplate({ additionalSafetensors })} />
    {generatorModel(selectedTemplate.modelType).loras && <TemplateLorasEditor modelType={selectedTemplate.modelType} value={selectedTemplate.loras ?? []} onChange={(loras) => updateTemplate({ loras })} />}

    <SettingsGroup heading="Advanced">
      <SettingsCard icon={<Options20 />} header="Show advanced options" description="Per-GPU download sources for each model file">
        <ToggleSwitch aria-label="Show advanced options" checked={showAdvancedOptions} onChange={setShowAdvancedOptions} />
      </SettingsCard>
    </SettingsGroup>
    {pathMenu && <ContextMenu aria-label={`${pathMenu.field.label} options`} position={{ anchor: pathMenu.anchor, placement: "bottom-end" }} onClose={() => setPathMenu(null)} items={[
      { id: "enter", label: "Enter path or URL…", onSelect: () => setEditingPath(pathMenu.field.id) },
      { id: "clear", label: "Clear", disabled: !settings[pathMenu.field.id], onSelect: () => { update(pathMenu.field.id, ""); probe({ ...settings, [pathMenu.field.id]: "" }); } },
    ]} />}
  </>;

  const modelPages = [...new Set([...GENERATOR_MODELS.map(({ value }) => value), ...templateSettings.templates.map(({ modelType }) => modelType)])]
    .sort((a, b) => modelPageOrder(a) - modelPageOrder(b) || modelPageLabel(a).localeCompare(modelPageLabel(b)));
  const generatorList = <>
    {downloadStatus}
    {modelPage === null ? <>
      <SettingsGroup heading="Models">
      <div className="settings-card-list" role="list" aria-label="Generator models">
        {[...modelPages, "other"].map((model) =>
          <OpenableCard key={model} icon={model === "other" ? <ModelFile20 /> : generatorModel(model).musicGeneration || model === DRAMA3_MODEL_TYPE ? <Audio22 /> : !generatorModel(model).videoGeneration ? <Image20 /> : <Video20 />} header={modelPageLabel(model)}
            openLabel={modelPageLabel(model)} openRef={`model:${model}`} description={model === "other" ? "Other weights" : model === DRAMA3_MODEL_TYPE ? "Text to speech" : "Generators and LoRAs"} onOpen={() => setModelPage(model)} />)}
      </div>
      </SettingsGroup>
      <ReferenceIconSetting templates={templateSettings} />
      <GenerationPreviewSetting />
      {desktop && <SettingsGroup><LocalWeightSearch /></SettingsGroup>}
    </> : modelPage === "other" ? <OtherWeightsSettings desktop={desktop} /> : h3AdvancedPage ? <H3ComponentSettings settings={templateSettings} desktop={desktop} /> : <>
    {generatorSections.filter((section) => section.id === "generators" || section.templates.length > 0).map((section) => <SettingsGroup key={section.id} heading={section.title}>
      {section.id === "generators" && <GeneratorSharing templates={[]}>{({ importButton }) => <SettingsCard icon={<Add20 />} header="Add a generator" description="Choose the generator used by default, or open one to edit its model setup">
        {importButton}
        <button type="button" className="secondary-button" onClick={addTemplate}>New generator</button>
      </SettingsCard>}</GeneratorSharing>}
      <div className="settings-card-list" role="list" aria-label={section.title}>
        {section.templates.map((template) => {
          const needsDownload = templateNeedsDownload(template);
          const isDefault = template.id === templateSettings.defaultTemplateId;
          const active = downloadState?.active && downloadState.templateId === template.id;
          const queued = queuedDownloads.some((item) => item.templateId === template.id);
          const weights = hasDownloadedWeights(template);
          return <OpenableCard key={template.id} icon={<Video20 />} header={template.name} openRef={`template:${template.id}`}
            openLabel={`Edit ${template.name} generator`} onOpen={() => openTemplate(template.id)}
            description={queued ? "Queued for download" : active ? downloadState?.phase === "preparing" ? "Preparing LoRA…" : `Downloading · ${Math.floor(downloadPercent)}%`
              : `${!needsDownload && isDefault ? "Used by default · " : ""}${templateSummary(template)}`}
            progress={active && downloadState?.phase !== "preparing" && <ProgressBar className="settings-progress" value={downloadPercent} aria-label={`Downloading ${template.name} weights`} />}
            actions={needsDownload
              ? <button type="button" className="icon-button" disabled={!desktop || active || queued} onClick={() => void downloadTemplateWeights(template.id)} aria-label={`Download generator ${template.name}`} data-tooltip={`Download ${template.name} weights`}>
                {active ? <Spinner16 className="spin" /> : <Download16 />}
              </button>
              : <>
                {!isDefault && <button type="button" className="secondary-button" onClick={() => makeDefault(template.id)} aria-label={`Set ${template.name} as default`}>Set as default</button>}
                <button type="button" className="icon-button" disabled={Boolean(downloadState?.active) || (weights ? !desktop : templateSettings.templates.length === 1)} onClick={() => removeTemplate(template.id)}
                  aria-label={weights ? `Remove downloaded weights for ${template.name}` : `Remove generator ${template.name}`}
                  data-tooltip={weights ? "Remove weights and keep the template" : "Remove generator"}><Delete16 /></button>
              </>} />;
        })}
      </div>
    </SettingsGroup>)}
    <LoraLibrary key={modelPage} modelType={modelPage} onAdd={() => setEditingLoraId(`lora-${crypto.randomUUID()}`)} onEdit={setEditingLoraId} />
    {modelPage === "minimax-h3" && <div className="settings-page__actions">
      <button type="button" className="secondary-button" data-open-ref="h3-advanced" onClick={() => setH3AdvancedPage(true)}><Options20 aria-hidden="true" /> Advanced Options</button>
    </div>}
    </>}
  </>;

  const current = TABS.find((item) => item.id === tab)!;

  return (
    <>
    {/* Back is the title bar's first button, as in the project window: it
        leaves a sub-page first, then Settings. */}
    <TitleBar
      title="Settings"
      onProjects={onProjects ?? onClose}
      leading={<button type="button" className="icon-button" data-app-back onClick={back} aria-label="Back" data-tooltip="Back" data-tooltip-shortcut="Alt+Left" aria-keyshortcuts="Alt+ArrowLeft"><Back16 /></button>}
      actions={<>
        <button ref={agentToggle} type="button" className={`icon-button${agentOpen ? " icon-button--checked" : ""}${agentBusy ? " icon-button--busy" : ""}`}
          aria-label="Agent" aria-pressed={agentOpen} aria-busy={agentBusy} aria-controls="settings-agent"
          data-tooltip={`${agentOpen ? "Hide agent" : "Show agent"}${agentBusy ? " \u00b7 working" : ""}`} data-tooltip-shortcut="Ctrl+Shift+A" aria-keyshortcuts="Control+Shift+A"
          onClick={toggleAgent}>{agentOpen ? <Agent16Filled /> : <Agent16 />}</button>
        {titleBarActions}
      </>}
    />
    <div className={`app-screen__content settings-layout${agentOpen ? " settings-layout--agent" : ""}`} style={agentPane.style}>
    <main aria-hidden={editingLoraId ? true : undefined} className="settings-view" ref={page} tabIndex={-1} aria-label="Settings" onKeyDown={(event: KeyboardEvent<HTMLElement>) => {
      // The mounted editor must not receive shortcuts while Settings has focus.
      // Allow Settings' Back and agent shortcuts through to the dispatcher.
      const agentShortcut = event.ctrlKey && event.shiftKey && !event.altKey && event.key.toLowerCase() === "a";
      if (!(event.altKey && event.key === "ArrowLeft") && !agentShortcut) event.stopPropagation();
      if (event.key !== "Escape" || event.defaultPrevented) return;
      back();
    }}>
      <NavPane aria-label="Settings sections" className="settings-nav">
        {TABS.map((item, index) => {
          const Icon = tab === item.id ? item.selectedIcon : item.icon;
          const count = item.id === "engine" ? missing.length : 0;
          return <NavItem
            key={item.id}
            id={`settings-tab-${item.id}`}
            icon={<Icon />}
            label={item.label}
            selected={tab === item.id}
            badge={count > 0 ? count : undefined}
            badgeSeverity="caution"
            aria-label={count > 0 ? `${item.label}, ${count} model ${count === 1 ? "path" : "paths"} to set` : undefined}
            data-tooltip={count > 0 ? `${count} model ${count === 1 ? "path" : "paths"} still to set` : undefined}
            onClick={() => selectTab(item.id)}
            onKeyDown={(event) => {
              if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              const next = TABS[event.key === "Home" ? 0 : event.key === "End" ? TABS.length - 1
                : (index + (event.key === "ArrowDown" ? 1 : TABS.length - 1)) % TABS.length];
              selectTab(next.id);
              document.getElementById(`settings-tab-${next.id}`)?.focus();
            }}
          />;
        })}
      </NavPane>

      <div className="settings-view__body" ref={body}>
        <div className="settings-page" id={`settings-panel-${tab}`} aria-labelledby={editingTemplate || (tab === "engine" && modelPage) ? "settings-subpage-heading" : "settings-page-heading"}>
          {tab === "engine" && (editingTemplate || modelPage)
            ? <nav className="settings-breadcrumb" aria-label="Breadcrumb">
                <button type="button" className="settings-breadcrumb__link" onClick={leaveModel}>Generators</button>
                <ChevronRight20 aria-hidden="true" className="settings-breadcrumb__separator" />
                {editingTemplate && <>
                  <button type="button" className="settings-breadcrumb__link" onClick={leaveTemplate}>{modelPageLabel(editingTemplate.modelType)}</button>
                  <ChevronRight20 aria-hidden="true" className="settings-breadcrumb__separator" />
                </>}
                {h3AdvancedPage && <>
                  <button type="button" className="settings-breadcrumb__link" onClick={leaveAdvanced}>MiniMax H3</button>
                  <ChevronRight20 aria-hidden="true" className="settings-breadcrumb__separator" />
                </>}
                <h1 id="settings-subpage-heading" ref={subpageHeading} tabIndex={-1} aria-current="page">{h3AdvancedPage ? "Advanced Options" : editingTemplate ? editingTemplate.name || "Untitled generator" : modelPageLabel(modelPage!)}</h1>
              </nav>
            : <h1 id="settings-page-heading" className="settings-page__title">{current.label}</h1>}

          {error && <InfoBar severity="error" title="Couldn’t update generator settings" message={error} onClose={() => setError(null)} closeLabel="Dismiss" />}

          {tab === "engine" && (editingTemplate ? generatorEditor : generatorList)}
          {tab === "workers" && <WorkersSetting desktop={desktop} />}
          {tab === "llms" && <PromptLlmSetting desktop={desktop} />}
          {tab === "appearance" && <AppearanceSetting />}
          {tab === "diagnostics" && <DiagnosticsSetting desktop={desktop} status={status} onBackendChange={() => probe(settings)} />}
          {tab === "updates" && (updates ?? <p className="settings-caption">Updates are available in the desktop app.</p>)}
        </div>
      </div>
    </main>
    {agentOpen && <Splitter {...agentPane.splitterProps} reverse aria-label="Resize agent pane" aria-controls="settings-agent" />}
    <aside ref={agentPaneRef} id="settings-agent" className="settings-agent-pane" aria-label="Agent" hidden={!agentOpen}>
      <AgentDock scope="settings" context="settings" record={agentRecord} providers={providers}
        onClose={() => { setAgentOpen(false); agentToggle.current?.focus(); }}
        onPromptStart={() => setAgentOpen(true)} onBusyChange={setAgentBusy}
        onCommands={async (commands) => {
          if (!commands.every((command) => command.op.startsWith("generator."))) {
            throw new Error("Use the project agent for project edits. This agent edits generator settings.");
          }
          await executeGeneratorCommands(commands as GeneratorCommand[]);
        }} />
    </aside>
    </div>
    {editingLoraId && <LoraEditor key={editingLoraId} loraId={editingLoraId} modelType={modelPage ?? "minimax-h3"} onDone={() => setEditingLoraId(null)} />}
    </>
  );
}

const engineHeadline = (status: SlopfabStatus | null, desktop: boolean) => {
  if (!desktop) return "Browser preview";
  if (!status) return "Checking…";
  switch (status.state) {
    case "ready": return "Ready";
    case "modelsMissing": return "Model files missing";
    case "runtimeMissing": return "Engine missing";
    case "incompatible": return "Engine version not supported";
    case "demo": return "Browser preview";
  }
};

const engineDetail = (status: SlopfabStatus | null, desktop: boolean, missing: number) => {
  if (!desktop) return "Only the desktop app can check paths and render.";
  if (!status) return "Looking for the engine and model files.";
  if (status.state === "runtimeMissing") return `${status.detail} ${runtimeLocationHint()}`;
  if (status.state === "ready") return "All required model files found.";
  if (missing > 0) return `${status.detail} ${missing === 1 ? "1 path" : `${missing} paths`} still to set.`;
  return status.detail;
};
