"""Pipeline tests with a fake LLM: no API key or network needed."""

import pytest

from extractor import pipeline
from extractor.grounding import grounded, similarity

TWIN_TEXT = """My Audio Twin
Located close to:
Tor0nto, Canada
Age 24  Star sign Gem1ni
Usually listens in the late night
Joined Spotify March 2017"""

CONN_TEXT = """How We're Connected
We share 7 of our top artists
We each played Espress0 by Sabrina Carpenter more than 50 times
You both jump from Tay1or Swift to Ph0ebe Bridgers without skipping"""


class Fake:
    model = "fake"

    def __init__(self, out):
        self.out = out

    def extract(self, text):
        return self.out


def test_twin_card_fixed_typos_are_kept():
    out = pipeline.run(Fake({"kind": "twin", "place": "Toronto, Canada", "age": 24, "sign": "Gemini",
                             "time": "Late night", "joinedMonth": "March", "joinedYear": 2017}), TWIN_TEXT)
    assert out["kind"] == "twin"
    assert out["fields"] == {"place": "Toronto, Canada", "age": 24, "sign": "Gemini", "time": "Late night",
                             "joinedMonth": "March", "joinedYear": 2017}
    assert out["dropped"] == []


def test_conn_card():
    out = pipeline.run(Fake({"kind": "conn", "shared": 7, "song": "Espresso", "songArtist": "Sabrina Carpenter",
                             "artistA": "Taylor Swift", "artistB": "Phoebe Bridgers"}), CONN_TEXT)
    assert out["kind"] == "conn"
    assert out["fields"]["artistB"] == "Phoebe Bridgers"
    assert len(out["fields"]) == 5


def test_invented_values_are_dropped():
    out = pipeline.run(Fake({"kind": "twin", "place": "Vancouver, Canada", "age": 31, "sign": "Gemini"}), TWIN_TEXT)
    assert out["fields"] == {"sign": "Gemini"}
    assert {d["field"] for d in out["dropped"]} == {"place", "age"}
    assert all(d["reason"] == "not found in the OCR text" for d in out["dropped"])


@pytest.mark.parametrize("field,value", [("age", 7), ("age", "old"), ("sign", "Ophiuchus"),
                                         ("joinedYear", 1999), ("time", "Brunch")])
def test_invalid_values_are_dropped(field, value):
    out = pipeline.run(Fake({"kind": "twin", field: value}), TWIN_TEXT + " 7 1999")
    assert field not in out["fields"]
    assert out["dropped"][0]["field"] == field


def test_fields_from_the_other_card_type_are_dropped():
    out = pipeline.run(Fake({"kind": "twin", "age": 24, "song": "Espresso"}), TWIN_TEXT)
    assert out["fields"] == {"age": 24}
    assert out["dropped"][0]["reason"] == "not a twin field"


def test_unknown_kind_returns_no_fields():
    out = pipeline.run(Fake({"kind": "banana", "age": 24}), TWIN_TEXT)
    assert out == {"kind": "unknown", "fields": {}, "dropped": [{"field": "age", "value": 24, "reason": "card type not recognized"}], "model": "fake"}


def test_numbers_must_appear_exactly():
    assert grounded("age", 24, "Age 24")
    assert not grounded("age", 2, "Age 24")  # part of another number doesn't count


def test_similarity():
    assert similarity("Taylor Swift", "jump from Tay1or Swift to") >= 0.8
    assert similarity("Billie Eilish", "jump from Tay1or Swift to") < 0.8


def test_provider_choice(monkeypatch):
    from extractor import llm

    monkeypatch.setenv("GROQ_API_KEY", "x")
    monkeypatch.delenv("EXTRACTOR_PROVIDER", raising=False)
    monkeypatch.delenv("EXTRACTOR_MODEL", raising=False)
    assert isinstance(llm.make_extractor(), llm.GroqExtractor)
    monkeypatch.setenv("EXTRACTOR_PROVIDER", "nope")
    with pytest.raises(ValueError):
        llm.make_extractor()


def test_groq_reads_the_tool_call(monkeypatch):
    """The Groq reply is parsed from the forced function call."""
    from types import SimpleNamespace as NS

    from extractor import llm

    monkeypatch.setenv("GROQ_API_KEY", "x")
    ex = llm.GroqExtractor()
    sent = {}

    def create(**kw):
        sent.update(kw)
        call = NS(function=NS(name="record_card", arguments='{"kind": "twin", "age": 24}'))
        return NS(choices=[NS(message=NS(tool_calls=[call]))])

    ex.client = NS(chat=NS(completions=NS(create=create)))
    assert ex.extract(TWIN_TEXT) == {"kind": "twin", "age": 24}
    assert sent["tool_choice"]["function"]["name"] == "record_card"
    assert sent["tools"][0]["function"]["parameters"]["properties"]["sign"]["enum"][0] == "Aries"
