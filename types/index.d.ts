import type { FuncResult } from './core.d.ts'

/** Supported `.base.func` model tiers for neural extraction. */
export type ModelTier = 'light' | 'standard' | 'pro'

/** Compute backend selection for neural inference. */
export type BackendMode = 'auto' | 'webgpu' | 'wasm'

/** Binary resource accepted by `.create()`, `.swapCartridge()`, and `.loadMemory()`. */
export type BinarySource = Uint8Array | ArrayBuffer | string | URL

/** Download and verification progress event emitted during lazy model loading. */
export interface ProgressEvent {
  loaded: number;
  total: number;
  percent: number;
  phase: 'downloading' | 'verifying' | 'ready';
  file?: string;
}

export type ExtractFieldType =
  | 'money'
  | 'duration'
  | 'percent'
  | 'number'
  | 'email'
  | 'url'
  | 'date'
  | 'enum'
  | 'string'
  | 'boolean'
  | 'object'
  | 'array'

export interface ExtractFieldSpec {
  type: ExtractFieldType;
  values?: string[];
  required?: boolean;
  unit?: string;
  label?: string;
  aliases?: string[];
  pattern?: RegExp;
  properties?: ExtractSchema;
  items?: ExtractFieldSpec;
  description?: string;
  nullable?: boolean;
  min?: number;
  max?: number;
}

export type ExtractSchema = Record<string, ExtractFieldSpec>

export interface ExtractSpan {
  start: number;
  end: number;
  text: string;
}

export interface ExtractOptions {
  [key: string]: unknown;
}

export interface ExtractAsyncOptions extends ExtractOptions {
  /** Auto-detected from Reader, Hybrid and Compact cartridges. Hybrid and Compact require a trained cartridge. */
  architecture?: 'reader' | 'classic' | 'hybrid' | 'compact';
  tier?: ModelTier;
  backend?: BackendMode;
  /** Prebuilt names follow tier or defaultTier. Paths, URLs and bytes use your own cartridge. */
  cartridge?: 'booking' | 'invoice' | 'support' | BinarySource;
  memory?: BinarySource;
  escalateBelow?: number;
  presenceThreshold?: number;
  confidenceThreshold?: number;
  /** Classic checks for missing fields by default with standard thresholds, the presence gate and no learned corrections. Set false to skip. */
  recoverMissing?: boolean;
  ignorePresenceGate?: boolean;
  semantic?: boolean;
  onProgress?: (event: ProgressEvent) => void;
  signal?: AbortSignal;
}

export interface ExtractLearnCorrection {
  field?: string;
  span: string;
  notField?: string;
  strength?: number;
}

/** Stateful extractor instance supporting v2 `.func` cartridge hot-swapping and portable `.mem.func` `.learn()` memory. */
export interface ExtractorInstance {
  readonly backend: 'webgpu' | 'wasm';
  readonly hiddenDim: number;
  run(text: string, options?: ExtractAsyncOptions): Promise<ExtractResult>;
  learn(text: string, correction: ExtractLearnCorrection): Promise<void>;
  exportMemory(options?: { dtype?: 'f32' | 'int8' }): Uint8Array;
  loadMemory(bytesOrUrl: BinarySource): Promise<Record<string, unknown>>;
  resetMemory(): void;
  swapCartridge(bytesOrUrl: BinarySource): Promise<Record<string, unknown>>;
  dispose(): void;
}

export interface ExtractResult extends FuncResult {
  status: 'resolved' | 'partial' | 'unknown' | 'escalate';
  backend?: 'webgpu' | 'wasm';
  fields: Record<string, unknown>;
  spans: Record<string, unknown>;
}

/**
 * Schema-first extraction API: synchronous deterministic `extract(...)`,
 * async neural `extract.async(...)`, and reusable `extract.create(...)`.
 */
export interface ExtractApi {
  (text: string, schema: ExtractSchema, options?: ExtractOptions): ExtractResult;
  async(text: string, schema: ExtractSchema, options?: ExtractAsyncOptions): Promise<ExtractResult>;
  create(schema: ExtractSchema, options?: ExtractAsyncOptions): Promise<ExtractorInstance>;
}

export type IntentMode = 'guard' | 'contrast' | 'cross'
export type IntentRoute = 'act' | 'clarify' | 'escalate'

export interface CommandObject {
  id?: string;
  label: string;
  disabled?: boolean;
  description?: string;
}

export type CommandInput = string | CommandObject

export interface NliScores {
  entail: number;
  neutral: number;
  contradict: number;
}

export interface RankedChoice {
  index: number;
  value: string;
  label?: string;
  score: number;
  original?: number;
  residual?: number;
}

