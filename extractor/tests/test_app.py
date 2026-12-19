from fastapi.testclient import TestClient

from extractor import app as app_module
from tests.test_pipeline import TWIN_TEXT, Fake

client = TestClient(app_module.app)


def setup_module():
    app_module.app.dependency_overrides[app_module.get_extractor] = lambda: Fake({"kind": "twin", "age": 24})


def test_health():
    assert client.get("/health").json() == {"ok": True}


def test_needs_token(monkeypatch):
    monkeypatch.setenv("EXTRACTOR_TOKEN", "secret")
    assert client.post("/extract", json={"text": TWIN_TEXT}).status_code == 401
    assert client.post("/extract", json={"text": TWIN_TEXT}, headers={"x-extractor-token": "wrong"}).status_code == 401


def test_refuses_without_configured_token(monkeypatch):
    monkeypatch.delenv("EXTRACTOR_TOKEN", raising=False)
    assert client.post("/extract", json={"text": TWIN_TEXT}, headers={"x-extractor-token": ""}).status_code == 503


def test_extract(monkeypatch):
    monkeypatch.setenv("EXTRACTOR_TOKEN", "secret")
    r = client.post("/extract", json={"text": TWIN_TEXT}, headers={"x-extractor-token": "secret"})
    assert r.status_code == 200
    assert r.json()["fields"] == {"age": 24}


def test_rejects_huge_or_empty_text(monkeypatch):
    monkeypatch.setenv("EXTRACTOR_TOKEN", "secret")
    h = {"x-extractor-token": "secret"}
    assert client.post("/extract", json={"text": ""}, headers=h).status_code == 422
    assert client.post("/extract", json={"text": "x" * 4001}, headers=h).status_code == 422


def test_llm_failure_is_a_502(monkeypatch):
    class Broken:
        model = "broken"

        def extract(self, text):
            raise TimeoutError("slow")

    monkeypatch.setenv("EXTRACTOR_TOKEN", "secret")
    app_module.app.dependency_overrides[app_module.get_extractor] = lambda: Broken()
    try:
        r = client.post("/extract", json={"text": TWIN_TEXT}, headers={"x-extractor-token": "secret"})
        assert r.status_code == 502
    finally:
        setup_module()
