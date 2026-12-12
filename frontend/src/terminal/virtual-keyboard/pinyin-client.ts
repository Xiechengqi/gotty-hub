// RPC client for the RIME pinyin engine. A dedicated worker is preferred so
// composition lookups never block terminal rendering; mobile Safari workers
// are unreliable enough that every failure path falls back to a main-thread
// engine importing the same runtime rime-core.js.
export interface PinyinCandidate {text?: string; textLength?: number; comment?: string}
export interface PinyinState {
  committed?: string;
  preeditHead?: string; preeditBody?: string; preeditTail?: string;
  candidates?: PinyinCandidate[];
  highlightedIndex?: number;
}
interface RimeEngine {
  processFull(text: string): Promise<PinyinState | null>;
  syncInput(text: string): Promise<PinyinState | null>;
  pick(index: number): Promise<PinyinState | null>;
  allCandidates(): Promise<PinyinState | null>;
  clearInput(): Promise<void>;
  destroy(): Promise<void>;
}
interface RimeModule {createRimeRuntime(options: {wasmDir?: string}): Promise<RimeEngine>}

export function createPinyinClient({wasmDir = '/rime'}: {wasmDir?: string} = {}) {
  let worker: Worker | null = null;
  let nextId = 0;
  let terminalFailure: unknown = null;
  let workerDisabled = false;
  let initPromise: Promise<'worker' | 'main'> | null = null;
  let mainEngine: RimeEngine | null = null;
  const pending = new Map<number, {resolve: (value: unknown) => void; reject: (error: Error) => void}>();

  function rejectPending(error: Error) {
    for (const item of pending.values()) item.reject(error);
    pending.clear();
  }

  function cleanupWorker(error: Error | null = null) {
    if (error) rejectPending(error);
    worker?.terminate();
    worker = null;
  }

  function createWorker() {
    const instance = new Worker(new URL('./pinyin-worker.ts', import.meta.url), {type: 'module'});
    instance.onmessage = event => {
      const {id, type, result, error} = event.data || {};
      const item = pending.get(id);
      if (!item) return;
      pending.delete(id);
      if (type === 'error') item.reject(new Error(error || 'pinyin engine error'));
      else item.resolve(result);
    };
    instance.onerror = event => {
      workerDisabled = true;
      initPromise = null;
      cleanupWorker(new Error(event.message || 'pinyin worker failed'));
    };
    return instance;
  }

  function rpc(type: string, data: Record<string, unknown> = {}, timeoutMs = 0): Promise<unknown> {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const complete = (callback: (value: never) => void, value: unknown) => {
        if (timer) clearTimeout(timer);
        pending.delete(id);
        callback(value as never);
      };
      pending.set(id, {
        resolve: value => complete(resolve as never, value),
        reject: error => complete(reject as never, error),
      });
      if (timeoutMs) {
        timer = setTimeout(() => {
          pending.get(id)?.reject(new Error('pinyin worker initialization timed out'));
        }, timeoutMs);
      }
      try {worker?.postMessage({id, type, ...data});}
      catch (error) {pending.get(id)?.reject(error as Error);}
    });
  }

  async function initialize(): Promise<'worker' | 'main'> {
    if (terminalFailure) throw terminalFailure;
    if (initPromise) return initPromise;
    initPromise = (async () => {
      if (!workerDisabled) {
        try {
          if (!worker) worker = createWorker();
          await rpc('init', {wasmDir}, 12000);
          return 'worker';
        } catch (error) {
          cleanupWorker(error as Error);
          workerDisabled = true;
          console.warn('[hub] pinyin worker unavailable; using main-thread fallback:', (error as Error)?.message || error);
        }
      }
      try {
        if (!mainEngine) {
          const module = (await import(/* @vite-ignore */ `${wasmDir.replace(/\/$/, '')}/rime-core.js`)) as RimeModule;
          mainEngine = await module.createRimeRuntime({wasmDir});
        }
        return 'main';
      } catch (error) {
        terminalFailure = error;
        throw error;
      }
    })() as Promise<'worker' | 'main'>;
    try {return await initPromise;}
    catch (error) {
      if (!workerDisabled || terminalFailure) initPromise = null;
      throw error;
    }
  }

  function invoke<T>(type: string, data: Record<string, unknown>, mainCall: (engine: RimeEngine) => Promise<T>): Promise<T> {
    return initialize().then(backend => {
      if (backend === 'main') return mainCall(mainEngine!);
      return rpc(type, data) as Promise<T>;
    });
  }

  return {
    ready: () => initialize(),
    input(text: string) {return invoke('input', {text}, engine => engine.processFull(text));},
    syncInput(text: string) {return invoke('syncInput', {text}, engine => engine.syncInput(text));},
    pick(index: number) {return invoke('pick', {index}, engine => engine.pick(index));},
    clear() {
      if (!worker && !mainEngine && !initPromise) return Promise.resolve();
      return invoke('clear', {}, engine => engine.clearInput()).catch(() => {});
    },
    destroy() {
      cleanupWorker(new Error('pinyin worker destroyed'));
      mainEngine?.destroy?.().catch(() => {});
      mainEngine = null;
      workerDisabled = false;
      terminalFailure = null;
      initPromise = null;
    },
  };
}
export type PinyinClient = ReturnType<typeof createPinyinClient>;
