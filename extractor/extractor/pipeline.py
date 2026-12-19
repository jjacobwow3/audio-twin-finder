"""LLM output -> validated, grounded fields."""

from .grounding import grounded
from .llm import Extractor
from .schema import CONN_FIELDS, TWIN_FIELDS, check_field


def run(extractor: Extractor, text: str) -> dict:
    raw = extractor.extract(text)
    kind = raw.get("kind") if raw.get("kind") in ("twin", "conn") else "unknown"
    allowed = TWIN_FIELDS if kind == "twin" else CONN_FIELDS if kind == "conn" else {}

    fields, dropped = {}, []
    for name, value in raw.items():
        if name == "kind" or value in (None, ""):
            continue
        if name not in allowed:
            reason = f"not a {kind} field" if allowed else "card type not recognized"
            dropped.append({"field": name, "value": value, "reason": reason})
            continue
        try:
            clean = check_field(kind, name, value)
        except ValueError as e:
            dropped.append({"field": name, "value": value, "reason": str(e)})
            continue
        if not grounded(name, clean, text):
            dropped.append({"field": name, "value": clean, "reason": "not found in the OCR text"})
            continue
        fields[name] = clean

    return {"kind": kind, "fields": fields, "dropped": dropped, "model": extractor.model}