export interface IntentBackend {
  intent(
    text: string,
    options: string[]
  ): Promise<{
    status: string;
    index: number | null;
    value: string | null;
    reason?: string | null;
    ranked: RankedChoice[];
  }>;
  closest(
    text: string,
    options: string[]
  ): Promise<{
    status: string;
    index: number | null;
    value: string | null;
    reason?: string | null;
    ranked: RankedChoice[];
  }>;
}

export type IntentScorer = (query: string, labels: string[]) => Promise<number[]> | number[]

export interface IntentOptions {
  mode?: IntentMode;
  disabled?: number[];
  assetUrl?: string;
  wasmUrl?: string;
  modelUrl?: string;
  vocabUrl?: string;
  /** Use editor, commerce or a trained command cartridge with its original IDs and labels. */
  cartridge?: 'editor' | 'commerce' | BinarySource;
  memory?: BinarySource;
  escalateBelow?: number;
  enableGuards?: boolean;
  reverseAvg?: boolean;
  clarifyMargin?: number;
  clarifyEntropy?: number;
  activationThreshold?: number;
  onProgress?: (event: ProgressEvent) => void;
  signal?: AbortSignal;
  backend?: IntentBackend;
  embedder?: IntentScorer;
  score?: IntentScorer;
}

export interface IntentResult extends FuncResult {
  status: 'resolved' | 'unknown' | 'unavailable' | 'escalate';
  route?: IntentRoute;
  id?: string;
  value: string | null;
  index: number | null;
  blocked: number | null;
  reason?: string | null;
  learned?: boolean;
  ranked: RankedChoice[];
  top?: number;
  /** Match score, not a probability. */
  confidence?: number;
  pNone?: number;
  margin?: number;
  entropy?: number;
  guardTriggers?: string[];
  nli?: NliScores[];
  evidence?: {
    positive: string;
    remainder: string;
    labels: string[];
    weight: number;
    conflict: boolean;
    banned: number[];
  };
}

/** Stateful intent palette supporting trained and prebuilt `.func` cartridges and portable `.mem.func` `.learn()` memory. */
export interface IntentPaletteInstance {
  commands: Array<{ id: string; label: string; disabled: boolean; description: string }>;
  run(text: string, config?: IntentOptions): Promise<IntentResult>;
  learn(text: string, target: string | number, strength?: number): Promise<void>;
  exportMemory(options?: { dtype?: 'f32' | 'int8' }): Uint8Array;
  loadMemory(bytesOrUrl: BinarySource): Promise<Record<string, unknown>>;
  resetMemory(): void;
  dispose(): void;
}

/**
 * Intent and command routing API: one-shot `intent(text, options, config?)`
 * and reusable `intent.create(commands, config?)` with `.learn()` memory.
 */
export interface IntentApi {
  (text: string, options: CommandInput[], config?: IntentOptions): Promise<IntentResult>;
  create(commands: CommandInput[], config?: IntentOptions): Promise<IntentPaletteInstance>;
}

/** Global configuration options for model delivery, caching, default tier, and compute backend. */
export interface ModelConfig {
  modelBaseUrl?: string | null;
  modelDir?: string | null;
  cacheDir?: string | null;
  mirrors?: string[];
  cdnBaseUrl?: string;
  mirrorBaseUrl?: string;
  defaultTier?: ModelTier;
  backend?: BackendMode;
}

/** Target tier or bundle accepted by {@link preload}. */
export type PreloadTarget = ModelTier | 'intent' | 'all'

/** Options for {@link preload}. */
export interface PreloadOptions {
  onProgress?: (event: ProgressEvent) => void;
  signal?: AbortSignal;
}

/** Verified model and companion vocabulary bytes returned by {@link preload}. */
export interface PreloadedModelAssets {
  modelBytes: Uint8Array;
  vocabBytes: Uint8Array | null;
  calibration: Record<string, unknown> | null;
  sha256: string;
  fromCache: boolean;
}

/** Schema-first extraction API (`extract`, `extract.async`, `extract.create`). */
export const extract: ExtractApi;

/** Intent routing API (`intent`, `intent.create`). */
export const intent: IntentApi;

/**
 * Configure global model resolution, self-hosted paths, local cache directory, default tier, and backend.
 * Synchronous with zero WASM or network side effects.
 */
export function configure(options?: ModelConfig): Required<ModelConfig>;

/**
 * Pre-warm and integrity-verify one or all `.base.func` model tiers into the persistent local cache.
 */
export function preload(
  target?: PreloadTarget,
  options?: PreloadOptions
): Promise<Record<string, PreloadedModelAssets>>;
