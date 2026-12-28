export type SdkPermission = 'listen' | 'speak' | 'worker';

export type SdkErrorCode =
  | 'no_key'
  | 'bad_key'
  | 'not_allowed'
  | 'busy'
  | 'not_ready'
  | 'bad_request'
  | 'too_large'
  | 'disconnected'
  | 'timeout'
  | 'worker_failed'
  | 'aborted';

export type WorkerState = 'off' | 'starting' | 'ready' | 'busy' | 'sleeping' | 'error';

export class KriyaError extends Error {
  readonly code: SdkErrorCode | string;
  readonly status?: number;
  constructor(code: string, message: string, status?: number | null);
}

export interface KriyaAppInfo {
  id: string;
  name: string;
}

export interface StatusResponse {
  sdk: 1;
  app: KriyaAppInfo;
  permissions: SdkPermission[];
  speech: {
    listen: boolean;
    speak: boolean;
  };
}

export interface ListenResponse {
  text: string;
  lang: string;
  ms: number;
}

export interface SpeakOptions {
  lang?: string;
  voice?: string;
}

export interface SpeakResponse {
  audio: ArrayBuffer;
  contentType: string;
}

export interface EngineModel {
  id: string;
  label: string;
}

export interface EngineOption {
  id: string;
  label: string;
  ready: boolean;
  why?: string;
  models: EngineModel[];
  efforts: string[];
}

export interface LastEngineChoice {
  engine: string;
  model: string;
  effort: string;
  auto: boolean;
}

export interface EnginesResponse {
  engines: EngineOption[];
  last: LastEngineChoice | null;
}

export interface WelcomeInfo {
  app: KriyaAppInfo;
  permissions: SdkPermission[];
  sdk: 1;
}

export interface WorkerStartConfig {
  engine: string;
  model: string;
  effort?: string;
  instructions: string;
}

export interface WorkerSendOptions {
  id?: string;
  onDelta?: (delta: string) => void;
  signal?: AbortSignal;
}

export interface WorkerReply {
  id: string;
  text: string;
}

export interface ToolConfirmContext {
  callId: string;
  name: string;
  description: string;
  args: Record<string, unknown>;
}

export interface ToolSpec<TArgs = Record<string, unknown>, TResult = unknown> {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  confirm?: boolean;
  handler: (args: TArgs, meta: { callId: string; name: string }) => TResult | Promise<TResult>;
}

export interface KriyaStartSource {
  engines(): Promise<EnginesResponse>;
  save(choice: LastEngineChoice): Promise<void>;
  start(choice: LastEngineChoice): Promise<void>;
}

export interface KriyaOptions {
  url: string;
  key: string;
  version?: number;
  reconnect?: boolean;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  connectTimeoutMs?: number;
  toolTimeoutMs?: number;
  fetch?: typeof globalThis.fetch;
  WebSocket?: typeof globalThis.WebSocket;
  onConfirm?: (ctx: ToolConfirmContext) => boolean | Promise<boolean>;
}

export interface KriyaEvents {
  open: WelcomeInfo;
  welcome: WelcomeInfo;
  reconnected: WelcomeInfo;
  reconnecting: { attempt: number; delayMs: number };
  /** `error`: Kriya ended it for good (key removed, connected somewhere else); only connect() or start() tries again. */
  close: { code: number; reason: string; willReconnect: boolean; error?: KriyaError };
  error: KriyaError;
  'worker.state': { state: WorkerState; message?: string };
  'worker.text': { id: string; delta: string };
  'worker.done': { id: string; text: string };
  'worker.failed': { id: string; message: string };
  'tool.call': { callId: string; name: string; args: Record<string, unknown> };
}

export interface KriyaWorker {
  readonly state: WorkerState;
  start(config: WorkerStartConfig): Promise<{ state: WorkerState; message?: string }>;
  send(text: string, opts?: WorkerSendOptions): Promise<WorkerReply>;
  stop(): Promise<{ state: WorkerState }>;
}

export class Kriya {
  readonly worker: KriyaWorker;
  readonly url: string;
  readonly connected: boolean;
  readonly app: KriyaAppInfo | null;
  readonly permissions: SdkPermission[];

  constructor(opts: KriyaOptions);

  on<K extends keyof KriyaEvents>(event: K, fn: (payload: KriyaEvents[K]) => void): () => void;
  once<K extends keyof KriyaEvents>(event: K, fn: (payload: KriyaEvents[K]) => void): () => void;
  off<K extends keyof KriyaEvents>(event: K, fn: (payload: KriyaEvents[K]) => void): void;

  status(): Promise<StatusResponse>;
  listen(audio: ArrayBuffer | ArrayBufferView | Blob, opts?: { lang?: string }): Promise<ListenResponse>;
  speak(text: string, opts?: SpeakOptions): Promise<SpeakResponse>;
  speak(opts: { text: string } & SpeakOptions): Promise<SpeakResponse>;
  engines(): Promise<EnginesResponse>;
  saveLastEngine(choice: LastEngineChoice): Promise<void>;
  startSource(opts?: { instructions?: string }): KriyaStartSource;

  registerTool<TArgs = Record<string, unknown>, TResult = unknown>(
    spec: Omit<ToolSpec<TArgs, TResult>, 'handler'>,
    handler: ToolSpec<TArgs, TResult>['handler'],
  ): this;
  registerTool<TArgs = Record<string, unknown>, TResult = unknown>(spec: ToolSpec<TArgs, TResult>): this;
  declareTools(list: ToolSpec[]): this;

  connect(): Promise<WelcomeInfo>;
  close(): void;
  disconnect(): void;
}

export { Kriya as KriyaClient };
export function createClient(opts: KriyaOptions): Kriya;
export default Kriya;

/** Takes a thinking model's `<think>…</think>` out of text that comes in pieces. The client does this already. */
export class ThinkingFilter {
  push(piece: string): string;
  end(): string;
}
