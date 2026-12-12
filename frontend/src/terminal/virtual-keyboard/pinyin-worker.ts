// Worker shell around the runtime rime-core.js engine. The core is imported
// by URL rather than bundled so the emscripten glue can locate its wasm next
// to itself, identical to the main-thread fallback path.
interface RimeEngine {
  processFull(text: string): Promise<unknown>;
  syncInput(text: string): Promise<unknown>;
  pick(index: number): Promise<unknown>;
  allCandidates(): Promise<unknown>;
  clearInput(): Promise<void>;
  destroy(): Promise<void>;
}
const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown): void;
};
let runtimePromise: Promise<RimeEngine> | null = null;

function runtime(wasmDir?: string) {
  if (!runtimePromise) {
    runtimePromise = import(/* @vite-ignore */ `${(wasmDir || '/rime').replace(/\/$/, '')}/rime-core.js`)
      .then(module => (module as {createRimeRuntime(options: {wasmDir?: string}): Promise<RimeEngine>}).createRimeRuntime({wasmDir: wasmDir || '/rime'}));
  }
  return runtimePromise;
}

workerScope.onmessage = event => {
  const {id, type, ...data} = event.data || {};
  const respond = (result: unknown) => workerScope.postMessage({id, type: 'result', result});
  const fail = (error: unknown) => workerScope.postMessage({id, type: 'error', error: String((error as Error)?.message || error)});
  (async () => {
    const engine = await runtime(data.wasmDir);
    if (type === 'init') return null;
    if (type === 'input') return engine.processFull((data.text as string) || '');
    if (type === 'syncInput') return engine.syncInput((data.text as string) || '');
    if (type === 'pick') return engine.pick((data.index as number) || 0);
    if (type === 'all') return engine.allCandidates();
    if (type === 'clear') return engine.clearInput();
    if (type === 'destroy') return engine.destroy();
    throw new Error(`unknown pinyin command: ${type}`);
  })().then(respond, fail);
};
export {};
