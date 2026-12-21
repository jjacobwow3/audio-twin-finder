"""HTTP API. The Node server calls POST /extract with the OCR text from one screenshot."""

import hmac
import logging
import os
from functools import lru_cache

from fastapi import Depends, FastAPI, Header, HTTPException

from . import pipeline
from .llm import AnthropicExtractor, Extractor
from .schema import ExtractRequest, ExtractResponse

log = logging.getLogger("extractor")
app = FastAPI(title="Audio Twin extractor", version="1.0.0")


@lru_cache
def get_extractor() -> Extractor:
    return AnthropicExtractor()


def check_token(x_extractor_token: str = Header(default="")) -> None:
    """Only the Node server may call this (it holds the shared token)."""
    expected = os.environ.get("EXTRACTOR_TOKEN", "")
    if not expected:
        raise HTTPException(503, "EXTRACTOR_TOKEN is not set")
    if not hmac.compare_digest(x_extractor_token.encode(), expected.encode()):
        raise HTTPException(401, "bad token")


@app.get("/health")
def health() -> dict:
    return {"ok": True}


@app.post("/extract", response_model=ExtractResponse, dependencies=[Depends(check_token)])
def extract(req: ExtractRequest, extractor: Extractor = Depends(get_extractor)) -> dict:
    try:
        out = pipeline.run(extractor, req.text)
    except Exception as e:  # LLM down, timeout, quota: the page falls back to its regex parser
        log.error("extraction failed: %s", e)
        raise HTTPException(502, "extraction failed") from None
    if out["dropped"]:
        log.info("dropped %d field(s): %s", len(out["dropped"]), [d["field"] for d in out["dropped"]])
    return out
