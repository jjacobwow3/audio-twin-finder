"""Check that a value the LLM returned is actually in the OCR text.

The LLM may fix OCR typos ("Tay1or Swft" -> "Taylor Swift"), so an exact match is too strict.
But it must not invent values, so anything without a close match in the text is dropped.
"""

import re
import unicodedata
from difflib import SequenceMatcher

THRESHOLD = 0.8


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", str(s)).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "", s)


def similarity(value: str, source: str) -> float:
    """Best match of `value` against any same-length window of `source`, from 0 to 1."""
    v, s = norm(value), norm(source)
    if not v:
        return 0.0
    if v in s:
        return 1.0
    n = len(v)
    if len(s) <= n:
        return SequenceMatcher(None, v, s).ratio()
    best = 0.0
    for i in range(len(s) - n + 1):
        sm = SequenceMatcher(None, v, s[i:i + n])
        if sm.quick_ratio() <= best:  # cheap upper bound, skip windows that can't win
            continue
        best = max(best, sm.ratio())
        if best == 1.0:
            break
    return best


def grounded(name: str, value, source: str) -> bool:
    if name == "time":  # "Late night" is printed as "late night"; others are single words
        return norm(str(value).split()[-1]) in norm(source)
    if isinstance(value, int):  # digits can't be "fixed": they must appear as written
        return re.search(rf"(?<!\d){value}(?!\d)", source) is not None
    return similarity(str(value), source) >= THRESHOLD
