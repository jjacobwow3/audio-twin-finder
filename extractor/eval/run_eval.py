"""Compare the old regex parser (public/parse.js) with the LLM extractor on labeled cards.

Each line of the cases file is one screenshot:
  {"text": "<OCR text>", "expected": {"kind": "twin", "fields": {"age": 24, "sign": "Gemini", ...}}}

Get the OCR text by opening the site with ?debug in the address (e.g. http://localhost:3000/?debug),
uploading a screenshot and copying the {"text": ...} line from the browser console.
Then write the expected fields by looking at the screenshot yourself.

  python eval/run_eval.py eval/cases.jsonl              # needs GROQ_API_KEY (or the key for EXTRACTOR_PROVIDER)
  python eval/run_eval.py eval/cases.jsonl --no-llm     # regex only
"""

import argparse
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from extractor import pipeline  # noqa: E402
from extractor.grounding import norm  # noqa: E402

PARSE_JS = ROOT.parent / "public" / "parse.js"
NODE = """
const p = require(process.argv[1]);
const texts = JSON.parse(require("fs").readFileSync(0, "utf8"));
console.log(JSON.stringify(texts.map((t) => p.parse(t))));
"""


def regex_results(texts):
    out = subprocess.run(["node", "-e", NODE, str(PARSE_JS)], input=json.dumps(texts),
                         capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


def llm_results(texts):
    from extractor.llm import make_extractor

    ex = make_extractor()
    results = []
    for i, t in enumerate(texts, 1):
        print(f"  LLM {i}/{len(texts)}", end="\r", file=sys.stderr)
        try:
            r = pipeline.run(ex, t)
            results.append({"kind": r["kind"], "fields": r["fields"]})
        except Exception as e:
            print(f"\n  case {i} failed: {e}", file=sys.stderr)
            results.append({"kind": "error", "fields": {}})
    return results


def score(cases, results):
    s = {"cards": len(cases), "kind_ok": 0, "expected": 0, "correct": 0, "wrong": 0, "extra": 0, "perfect": 0}
    for case, got in zip(cases, results):
        exp = case["expected"]
        s["kind_ok"] += got["kind"] == exp["kind"]
        gf = got["fields"] if got["kind"] == exp["kind"] else {}
        ok = 0
        for k, v in exp["fields"].items():
            s["expected"] += 1
            if k in gf:
                if norm(str(gf[k])) == norm(str(v)):
                    ok += 1
                else:
                    s["wrong"] += 1
        s["correct"] += ok
        s["extra"] += len(set(gf) - set(exp["fields"]))
        s["perfect"] += got["kind"] == exp["kind"] and ok == len(exp["fields"]) and set(gf) <= set(exp["fields"])
    return s


def pct(a, b):
    return f"{100 * a / b:.0f}%" if b else "n/a"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("cases")
    ap.add_argument("--no-llm", action="store_true")
    args = ap.parse_args()

    cases = [json.loads(l) for l in Path(args.cases).read_text().splitlines() if l.strip()]
    texts = [c["text"] for c in cases]
    runs = {"regex (parse.js)": regex_results(texts)}
    if not args.no_llm:
        runs["LLM extractor"] = llm_results(texts)

    print(f"\n{len(cases)} cards\n")
    print(f"{'parser':<18}{'card type':>10}{'fields right':>14}{'fields wrong':>14}{'invented':>10}{'cards perfect':>15}")
    for name, results in runs.items():
        s = score(cases, results)
        print(f"{name:<18}{pct(s['kind_ok'], s['cards']):>10}{pct(s['correct'], s['expected']):>14}"
              f"{s['wrong']:>14}{s['extra']:>10}{pct(s['perfect'], s['cards']):>15}")
    print("\nfields right = expected fields read correctly; wrong = read but incorrect;"
          "\ninvented = fields returned that aren't on the card")


if __name__ == "__main__":
    main()
