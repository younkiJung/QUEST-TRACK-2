// 파이썬 실행기(웹 워커). 브라우저 안에서 Pyodide 로 답안 코드를 돌리고 테스트 결과를 돌려준다.
// 화면이 멈추지 않도록 따로 돌고, 무한 반복이면 화면 쪽(runner.js)이 이 워커를 끄고 새로 만든다.
const PYODIDE_URL = 'https://cdn.jsdelivr.net/pyodide/v0.27.7/full/';
importScripts(PYODIDE_URL + 'pyodide.js');

const HARNESS = `
import json, copy, sys, io, traceback

def _short_tb(e):
    lines = traceback.format_exception(type(e), e, e.__traceback__)
    keep = [l for l in lines if '<답안>' in l or not l.startswith('  File')]
    text = ''.join(keep[-4:]).strip()
    return text[-800:]

def _exam_run(code, func, cases_json):
    cases = json.loads(cases_json)
    out = io.StringIO()
    old = sys.stdout
    sys.stdout = out
    res = []
    err = None
    try:
        ns = {'__name__': '__exam__'}
        try:
            exec(compile(code, '<답안>', 'exec'), ns)
        except SyntaxError as e:
            err = {'code': 'syntax', 'line': e.lineno or 0, 'detail': str(e.msg)}
        except BaseException as e:
            err = {'code': 'exception', 'detail': _short_tb(e)}
        if err is None:
            f = ns.get(func)
            if not callable(f):
                err = {'code': 'nofunc', 'detail': func}
            else:
                for c in cases:
                    try:
                        v = f(*copy.deepcopy(c['args']))
                        try:
                            got = json.loads(json.dumps(v, ensure_ascii=False))
                            res.append({'ok': got == c['expected'], 'got': got})
                        except Exception:
                            res.append({'ok': False, 'got': repr(v)[:300]})
                    except BaseException as e:
                        res.append({'ok': False, 'error': _short_tb(e)})
    finally:
        sys.stdout = old
    return json.dumps({'results': res, 'error': err, 'stdout': out.getvalue()[:4000]}, ensure_ascii=False)
`;

let ready = (async () => {
  const py = await loadPyodide({ indexURL: PYODIDE_URL });
  py.runPython(HARNESS);
  return py;
})();

self.onmessage = async (ev) => {
  const { id, code, func, cases } = ev.data;
  try {
    const py = await ready;
    const run = py.globals.get('_exam_run');
    const text = run(code, func, JSON.stringify(cases));
    run.destroy();
    self.postMessage({ id, ...JSON.parse(text) });
  } catch (e) {
    self.postMessage({ id, results: [], error: { code: 'runner', detail: String(e && e.message || e).slice(0, 500) }, stdout: '' });
  }
};

ready.then(() => self.postMessage({ ready: true }), (e) => self.postMessage({ ready: false, error: String(e && e.message || e) }));
