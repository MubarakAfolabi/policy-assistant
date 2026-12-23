# Nonprofit Policy Assistant

A free, open demo of a retrieval-augmented (RAG) assistant that answers staff and volunteers' questions about a small nonprofit's written policies (leave, conduct, expenses, safeguarding, volunteering), with citations and a check that every answer is backed by the documents.

> General information from policy documents. Not legal or HR advice. Independent demo built on public sample documents, not affiliated with any organisation.

## What it does
- Answers strictly from a library of policy documents and shows the document and page behind every answer.
- Runs a **groundedness check**: a second pass verifies the answer is supported by the retrieved text, and blocks it if not.
- Says "I'm not sure" when the documents don't cover the question.
- Declines to give legal advice or decide individual disputes.

## Answer statuses (`POST /chat`)
| status | meaning |
| --- | --- |
| `ok` | cited, verified answer |
| `not_sure` | nothing relevant found, the model said it wasn't covered, or the answer had no citations |
| `unverified` | the answer failed the groundedness check, so it was withheld |
| `declined` | the question asked for legal advice or a decision on a personal case |
| `invalid` | empty question |

## Stack
Next.js (`/web`, Phase 3) · Express (`/api`) · Postgres + pgvector · Ollama for free local embeddings and answers (swappable through `.env`)

## Quick start

1. `docker compose up -d` (Postgres with pgvector). No Docker? Install Postgres, enable `vector`, run `api/db/schema.sql`.
2. Install Ollama, then `ollama pull nomic-embed-text` and `ollama pull llama3.2:3b` (check the Ollama library if a name has changed). If you change embedding model, update `vector(768)` in `api/db/schema.sql`.
3. `cp .env.example api/.env && cd api && npm install`
4. Put documents in `data/raw/` and list them in `data/sources.csv`.
5. `npm run ingest`
6. Try it:
   ```bash
   npm run query -- "How many days of annual leave do staff get?"   # retrieval only
   npm run ask   -- "How many days of annual leave do staff get?"   # full pipeline
   npm start                                                        # API on :4000
   npm test                                                         # unit tests, no DB or model needed
   ```

API example:
```bash
curl -X POST localhost:4000/chat -H 'Content-Type: application/json' \
  -d '{"question": "What is the expenses approval process?"}'
```

## Run the chat website

Two terminals:

```bash
# 1. API (from api/)
npm start                      # http://localhost:4000

# 2. Website (from web/)
cp .env.example .env.local     # NEXT_PUBLIC_API_URL=http://localhost:4000
npm install
npm run dev                    # http://localhost:3000
```

The page shows cited answers with expandable sources, clear messages for "not sure", "couldn't verify" and "can't help with that", and the list of documents the assistant uses (`GET /documents`). Answers can take 15 to 60 seconds on a local model, so a loading message is shown.

## Uploads

Visitors can add their own PDF, `.txt` or `.md` file. It is private to their browser and deleted after 24 hours (`UPLOAD_TTL_HOURS`). Chat answers then draw on the shared library plus that visitor's uploads only.

**One-time step on an existing database** (Docker only applies `schema.sql` on a fresh volume): `cd api && npm run migrate`.

How it works: the frontend makes a random id once (`crypto.randomUUID()`, kept in `localStorage`) and sends it as the `X-Session-Id` header on every call. It is not a login. It only keeps one visitor's files apart from another's, so treat it as a secret and never list it.

| Call | Notes |
| --- | --- |
| `POST /upload` | Body is the raw file. Headers: `X-Session-Id`, `X-Filename` (URL-encoded). Returns `201 {document:{id,title,issuer,chunks,expires_at,uploaded:true}}`. Errors `{error}`: 400 bad file or session, 409 too many documents, 413 too large, 415 wrong type, 422 no readable text, 429 rate limit. Slow (seconds to a minute) because every chunk is embedded locally. |
| `GET /documents` | Shared library plus this session's uploads. Uploads carry `id`, `uploaded:true`, `expires_at`. |
| `DELETE /documents/:id` | Only the owning session can delete. `204`, or `404`. |
| `POST /chat` | Send the same `X-Session-Id` header to include the visitor's uploads. |

