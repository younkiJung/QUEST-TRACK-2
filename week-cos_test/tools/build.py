# 문제 파일을 검사하고 사이트가 읽을 파일을 만든다.  사용법: python tools/build.py
#  - data/problems-2.json, problems-3.json : 응시자 화면이 읽는 문제(모범 답안 빼고)
#  - data/answers-2.json,  answers-3.json  : 감독관 화면이 읽는 모범 답안
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import validate  # noqa: E402

# 급수별 문제 파일. 급수마다 문제 120개(빈칸 40 · 수정 40 · 작성 40)
LEVELS = {
    "2": ["problems/blank.json", "problems/fix.json", "problems/write.json"],
    "3": ["problems/level3/blank.json", "problems/level3/fix.json", "problems/level3/write.json"],
}
FIELDS = ("id", "type", "title", "title_en", "desc", "desc_en", "func", "starter", "examples", "tests")


def main():
    os.makedirs(os.path.join(ROOT, "data"), exist_ok=True)
    for level, sources in LEVELS.items():
        paths = [os.path.join(ROOT, p) for p in sources]
        print(f"--- {level}급 ---")
        if validate.main(paths) != 0:
            print("검사에 실패해서 만들지 않았어요.")
            return 1
        problems, answers = [], {}
        for path in paths:
            with open(path, encoding="utf-8") as fp:
                for p in json.load(fp):
                    if (level == "3") != p["id"].startswith("3"):
                        print(f"{level}급 파일에 맞지 않는 번호예요: {p['id']}")
                        return 1
                    answers[p["id"]] = p["solution"]
                    problems.append({k: p[k] for k in FIELDS})
        counts = {t: sum(1 for p in problems if p["type"] == t) for t in ("빈칸", "수정", "작성")}
        if len(problems) != 120 or any(v != 40 for v in counts.values()):
            print(f"{level}급 문제가 120개(40·40·40)가 아니에요: {len(problems)}개 {counts}")
            return 1
        with open(os.path.join(ROOT, "data", f"problems-{level}.json"), "w", encoding="utf-8") as fp:
            json.dump(problems, fp, ensure_ascii=False, separators=(",", ":"))
        with open(os.path.join(ROOT, "data", f"answers-{level}.json"), "w", encoding="utf-8") as fp:
            json.dump(answers, fp, ensure_ascii=False, separators=(",", ":"))
        print(f"{level}급 만들었어요: 문제 {len(problems)}개 {counts}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
