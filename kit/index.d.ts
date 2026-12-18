export declare const BASE: string;

export type SignKind = 'registry' | 'ofc' | 'proposed' | 'oracle' | 'listing' | 'contract' | 'trading_contract' | 'lock' | 'check';

export interface Sign {
  id: number;
  kind: SignKind;
  /** UTC, ISO 8601 */
  at: string;
  source_url: string;
  ref: string | null;
  note: string | null;
  symbol: string | null;
  name: string | null;
  token_kind: 'token' | 'stock' | 'stable' | null;
  address: string | null;
}

export interface PullRequest {
  pr: number;
  title: string;
  url: string;
  state: 'open' | 'merged' | 'closed';
  created_at: string;
  merged_at: string | null;
  symbols: string[];
}

export interface Week {
  read_at: string | null;
  /** ISO week, e.g. 2026-W51 */
  week: string;
  from: string;
  to: string;
  running: boolean;
  prev: string;
  next: string | null;
  counts: Record<SignKind, number>;
  path: Sign[];
  around: Sign[];
  locks: { count: number; link: string };
  pull_requests: PullRequest[];
  open_pull_requests: number;
  gaps: { stock_without_feed: number; feed_without_registry: number; covered: number; as_of: 'now' };
  quiet: boolean;
  summary: string;
  note: string;
}

export declare class AuspexError extends Error {
  status: number;
  code: string | null;
  hint: string | null;
}

export interface Options {
  /** API key from https://auspexagent.com/account. Without one you read the visitor window. */
  key?: string;
  base?: string;
  fetch?: typeof fetch;
  retries?: number;
}

export declare class Auspex {
  constructor(opts?: Options);
  get<T = unknown>(path: string): Promise<T>;
  signs(q?: { kind?: SignKind | SignKind[]; symbol?: string; limit?: number; before?: string; sinceId?: number }): Promise<Sign[]>;
  token(symbol: string): Promise<{ token: object | null; feed: object | null; signs: Sign[]; lead: object | null; builder: object | null; contract_check: object | null }>;
  week(week?: string): Promise<Week>;
  gaps(): Promise<Record<string, unknown>>;
  proposals(state?: 'open' | 'merged' | 'closed' | 'all'): Promise<PullRequest[]>;
  leads(symbol?: string): Promise<Record<string, unknown>>;
  status(): Promise<Record<string, unknown>>;
  stats(): Promise<Record<string, unknown>>;
  leaders(round?: string): Promise<Record<string, unknown>>;
  proof(id: number): Promise<Record<string, unknown>>;
  follow(q?: { kind?: SignKind | SignKind[]; symbol?: string; sinceId?: number; interval?: number; signal?: AbortSignal }): AsyncGenerator<Sign>;
}
