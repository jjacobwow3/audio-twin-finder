# Extractor

A small FastAPI service that turns noisy OCR text from a Spotify Wrapped Audio Twin screenshot into validated fields. The Node server calls it; the page falls back to `public/parse.js` when it's off.

```
OCR text ─▶ LLM (forced tool call, fixed JSON schema) ─▶ Pydantic checks per field ─▶ "is it in the text?" check ─▶ fields
```

- `extractor/llm.py`: the LLM call. `EXTRACTOR_PROVIDER` picks `groq` (default, free tier, model `openai/gpt-oss-20b`) or `anthropic` (`claude-haiku-5-5`). `EXTRACTOR_MODEL` overrides the model. Both use a forced tool call, so the reply is always the same JSON shape.
- `extractor/schema.py`: field types, ranges and the JSON schema sent to the model.
- `extractor/grounding.py`: drops values that don't appear in the OCR text (fuzzy, so fixed typos still pass; numbers must match exactly).
- `extractor/pipeline.py`: puts it together and reports every dropped field with a reason.
- `extractor/app.py`: `POST /extract` (needs the `x-extractor-token` header), `GET /health`.

## Run it

```bash
cd extractor
pip install -r requirements-dev.txt
export GROQ_API_KEY=...  EXTRACTOR_TOKEN=any-long-random-string
uvicorn extractor.app:app --port 8000
```

Then start the site with `EXTRACTOR_URL=http://localhost:8000 EXTRACTOR_TOKEN=<same string> npm start`.

With Docker: `docker build -t twin-extractor . && docker run -p 8000:8000 -e GROQ_API_KEY -e EXTRACTOR_TOKEN twin-extractor`

## Tests

`pytest` runs with a fake LLM, so it needs no API key.

## Measuring accuracy

`eval/run_eval.py` compares the regex parser with the LLM extractor on labeled screenshots:

1. Open the site with `?debug` (e.g. `http://localhost:3000/?debug`), upload a screenshot, and copy the `{"text": ...}` line from the browser console.
2. Add a line to `eval/cases.jsonl` with that text and the fields you can see on the screenshot. `eval/cases.example.jsonl` shows the format (its two cards are made-up examples, not real screenshots).
3. Run `python eval/run_eval.py eval/cases.jsonl`.

It reports, for each parser: card type accuracy, the share of fields read correctly, wrong fields, invented fields and fully correct cards.
