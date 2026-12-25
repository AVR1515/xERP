import { getQuickJS, type QuickJSContext, type QuickJSWASMModule } from 'quickjs-emscripten';

export interface SandboxLimits { memoryBytes: number; stackBytes: number; cpuMs: number; wallMs: number; maxHostCalls: number }
export const DEFAULT_LIMITS: SandboxLimits = { memoryBytes: 16 * 1024 * 1024, stackBytes: 512 * 1024, cpuMs: 1000, wallMs: 15_000, maxHostCalls: 50 };
export type HostFn = (name: string, args: unknown) => Promise<unknown>;
export interface SandboxResult { ok: boolean; result?: unknown; error?: string; timedOut?: boolean; logs: string[]; hostCalls: number }

let mod: Promise<QuickJSWASMModule> | undefined;
const quickjs = () => (mod ??= getQuickJS());

/** Bootstrap executed inside the VM: the only door out is `__host`, which carries JSON strings. */
const BOOT = `(() => {
globalThis.module = { exports: {} }; globalThis.exports = module.exports;
const __h = __host; const __l = __log; delete globalThis.__host; delete globalThis.__log;
const call = async (n, a) => { const r = JSON.parse(await __h(n, JSON.stringify(a === undefined ? null : a))); if (r && r.__error) throw new Error(r.__error); return r; };
globalThis.xerp = Object.freeze({
  log: (...m) => { __l(m.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')); },
  kv: Object.freeze({ get: (k) => call('kv.get', { k }), set: (k, v) => call('kv.set', { k, v }), delete: (k) => call('kv.delete', { k }) }),
  notify: (n) => call('notify', n),
  http: Object.freeze({ post: (url, body) => call('http.post', { url, body }) }),
  customFields: Object.freeze({ set: (entity, id, key, value) => call('customFields.set', { entity, id, key, value }) }),
});
})();
`;

/**
 * Runs untrusted plugin code in QuickJS (WebAssembly): no Node globals, no filesystem or network, a hard memory cap, a CPU budget enforced by
 * an interrupt handler and an overall wall-clock limit. The code can only talk to the host through `xerp.*`, whose calls the host authorises.
 */
export async function runSandboxed(code: string, event: unknown, host: HostFn, limits: SandboxLimits = DEFAULT_LIMITS): Promise<SandboxResult> {
  const QJS = await quickjs(); const rt = QJS.newRuntime(); const logs: string[] = []; let hostCalls = 0; let cpu = 0; let sliceStart = Date.now(); let timedOut = false; const startedAt = Date.now();
  rt.setMemoryLimit(limits.memoryBytes); rt.setMaxStackSize(limits.stackBytes);
  rt.setInterruptHandler(() => { if (Date.now() - startedAt > limits.wallMs) { timedOut = true; return true; } if (cpu + (Date.now() - sliceStart) > limits.cpuMs) { timedOut = true; return true; } return false; });
  const vm: QuickJSContext = rt.newContext(); let disposed = false;
  const pump = () => { if (disposed) return; sliceStart = Date.now(); const r = rt.executePendingJobs(); if (r.error) r.error.dispose(); cpu += Date.now() - sliceStart; };
  try {
    const hostFn = vm.newFunction('__host', (nameH, argsH) => {
      const name = vm.getString(nameH); const args = JSON.parse(vm.getString(argsH)) as unknown; const d = vm.newPromise();
      const finish = (payload: unknown) => { if (disposed) return; d.resolve(vm.newString(JSON.stringify(payload ?? null))); pump(); };
      if (++hostCalls > limits.maxHostCalls) finish({ __error: 'Too many host calls' });
      else host(name, args).then(finish, (e: Error) => finish({ __error: String(e.message ?? e).slice(0, 300) }));
      return d.handle;
    });
    vm.setProp(vm.global, '__host', hostFn); hostFn.dispose();
    const logFn = vm.newFunction('__log', (m) => { if (logs.length < 100) logs.push(vm.getString(m).slice(0, 500)); });
    vm.setProp(vm.global, '__log', logFn); logFn.dispose();
    for (const src of [BOOT, code]) { sliceStart = Date.now(); const r = vm.evalCode(src); cpu += Date.now() - sliceStart; if (r.error) { const e = vm.dump(r.error) as { message?: string } | string; r.error.dispose(); return { ok: false, error: timedOut ? 'Time limit exceeded' : String(typeof e === 'object' ? e?.message : e), timedOut, logs, hostCalls }; } r.value.dispose(); }
    const evt = vm.evalCode(`(${JSON.stringify(event ?? null)})`); const evtH = vm.unwrapResult(evt); vm.setProp(vm.global, '__event', evtH); evtH.dispose();
    sliceStart = Date.now(); const run = vm.evalCode(`(async () => { const h = typeof module.exports === 'function' ? module.exports : module.exports.handle; if (typeof h !== 'function') throw new Error('The plugin must export a handle(event) function'); const out = await h(__event); return JSON.stringify(out === undefined ? null : out); })()`); cpu += Date.now() - sliceStart;
    if (run.error) { const e = vm.dump(run.error) as { message?: string }; run.error.dispose(); return { ok: false, error: e?.message ?? 'Plugin failed', timedOut, logs, hostCalls }; }
    const settled = vm.resolvePromise(run.value); run.value.dispose(); pump();
    let wall: NodeJS.Timeout | undefined; const limit = new Promise<'wall'>((r) => { wall = setTimeout(() => r('wall'), limits.wallMs + 500); });
    const res = await Promise.race([settled, limit]).finally(() => clearTimeout(wall)); if (res === 'wall') return { ok: false, error: 'Time limit exceeded', timedOut: true, logs, hostCalls };
    if (res.error) { const e = vm.dump(res.error) as { message?: string } | string; res.error.dispose(); return { ok: false, error: timedOut ? 'Time limit exceeded' : String(typeof e === 'object' ? e?.message : e), timedOut, logs, hostCalls }; }
    const out = vm.getString(res.value); res.value.dispose(); return { ok: true, result: JSON.parse(out), logs, hostCalls };
  } catch (e) { return { ok: false, error: timedOut ? 'Time limit exceeded' : ((e as Error).message ?? 'Sandbox error').slice(0, 300), timedOut, logs, hostCalls };
  } finally { disposed = true; try { vm.dispose(); } catch { /* handles still alive after a timeout */ } try { rt.dispose(); } catch { /* idem */ } }
}
