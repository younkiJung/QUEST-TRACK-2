# 문제 파일 검사 도구.  사용법: python tools/validate.py problems/blank.json [problems/fix.json ...]
# 각 문제의 모범 답안(solution)이 모든 테스트를 통과하는지, 문제 모양이 규칙에 맞는지 확인한다.
import copy
import json
import re
import sys
import threading

TYPES = {"빈칸": "B", "수정": "F", "작성": "W"}
BLANK = "@@@"


def norm(v):
    return json.loads(json.dumps(v, ensure_ascii=False))


def load_func(code, func):
    ns = {"__name__": "solution_module"}
    exec(compile(code, "<code>", "exec"), ns)
    f = ns.get(func)
    if not callable(f):
        raise ValueError(f"함수 {func} 가 없어요")
    return f


def run_case(f, case, timeout=2.0):
    box = {}

    def target():
        try:
            box["value"] = f(*copy.deepcopy(case["args"]))
        except BaseException as e:  # noqa
            box["error"] = f"{type(e).__name__}: {e}"

    t = threading.Thread(target=target, daemon=True)
    t.start()
    t.join(timeout)
    if t.is_alive():
        return False, "시간 초과"
    if "error" in box:
        return False, box["error"]
    try:
        got = norm(box.get("value"))
    except Exception as e:
        return False, f"JSON 로 바꿀 수 없는 값: {e}"
    return got == case["expected"], got


def all_cases(p):
    return list(p.get("examples", [])) + list(p.get("tests", []))


def check(p, seen):
    errs = []
    pid = p.get("id", "?")
    for k in ("id", "type", "title", "desc", "func", "starter", "solution", "examples", "tests"):
        if k not in p:
            errs.append(f"{k} 칸이 없어요")
    if errs:
        return errs
    if pid in seen:
        errs.append("id 가 겹쳐요")
    seen.add(pid)
    if p["type"] not in TYPES:
        errs.append(f"type 은 {list(TYPES)} 중 하나여야 해요")
        return errs
    if not re.fullmatch(r"3?" + TYPES[p["type"]] + r"\d{2}", pid):
        errs.append(f"id 는 {TYPES[p['type']]}01(2급) 또는 3{TYPES[p['type']]}01(3급) 같은 모양이어야 해요")
    if not p["title"].strip() or len(p["desc"].strip()) < 20:
        errs.append("제목이나 설명이 너무 짧아요")
    # 영어권 학생용: 영어 제목·설명
    if not str(p.get("title_en", "")).strip() or len(str(p.get("desc_en", "")).strip()) < 20:
        errs.append("title_en 과 desc_en(영어 제목·설명)이 있어야 해요")
    elif re.search(r"[가-힣]", p["title_en"] + p["desc_en"]):
        errs.append("title_en / desc_en 에 한글이 섞여 있어요")
    func = p["func"]
    for k in ("starter", "solution"):
        if f"def {func}(" not in p[k]:
            errs.append(f"{k} 에 def {func}( 가 없어요")
    if len(p["examples"]) < 1:
        errs.append("examples 가 1개 이상 있어야 해요")
    if len(all_cases(p)) < 5:
        errs.append("examples + tests 가 5개 이상이어야 해요")
    for c in all_cases(p):
        if not isinstance(c.get("args"), list) or "expected" not in c:
            errs.append(f"테스트 모양이 틀렸어요: {c}")
            return errs
        try:
            if norm(c["args"]) != c["args"] or norm(c["expected"]) != c["expected"]:
                errs.append(f"JSON 값이 아니에요: {c}")
        except Exception:
            errs.append(f"JSON 값이 아니에요: {c}")
        if isinstance(c["expected"], float) or any(isinstance(a, float) for a in c["args"]):
            errs.append(f"실수(float)는 쓰지 않아요: {c}")
        if re.search(r"[가-힣]", json.dumps([c["args"], c["expected"]], ensure_ascii=False)):
            errs.append(f"테스트 값에 한글이 있어요(영어권 학생도 풀 수 있게 영어·숫자만): {c}")
    if errs:
        return errs

    # 모범 답안은 모든 테스트를 통과해야 한다
    try:
        f = load_func(p["solution"], func)
        for c in all_cases(p):
            ok, got = run_case(f, c)
            if not ok:
                errs.append(f"모범 답안이 틀려요: args={c['args']} 기대={c['expected']} 결과={got}")
    except Exception as e:
        errs.append(f"모범 답안을 실행할 수 없어요: {type(e).__name__}: {e}")

    s_lines = p["starter"].rstrip("\n").split("\n")
    a_lines = p["solution"].rstrip("\n").split("\n")
    if p["type"] == "빈칸":
        n = p["starter"].count(BLANK)
        if not 1 <= n <= 3:
            errs.append(f"빈칸(@@@)은 1~3개여야 해요 (지금 {n}개)")
        if len(s_lines) != len(a_lines):
            errs.append("빈칸 문제는 starter 와 solution 의 줄 수가 같아야 해요")
        else:
            for s, a in zip(s_lines, a_lines):
                if BLANK in s:
                    pat = "^" + ".+".join(re.escape(x) for x in s.split(BLANK)) + "$"
                    if not re.match(pat, a):
                        errs.append(f"빈칸 줄이 답과 안 맞아요: {s!r} / {a!r}")
                elif s != a:
                    errs.append(f"빈칸 아닌 줄이 달라요: {s!r} / {a!r}")
    elif p["type"] == "수정":
        if BLANK in p["starter"]:
            errs.append("수정 문제에는 @@@ 가 없어야 해요")
        if len(s_lines) != len(a_lines):
            errs.append("수정 문제는 starter 와 solution 의 줄 수가 같아야 해요")
        else:
            diff = [i for i, (s, a) in enumerate(zip(s_lines, a_lines)) if s != a]
            if len(diff) != 1:
                errs.append(f"수정 문제는 딱 한 줄만 달라야 해요 (지금 {len(diff)}줄)")
        if not starter_fails(p):
            errs.append("수정 문제의 처음 코드(starter)가 모든 테스트를 통과해 버려요")
    else:
        if BLANK in p["starter"]:
            errs.append("작성 문제에는 @@@ 가 없어야 해요")
        if not starter_fails(p):
            errs.append("작성 문제의 처음 코드(starter)가 모든 테스트를 통과해 버려요")
    return errs


def starter_fails(p):
    try:
        f = load_func(p["starter"], p["func"])
    except Exception:
        return True
    return any(not run_case(f, c)[0] for c in all_cases(p))


def main(paths):
    seen = set()
    total = bad = 0
    for path in paths:
        with open(path, encoding="utf-8") as fp:
            data = json.load(fp)
        for p in data:
            total += 1
            errs = check(p, seen)
            if errs:
                bad += 1
                print(f"[실패] {path} {p.get('id', '?')} {p.get('title', '')}")
                for e in errs:
                    print("   -", e)
    print(f"문제 {total}개 검사, 실패 {bad}개")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
