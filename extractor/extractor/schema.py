"""What a card can contain, and the rules each field must pass before we trust it."""

from datetime import date
from typing import Literal

from pydantic import BaseModel, Field, TypeAdapter, ValidationError

SIGNS = ["Aries", "Taurus", "Gemini", "Cancer", "Leo", "Virgo", "Libra", "Scorpio",
         "Sagittarius", "Capricorn", "Aquarius", "Pisces"]
MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August",
          "September", "October", "November", "December"]
TIMES = ["Morning", "Afternoon", "Evening", "Late night"]

Sign = Literal[tuple(SIGNS)]  # type: ignore[valid-type]
Month = Literal[tuple(MONTHS)]  # type: ignore[valid-type]
Time = Literal[tuple(TIMES)]  # type: ignore[valid-type]
Text = Field(min_length=1, max_length=80)

# One validator per field, so a single bad value is dropped instead of failing the whole card.
# Field names match public/parse.js, so the page can use either result the same way.
TWIN_FIELDS: dict[str, TypeAdapter] = {
    "place": TypeAdapter(str),
    "age": TypeAdapter(int),
    "sign": TypeAdapter(Sign),
    "time": TypeAdapter(Time),
    "joinedMonth": TypeAdapter(Month),
    "joinedYear": TypeAdapter(int),
}
CONN_FIELDS: dict[str, TypeAdapter] = {
    "shared": TypeAdapter(int),
    "song": TypeAdapter(str),
    "songArtist": TypeAdapter(str),
    "artistA": TypeAdapter(str),
    "artistB": TypeAdapter(str),
}

# Range checks that types alone can't express.
RANGES = {
    "age": (13, 110),
    "joinedYear": (2006, date.today().year),  # Spotify launched in 2006
    "shared": (0, 100),
}


def check_field(kind: str, name: str, value):
    """Return the cleaned value, or raise ValueError if it breaks a rule."""
    fields = TWIN_FIELDS if kind == "twin" else CONN_FIELDS
    if name not in fields:
        raise ValueError(f"unknown field {name}")
    try:
        v = fields[name].validate_python(value)
    except ValidationError as e:
        raise ValueError(e.errors()[0]["msg"]) from None
    if isinstance(v, str):
        v = " ".join(v.split())
        if not 1 <= len(v) <= 80:
            raise ValueError("empty or too long")
    if name in RANGES:
        lo, hi = RANGES[name]
        if not lo <= v <= hi:
            raise ValueError(f"out of range {lo}-{hi}")
    return v


class ExtractRequest(BaseModel):
    text: str = Field(min_length=1, max_length=4000)


class Dropped(BaseModel):
    field: str
    value: object
    reason: str


class ExtractResponse(BaseModel):
    kind: Literal["twin", "conn", "unknown"]
    fields: dict[str, object]
    dropped: list[Dropped] = []
    model: str


# JSON schema the LLM must fill in (sent as a forced tool call, so the reply is always JSON).
TOOL = {
    "name": "record_card",
    "description": "Record the fields found in one Spotify Wrapped Audio Twin screenshot.",
    "input_schema": {
        "type": "object",
        "properties": {
            "kind": {"type": "string", "enum": ["twin", "conn", "unknown"],
                     "description": "twin = 'My Audio Twin' card, conn = 'How We're Connected' card, unknown = neither"},
            "place": {"type": "string", "description": "twin: the location after 'Located close to', e.g. 'Toronto, Canada'"},
            "age": {"type": "integer", "description": "twin: the age shown"},
            "sign": {"type": "string", "enum": SIGNS, "description": "twin: star sign"},
            "time": {"type": "string", "enum": TIMES, "description": "twin: usual listening time"},
            "joinedMonth": {"type": "string", "enum": MONTHS, "description": "twin: month they joined Spotify"},
            "joinedYear": {"type": "integer", "description": "twin: year they joined Spotify"},
            "shared": {"type": "integer", "description": "conn: number in 'N of our top artists'"},
            "song": {"type": "string", "description": "conn: the song in 'We each played SONG by ARTIST more than...'"},
            "songArtist": {"type": "string", "description": "conn: the artist of that song"},
            "artistA": {"type": "string", "description": "conn: first artist in 'jump from A to B'"},
            "artistB": {"type": "string", "description": "conn: second artist in 'jump from A to B'"},
        },
        "required": ["kind"],
    },
}
