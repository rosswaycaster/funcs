/** Result status returned by Funcs utilities. */
export type FuncStatus =
  | 'resolved'
  | 'ready'
  | 'partial'
  | 'unknown'
  | 'unavailable'
  | 'escalate'

export interface FuncCandidate {
  id?: string;
  index?: number;
  value?: unknown;
  label?: string;
  score?: number;
  meaning?: string;
  operation?: { scale: number; offset: number };
  after?: number;
}

export interface FuncIssue {
  code?: string;
  reason: string;
  part?: string;
  target?: string;
  field?: string;
  action?: string;
  start?: number;
  end?: number;
  candidates?: Array<string | number | FuncCandidate>;
  question?: string;
}

export interface FuncResult {
  status: FuncStatus;
  route?: 'act' | 'clarify' | 'escalate';
  issues: FuncIssue[];
  candidates: FuncCandidate[];
  blocked: number | string | null;
  question: string | null;
}

export interface FuncItem {
  id: string;
  name: string;
  type?: string;
  [key: string]: unknown;
}

export type FuncSelection = string | string[] | null | undefined

export interface ResolveResult extends FuncResult {
  status: 'resolved' | 'unknown';
  id: string | null;
  reason?: string;
}

export interface TargetsResult extends FuncResult {
  status: 'resolved' | 'unknown';
  ids: string[];
  excluded: string[];
  reason?: string;
}

export interface SplitClausesResult extends FuncResult {
  status: 'resolved' | 'unknown';
  clauses: string[];
}

export interface DirectionAmount {
  value: number;
  unit: 'px' | '%' | 'degrees';
}

export interface DirectionResult extends FuncResult {
  status: 'resolved' | 'unknown';
  direction: string | null;
  amount: DirectionAmount | null;
  degree: 'small' | 'large' | null;
  reason?: string;
}

export type QuantityKind = 'money' | 'duration' | 'percent' | 'number'

export interface QuantityItem {
  kind: QuantityKind;
  value: number;
  unit: string | null;
  text: string;
  start: number;
  end: number;
  rate?: string;
}

export interface QuantitiesResult extends FuncResult {
  status: 'resolved' | 'partial' | 'unknown';
  items: QuantityItem[];
}

export interface NormalizeQuantityResult extends FuncResult {
  status: 'resolved' | 'unknown';
  value: number | null;
  unit: string | null;
  reason?: string;
  items?: QuantityItem[];
}

export type StepFn<I = unknown, O = unknown> = (input: I) => O

export function resolve(text: string, items: FuncItem[], selection?: FuncSelection): ResolveResult;
export function targets(text: string, items: FuncItem[], selection?: FuncSelection): TargetsResult;
export function quantities(text: string): QuantitiesResult;
export function normalizeQuantity(text: string, kind: QuantityKind): NormalizeQuantityResult;
export function split(text: string): string[];
export function splitClauses(text: string): SplitClausesResult;
export function direction(text: string): DirectionResult;

/**
 * Compose synchronous FuncResult-returning steps left-to-right,
 * short-circuiting on unknown, unavailable, or escalate.
 */
export function pipe<T = FuncResult>(
  ...steps: Array<StepFn<any, any>>
): (initial: unknown) => T;

/**
 * Compose synchronous FuncResult-returning steps right-to-left,
 * short-circuiting on unknown, unavailable, or escalate.
 */
export function compose<T = FuncResult>(
  ...steps: Array<StepFn<any, any>>
): (initial: unknown) => T;
