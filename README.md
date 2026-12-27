# Nonprofit Policy Assistant (API)

A retrieval-augmented (RAG) assistant that answers staff and volunteers' questions about a small nonprofit's written policies, with a citation for every answer. If the documents don't cover a question it says "not sure", and it declines to give legal advice.

> General information from policy documents. Not legal or HR advice. An independent portfolio project built on public and fictional sample documents, not affiliated with any organisation.

- **Frontend:** [policy-assistant-frontend](https://github.com/MubarakAfolabi/policy-assistant-frontend) (Next.js)
- **Live demo:** https://policy-assistant-frontend-roan.vercel.app/

## What it does

- Answers only from a library of policy documents and shows the passage behind each answer.
- Says "not sure" when nothing relevant is found, and declines legal-advice questions.
- Checks its own answers: every number must appear in the retrieved text, and citations are verified.
- Lets a visitor upload a PDF, `.txt` or `.md` file. It is private to that browser and deleted after 24 hours.

## How it works

```
question → advice guard → embed → pgvector top-k → cited answer → checks → response
```

1. **Guard:** a pattern check declines legal-advice requests before any model call.
2. **Retrieve:** the question is embedded and the closest passages are fetched from Postgres (pgvector, cosine). Passages scoring below `MIN_SCORE` (0.45) are dropped.
3. **Answer:** the chat model may use only those passages and must cite them.
4. **Verify:** citations are parsed and repaired, every number in the answer must appear in the passages, and failures come back as `unverified` instead of as an answer.

Markdown documents are chunked by section; PDFs by words (150 per chunk, 30 overlap).

## Answer statuses (`POST /chat`)

| status       | meaning                                                                              |
| ------------ | ------------------------------------------------------------------------------------ |
| `ok`         | cited, verified answer                                                               |
| `not_sure`   | nothing relevant found, the model said it wasn't covered, or there were no citations |
| `unverified` | the answer failed a check, so it was withheld                                        |
| `declined`   | the question asked for legal advice or a decision on a personal case                 |
| `invalid`    | empty question                                                                       |

## Results

On my 33-question test set (25 answerable, 5 not covered by the documents, 3 legal-advice):

| Setup                  | Answerable correct | "Not sure" when not covered | Legal declined | Made-up answers |
| ---------------------- | ------------------ | --------------------------- | -------------- | --------------- |
| Local, `llama3.2:3b`   | 21/25 (84%)        | 5/5                         | 3/3            | 0               |
| Hosted, `gpt-oss-120b` | 24/25 (96%)        | 5/5                         | 3/3            | 0               |

I tuned against these questions, so treat them as a development set and expect lower scores on new questions. The one hosted miss turns an exception into the headline: the policy says volunteers must be 18, with 16 to 17 allowed only in the youth programme, and the model answered 16. Run it yourself with `npm run eval` and `npm run eval:answers`; saved runs are in `eval/results/`.

## Stack

Express · Postgres + pgvector · Ollama (local) or Gemini embeddings + Groq chat (hosted) · Neon for hosted Postgres

## Quick start (local, free)

1. `docker compose up -d` starts Postgres with pgvector. No Docker? Install Postgres, enable `vector`, then run `npm run migrate`.
2. Install [Ollama](https://ollama.com), then `ollama pull nomic-embed-text` and `ollama pull llama3.2:3b`.
3. `cp .env.example api/.env && cd api && npm install`
4. `npm run migrate && npm run ingest`
5. Try it:
   ```bash
   npm run ask -- "How many days of annual leave do staff get?"   # full pipeline
   npm start                                                      # API on :4000
   npm test                                                       # unit tests, no DB or model needed
   ```

```bash
curl -X POST localhost:4000/chat -H 'Content-Type: application/json' \
  -d '{"question": "What is the expenses approval process?"}'
```

## API

| Call                    | Notes                                                                                                                                                                                  |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /chat`            | `{question}` → `{status, answer, sources}`. Send `X-Session-Id` to include that visitor's uploads.                                                                                     |
| `GET /documents`        | Shared library plus this session's uploads.                                                                                                                                            |
| `POST /upload`          | Raw file body. Headers: `X-Session-Id`, `X-Filename` (URL-encoded). Errors: 400 bad file, 409 too many documents, 413 too large, 415 wrong type, 422 no readable text, 429 rate limit. |
| `DELETE /documents/:id` | Only the owning session can delete.                                                                                                                                                    |

Upload limits (set in `.env`): 5 MB per file, 5 documents per visitor, `UPLOAD_MAX_CHUNKS` sections per document, 5 uploads per minute per IP. Scanned PDFs (images of text) are rejected.

## Deploy online (free tiers)

Free hosts can't run Ollama, so the hosted setup uses hosted models. Free-tier limits and terms change; check each provider.

1. **Database:** create an empty Neon project and use its connection string as `DATABASE_URL`. Use a new database, since vectors from different embedding models are not compatible.
2. **Embeddings:** Gemini. `EMBED_PROVIDER=gemini`, `EMBED_MODEL=gemini-embedding-001`, `EMBED_DIM=768`, `EMBED_API_KEY`.
3. **Chat:** Groq. `LLM_PROVIDER=openai-compatible`, `OPENAI_BASE_URL=https://api.groq.com/openai/v1`, `OPENAI_API_KEY`, `CHAT_MODEL=openai/gpt-oss-120b`.
4. **Settings:** `CHUNK_SIZE=150`, `CHUNK_OVERLAP=30`, `CHUNK_MODE=section`, `CHUNK_MAX_SECTION=250`, `UPLOAD_MAX_CHUNKS=100`, `ALLOWED_ORIGIN=<your frontend URL>`.
5. **Load data once** from your machine, pointing at Neon: `npm run check:embed`, `npm run migrate`, `npm run ingest`.
6. **API host:** deploy `api/` to a Node host (for example Render). Build command `npm install`, start command `npm start`, and the same variables as above. Free services sleep when idle, so the first request can take about a minute.
7. **Frontend:** deploy to Vercel with `NEXT_PUBLIC_API_URL` set to the API's URL.

Keys live only in the API host's environment variables. Never put them in the frontend or commit them.

## Privacy and limits

- In the hosted setup, questions and uploaded text are sent to Google (embeddings) and Groq (chat). Google's unpaid Gemini terms allow review and product improvement, so don't upload confidential files. The upload box says so.
- Only extracted passages and embeddings are stored, never the file, and they expire after 24 hours.
- The session id (random, kept in the browser) separates visitors but is not a login. Whoever runs the database can read stored passages.
- Uploaded text is untrusted. The checks reduce prompt-injection risk but don't remove it.
- Groq's free tier allows about two questions a minute.
- The vector search filters by owner after searching, which is fine at demo size but would need a partial index at scale.

## Tuning

- `MIN_SCORE` (0.45): passages below it are ignored. Too high gives "not sure" on good questions; too low lets weak passages in.
- `TOP_K` (5): passages sent to the model.
- `GROUNDEDNESS_CHECK`: `numbers` (default), `llm`, `both` or `off`. `numbers` is recommended; the `llm` judge was unreliable on a 3B model.
- After changing chunking or embedding settings, run `npm run ingest` again.

## Documents and licences

Only documents I'm allowed to reuse are included: fictional "Example Community Trust" policies written for this project, the Nigerian Labour Act (public law), and an ACNC template under CC BY 4.0 (attribution in `data/ATTRIBUTION.md`). Documents with unclear licences are not in the repo.

## Layout

```
api/
  db/schema.sql
  src/{db,chunk,llm,prompts,rag,upload,ratelimit,server}.js
  scripts/{migrate,ingest,query,ask,eval,eval-answers,regrade,check-embed}.js
  test/
data/{raw/,sources.csv}
eval/{questions.json,results/}
```
