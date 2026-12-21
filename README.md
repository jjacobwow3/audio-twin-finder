# Audio Twin Finder

People upload their Spotify Wrapped **My Audio Twin** and **How We're Connected** screenshots. The site reads them, saves the details, and matches each person with the one whose card describes them.

## How matching works

Your twin card describes your twin, and their card describes you. So every entry stores two things:

- **Your twin's card** (from the screenshot): city, age, star sign, listening time, join date
- **About you** (typed in): the same fields, describing you

**Age, star sign and Spotify join date (month and year) are required** for both you and your twin's card. The page checks them before submitting, and the server checks them again.

Many people don't know their own join date, and Spotify's Web API doesn't provide it. So the page offers:
- an **"I don't know when I joined"** box (your twin's join date is still required, since it's printed on the card), and
- an **import from Spotify's "Download your data"** export. Upload the .zip or `Userdata.json` and the page reads the `creationTime` field on the device (`public/spotifydata.js`). The file is never uploaded.

A pair matches when **A's own details fit B's twin card** *and* **B's own details fit A's twin card**. Age and star sign must agree both ways. The **How We're Connected** card is the same for both twins (shared artist count, the song you both played, the "jump from X to Y" artists), so it counts as the strongest clue.

- 50% or higher: shown as a "possible match", with socials hidden
- 75% or higher: shown as your twin, with their socials visible, and they get an email or text alert if they turned alerts on

Screenshots are read **in the visitor's browser** with Tesseract.js. Images never leave the device.

## AI reading

OCR text from Wrapped cards is noisy (`Tor0nto`, `Gem1ni`, `Tay1or Swift`), and the regex parser can't fix that. So the page sends the text of each screenshot to `/api/extract`, and the server passes it to a small **Python (FastAPI) service** in `extractor/`, which:

1. asks an LLM (an open model on Groq's free tier by default; Claude also supported) to fill in a fixed JSON schema, using a forced tool call so the reply is always structured;
2. validates every field with Pydantic (valid star sign, age 13–110, join year from 2006, and so on) and drops any that fail;
3. drops any value that **isn't actually in the OCR text** (fuzzy match, so fixed typos pass but invented values don't).

The page merges this with the regex result, and still uses the regex parser alone if the service is off, slow or failing. Visitors can always correct fields by hand.

`extractor/eval/run_eval.py` measures both parsers on labeled screenshots. See `extractor/README.md`.

## Privacy

- Socials are only shown to someone who scores 75% or higher with you.
- With AI reading on, the OCR text of each screenshot (not the image) is sent to the LLM provider (Groq by default) to be read. Nothing else is.
- Email and phone are kept in separate columns and are never sent to anyone else. They're only used for the one alert.
- Nobody can browse the list of entries. You only ever see your own matches.
- Each person gets a private link (`/#me=id.token`) to come back to, edit, or delete their entry. That link is also what the alert sends.

## Run it locally

Needs **Node 22.5 or newer**. There's nothing to install.

```bash
npm start            # then open http://localhost:3000
```

The database is a single SQLite file (`twins.db`) that's created automatically.

## Environment variables

| Variable | What it's for |
|---|---|
| `PORT` | Defaults to 3000 (hosts set this for you) |
| `PUBLIC_URL` | Your site's address, e.g. `https://audio-twin-finder.onrender.com`. Used in alert links |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | Store data in a free [Turso](https://turso.tech) database instead of a local file. Needed on hosts with no disk, like Render's free plan |
| `DB_PATH` | Local SQLite file when Turso isn't set (default `./twins.db`) |
| `RESEND_API_KEY`, `FROM_EMAIL` | Email alerts through [Resend](https://resend.com). `FROM_EMAIL` must be on a domain you've verified there |
| `TWILIO_SID`, `TWILIO_TOKEN`, `TWILIO_FROM` | Text alerts through [Twilio](https://twilio.com). `TWILIO_FROM` is your Twilio number |
| `EXTRACTOR_URL`, `EXTRACTOR_TOKEN` | Turn on AI reading: the extractor service's address and the shared token it expects. Leave unset to use only the regex parser |

If the email or SMS keys aren't set, alerts are printed to the server log instead.

## Deploying for free (Render + Turso)

1. **Database:** sign up at turso.tech (GitHub sign-in works), create a database, and copy its **URL** (`libsql://…`) and an **auth token**.
2. **Site:** sign up at render.com with GitHub, choose **New → Web Service**, pick this repo, and set:
   - Instance type: **Free**
   - Build command `npm install`, start command `npm start`
   - Environment: `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `NODE_VERSION=22`
3. That's it. On Render the site picks up its own address automatically (used in alert links). Set `PUBLIC_URL` only if you add a custom domain.

Render's free sites sleep after 15 minutes with no visitors, so the next visit takes about a minute to wake up. Your data is safe in Turso while it sleeps. A paid Render instance (from about US$7/month) stays awake.

Every push to the repo redeploys the site automatically.

**AI reading (optional):** `render.yaml` also defines `twin-extractor`, a free Docker service. Deploy it as a Blueprint (**New → Blueprint**), paste your `GROQ_API_KEY` when asked (free from [console.groq.com](https://console.groq.com), no card needed), then set `EXTRACTOR_URL` on the site to the extractor's address. The shared token is generated and copied for you. Free services sleep, so the first screenshot after a quiet spell may use the regex parser while the extractor wakes up.

## Files

- `server.js`: API, matching, storage, alerts
- `public/index.html`: the whole site (upload, reading screenshots, form, results)
- `public/parse.js`: turns screenshot text into fields (also runs in Node for testing)
- `extractor/`: Python service that reads OCR text with an LLM (with tests, eval and Dockerfile)
- `public/spotifydata.js`: reads the join date from a Spotify data download (zip or Userdata.json)

## Tweaking

- Match thresholds: `SHOW` and `REVEAL` at the top of `server.js`
- Field weights: `fit()` and `connFit()` in `server.js`
- If Spotify uses different wording on some cards, adjust the patterns in `public/parse.js`. Visitors can always fix fields by hand anyway.