Limits (all in `.env`): 5 MB per file, 5 documents per visitor, about 200 sections per document, 5 uploads per minute per IP. Scanned PDFs (images of text) are rejected.

Known limits to mention in the case study: uploaded text is untrusted and goes to the model as a passage (the citation and numbers checks still apply, but a crafted document could still try to steer the answer); the session id is not real authentication; the vector index filters by owner after searching, which is fine for a demo-sized library but would need a partial index or per-owner partitioning at scale.

## Deploy online (free tiers)

The local setup needs Ollama, which free hosts cannot run. To put the API online, use hosted models and a hosted database. Free-tier limits and terms change, so check each provider's current page.

1. **Embeddings**: Google Gemini, `EMBED_PROVIDER=gemini`, `EMBED_MODEL=gemini-embedding-001`, `EMBED_DIM=768`, `EMBED_API_KEY` (from Google AI Studio). 768 matches the default database. Run `npm run check:embed` first to test the key.
2. **Chat model** (OpenAI-compatible, for example Groq): `LLM_PROVIDER=openai-compatible`, `OPENAI_BASE_URL`, `OPENAI_API_KEY`, `CHAT_MODEL` (a larger model than 3B).
3. **Database**: a hosted Postgres with the `vector` extension (Neon and Supabase offer it). Use a **new, empty database**, because vectors from different embedding models are not compatible. Set `DATABASE_URL`, then run `npm run migrate` and `npm run ingest` once against it.
4. **API host**: any Node host. Set the variables above plus `ALLOWED_ORIGIN` (your frontend's exact URL). Free web services sleep when idle, so the first request can take about a minute.
5. **Frontend**: deploy to Vercel with `NEXT_PUBLIC_API_URL` set to the API's URL.
6. **Check**: re-run `npm run eval:answers` against the hosted setup. The numbers will differ from the local 3B model, which is worth reporting as a second result.

API keys live only in the API's environment variables. Never put them in the frontend or commit them.

**Data handling.** Questions and uploaded text are sent to the providers you choose. Google's free (unpaid) Gemini terms say inputs may be used to improve its products and reviewed by people, and tell you not to send sensitive, confidential or personal information. The shared library here is public or fictional; the upload box warns visitors. Paid terms differ.

## Documents to collect (8-12)
- 3-4 sample nonprofit staff handbooks or HR policy templates
- 2-3 volunteer policy templates
- 2 safeguarding / code of conduct templates
- The Nigerian Labour Act, if you want a local legal baseline

Use sources that allow reuse (check each licence or terms), keep the issuer and URL in `sources.csv`, and keep the "independent demo" label visible.

## Tuning
- `MIN_SCORE` (default 0.45): passages below this similarity are ignored. Too high and good answers become "not sure"; too low and weak passages leak in. Tune it with `npm run eval`.
- **Chunking:** Markdown documents are split by section, so each chunk is one topic with the document title and heading attached. PDFs are split by word count. After changing chunking or embedding settings, run `npm run ingest` again.
- `TOP_K` (default 5).
- `GROUNDEDNESS_CHECK`: `numbers` (default), `llm`, `both` or `off`. `numbers` blocks any answer containing a figure that is not in the retrieved text, or that does not resemble the passage it cites. `llm` adds a second model pass. See `eval/results/` for measured differences.
- The code also repairs two common small-model slips: a missing citation is assigned to the passage that best matches the answer, and a wrong citation is replaced when another passage matches clearly better.
- Small local models can be weak fact-checkers. If the check is too strict or too lenient, try a larger local model or a hosted free tier through `LLM_PROVIDER=openai-compatible`.

## Roadmap
- [x] Phase 1: ingestion and retrieval
- [x] Phase 2: cited answers, groundedness check, `/chat` API
- [x] Phase 3: Next.js chat UI (`/web`)
- [ ] Phase 4: evaluation (`eval/questions.json`)
- [ ] Phase 5: deploy, demo video, case study

## Layout
```
web/app/{layout,page,chat}.js, globals.css
api/
  db/schema.sql
  src/{db,chunk,llm,prompts,rag,ratelimit,server}.js
  scripts/{ingest,query,ask,eval}.js
  test/rag.test.js
data/{raw/,sources.csv}
eval/questions.json
```
