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

## Documents to collect (8-12)
- 3-4 sample nonprofit staff handbooks or HR policy templates
- 2-3 volunteer policy templates
- 2 safeguarding / code of conduct templates
- The Nigerian Labour Act, if you want a local legal baseline

Use sources that allow reuse (check each licence or terms), keep the issuer and URL in `sources.csv`, and keep the "independent demo" label visible.

## Tuning
- `MIN_SCORE` (default 0.45): passages below this similarity are ignored. Too high and good answers become "not sure"; too low and weak passages leak in. Tune it with `npm run eval`.
- `TOP_K` (default 5).
- `GROUNDEDNESS_CHECK`: `numbers` (default), `llm`, `both` or `off`. `numbers` blocks any answer containing a figure that is not in the retrieved text, or that does not resemble the passage it cites. `llm` adds a second model pass. See `eval/results/` for measured differences.
- The code also repairs two common small-model slips: a missing citation is assigned to the passage that best matches the answer, and a wrong citation is replaced when another passage matches clearly better.
- Small local models can be weak fact-checkers. If the check is too strict or too lenient, try a larger local model or a hosted free tier through `LLM_PROVIDER=openai-compatible`.

## Roadmap
- [x] Phase 1: ingestion and retrieval
- [x] Phase 2: cited answers, groundedness check, `/chat` API
- [ ] Phase 3: Next.js chat UI
- [ ] Phase 4: evaluation (`eval/questions.json`)
- [ ] Phase 5: deploy, demo video, case study

## Layout
```
api/
  db/schema.sql
  src/{db,chunk,llm,prompts,rag,ratelimit,server}.js
  scripts/{ingest,query,ask,eval}.js
  test/rag.test.js
data/{raw/,sources.csv}
eval/questions.json
```
