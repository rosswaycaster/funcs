import type {
  CommandInput, ExtractFieldSpec, ExtractLearnCorrection, ExtractResult as SharedExtractResult, ExtractSchema,
  IntentOptions, IntentResult, IntentPaletteInstance, ModelTier
} from './shared'
export * from './core'
export type {
  CommandInput, CommandObject, ExtractFieldSpec, ExtractLearnCorrection,
  ExtractSchema, IntentResult, ModelTier
} from './shared'

export type ExtractResult = Omit<SharedExtractResult, 'backend'> & { backend?: 'native' }
export type MobileSchema = Record<string, MobileField>
export interface MobileField extends Omit<ExtractFieldSpec, 'pattern' | 'properties' | 'items'> {
  properties?: MobileSchema
  items?: MobileField
}

interface SessionOptions {
  cartridge?: string
  memory?: Uint8Array
  escalateBelow?: number
}

export interface ExtractOptions extends SessionOptions {
  tier?: ModelTier
  presenceThreshold?: number
  confidenceThreshold?: number
  recoverMissing?: boolean
  ignorePresenceGate?: boolean
}

export type PaletteOptions = SessionOptions & Pick<IntentOptions,
  'disabled' | 'mode' | 'enableGuards' | 'reverseAvg' | 'clarifyMargin' | 'clarifyEntropy' | 'activationThreshold'>

interface Session<Options, Result> {
  run(text: string, options?: Omit<Options, 'memory' | 'cartridge' | 'tier'>): Promise<Result>
  exportMemory(options?: { dtype?: 'f32' | 'int8' }): Promise<Uint8Array>
  loadMemory(memory: Uint8Array): Promise<void>
  resetMemory(): Promise<void>
  dispose(): Promise<void>
}

export interface Extractor extends Session<ExtractOptions, ExtractResult> {
  readonly backend: 'native'
  readonly hiddenDim: number
  learn(text: string, correction: ExtractLearnCorrection): Promise<void>
  swapCartridge(filename: string): Promise<void>
}

export interface Palette extends Session<PaletteOptions, IntentResult> {
  readonly commands: IntentPaletteInstance['commands']
  learn(text: string, target: string | number, strength?: number): Promise<void>
}

export const extract: {
  (text: string, schema: ExtractSchema): ExtractResult
  async(text: string, schema: MobileSchema | string, options?: ExtractOptions): Promise<ExtractResult>
  create(schema: MobileSchema | string, options?: ExtractOptions): Promise<Extractor>
}

export const intent: {
  (text: string, commands: CommandInput[] | string, config?: PaletteOptions): Promise<IntentResult>
  create(commands: CommandInput[] | string, config?: PaletteOptions): Promise<Palette>
}
