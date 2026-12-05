// 파이썬 실행기 창구. 워커(runner-worker.js)에 코드를 보내고 결과를 받는다.
// 한 번에 하나씩 돌리고, 너무 오래 걸리면(무한 반복 등) 워커를 끄고 새로 만든다.
const TIME_LIMIT = 6000; // 한 번 실행에 6초

let worker = null;
let readyPromise = null;
let seq = 0;
let queue = Promise.resolve();
let onStatus = () => {};

export function setRunnerStatus(fn) { onStatus = fn || (() => {}); }

function boot() {
  worker = new Worker(new URL('./runner-worker.js', import.meta.url));
  onStatus('loading');
  readyPromise = new Promise((resolve, reject) => {
    const first = (ev) => {
      if (!('ready' in ev.data)) return;
      worker.removeEventListener('message', first);
      if (ev.data.ready) { onStatus('ready'); resolve(); }
      else { onStatus('error'); reject(Object.assign(new Error(ev.data.error || 'pyodide'), { code: 'runner/load' })); }
    };
    worker.addEventListener('message', first);
    worker.addEventListener('error', () => { onStatus('error'); reject(Object.assign(new Error('worker'), { code: 'runner/load' })); });
  });
  readyPromise.catch(() => {});
}

// 미리 불러 두기(처음 한 번은 몇 초 걸린다)
export function warmUp() {
  if (!worker) boot();
  return readyPromise;
}

// code 를 돌려 cases 마다 결과를 받는다. { results: [{ok, got, error}], error, stdout, timeout }
export function runCases(code, func, cases) {
  const job = queue.then(() => runOne(code, func, cases));
  queue = job.catch(() => {});
  return job;
}

async function runOne(code, func, cases) {
  if (!worker) boot();
  await readyPromise;
  const id = ++seq;
  const w = worker;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      w.removeEventListener('message', got);
      w.terminate();
      worker = null; // 다음 실행 때 새로 만든다
      resolve({ results: [], error: { code: 'timeout', detail: String(TIME_LIMIT / 1000) }, stdout: '', timeout: true });
    }, TIME_LIMIT);
    const got = (ev) => {
      if (ev.data.id !== id) return;
      clearTimeout(timer);
      w.removeEventListener('message', got);
      resolve(ev.data);
    };
    w.addEventListener('message', got);
    w.postMessage({ id, code, func, cases });
  });
}

// 채점: 예시 + 숨은 테스트 전부. { ok, passed, total, error }  (error 는 { code, detail } 또는 null)
export async function grade(problem, code) {
  if (!code || !code.trim()) return { ok: false, passed: 0, total: allCases(problem).length, error: { code: 'empty' } };
  if (code.includes('@@@')) return { ok: false, passed: 0, total: allCases(problem).length, error: { code: 'blank' } };
  const cases = allCases(problem);
  const r = await runCases(code, problem.func, cases);
  const passed = (r.results || []).filter((x) => x.ok).length;
  return { ok: !r.error && passed === cases.length, passed, total: cases.length, error: r.error || null };
}

export function allCases(problem) {
  return [...(problem.examples || []), ...(problem.tests || [])];
}
