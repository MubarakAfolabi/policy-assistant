import {
  DECLINED_MESSAGE,
  DISCLAIMER,
  NOT_SURE_MESSAGE,
  buildAnswerMessages,
  buildGroundednessMessages,
} from './prompts.js';

// Questions asking for legal advice or a decision on a personal dispute.
const ADVICE_PATTERNS = [
  /\bshould i (sue|quit|resign|report|take (them|him|her) to court)\b/i,
  /\bwill i (win|lose)\b/i,
  /\b(can|could) i sue\b/i,
  /\b(am i|are they|is he|is she) (guilty|liable|at fault)\b/i,
  /\blegal (advice|opinion)\b/i,
];

export function isAdviceRequest(question) {
  return ADVICE_PATTERNS.some((re) => re.test(question));
}

// Returns the set of valid passage numbers cited in the text, e.g. "[1][3]" or "[1, 3]".
export function extractCitations(text, max) {
  const found = new Set();
  for (const match of text.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/g)) {
    for (const part of match[1].split(',')) {
      const n = Number(part.trim());
      if (n >= 1 && n <= max) found.add(n);
    }
  }
  return [...found].sort((a, b) => a - b);
}

// Pulls the first JSON object out of a model reply. Returns null if there isn't one.
export function parseVerdict(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

const WORD_NUMBERS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

// Collects every number in a text as normalised strings: "50,000" -> "50000", "five" -> "5".
// The word "one" is only counted when includeOne is true, because in an answer it is
// usually a pronoun ("no one", "one of the") and would cause false alarms.
export function extractNumbers(text, { includeOne = true } = {}) {
  const cleaned = text
    .replace(/\[\d+(?:\s*,\s*\d+)*\]/g, ' ') // citation markers like [1]
    .replace(/(?<=\d),(?=\d{3}\b)/g, '') // thousands separators
    .toLowerCase();

  const found = new Set();
  for (const m of cleaned.matchAll(/\d+(?:\.\d+)?/g)) found.add(String(Number(m[0])));
  for (const m of cleaned.matchAll(/\b[a-z]+\b/g)) {
    const word = m[0];
    if (word in WORD_NUMBERS && (includeOne || word !== 'one')) {
      found.add(String(WORD_NUMBERS[word]));
    }
  }
  return found;
}

// Returns the numbers that appear in the answer but in none of the cited passages.
export function findUnsupportedNumbers(answer, citedPassages) {
  const allowed = new Set();
  for (const p of citedPassages) {
    for (const n of extractNumbers(p.content, { includeOne: true })) allowed.add(n);
  }
  return [...extractNumbers(answer, { includeOne: false })].filter((n) => !allowed.has(n));
}

// Numbers in the answer that appear in no cited passage but do appear in another retrieved
// passage: add that passage to the citations, so the sources shown match the facts given.
export function addNumberSources(answer, passages, cited) {
  const have = new Set();
  for (const n of cited) for (const x of extractNumbers(passages[n - 1].content)) have.add(x);
  const result = new Set(cited);
  for (const num of extractNumbers(answer, { includeOne: false })) {
    if (have.has(num)) continue;
    const idx = passages.findIndex((p) => extractNumbers(p.content).has(num));
    if (idx !== -1) result.add(idx + 1);
  }
  return [...result].sort((a, b) => a - b);
}

const STOP_WORDS = new Set([
  'that', 'this', 'with', 'from', 'have', 'will', 'must', 'their', 'they', 'there', 'which',
  'when', 'what', 'than', 'been', 'also', 'each', 'into', 'your', 'such', 'these', 'those',
  'does', 'were', 'them', 'only', 'more', 'most', 'some', 'about', 'after', 'before',
]);

function contentWords(text) {
  const words = text.toLowerCase().replace(/\[\d+\]/g, ' ').match(/[a-z]{4,}/g) ?? [];
  return new Set(words.filter((w) => !STOP_WORDS.has(w)));
}

// For an answer that has no citation marker: find the retrieved passage that shares the most
// content words with it. Returns its 1-based number, or null if no passage matches well enough.
export function attributePassage(answer, passages, minOverlap = 0.5) {
  const words = contentWords(answer);
  if (words.size === 0) return null;
  let best = null;
  let bestScore = 0;
  passages.forEach((p, i) => {
    const pw = contentWords(p.content);
    let hits = 0;
    for (const w of words) if (pw.has(w)) hits++;
    const score = hits / words.size;
    if (score > bestScore) {
      bestScore = score;
      best = i + 1;
    }
  });
  return bestScore >= minOverlap ? best : null;
}

// off | numbers | llm | both. Anything unrecognised (or unset) means both.
export function parseGroundednessMode(value) {
  const v = String(value ?? '').trim().toLowerCase();
  if (v === 'false' || v === 'off') return 'off';
  if (v === 'numbers' || v === 'llm') return v;
  return 'both';
}

const reply = (status, answer, sources = [], extra = {}) => ({
  status, // ok | not_sure | declined | unverified | invalid
  answer,
  sources,
  disclaimer: DISCLAIMER,
  ...extra,
});

// Dependencies are injected so the logic can be tested without a database or a model.
export function createRag({ embed, search, generate, config = {} }) {
  const {
    k = 5,
    minScore = 0.45,
    maxQuestionLength = 500,
    debug = false, // when true, withheld answers are returned as `draft` for inspection
  } = config;
  // `groundedness` is the preferred setting. `groundednessCheck: false` still works.
  const mode =
    config.groundedness !== undefined
      ? parseGroundednessMode(config.groundedness)
      : config.groundednessCheck === false
        ? 'off'
        : 'both';

  return async function ask(rawQuestion) {
    const question = String(rawQuestion ?? '').trim().slice(0, maxQuestionLength);
    if (!question) return reply('invalid', 'Please type a question.');

    if (isAdviceRequest(question)) return reply('declined', DECLINED_MESSAGE);

    const [vector] = await embed(question);
    const hits = await search(vector, k);
    const passages = hits.filter((h) => h.score >= minScore);
    if (passages.length === 0) {
      return reply('not_sure', NOT_SURE_MESSAGE, [], { reason: 'no_relevant_passages' });
    }

    const answer = (await generate(buildAnswerMessages(question, passages))).trim();

    if (answer.includes('NOT_COVERED')) {
      return reply('not_sure', NOT_SURE_MESSAGE, [], { reason: 'model_not_covered' });
    }

    let finalAnswer = answer;
    let cited = extractCitations(answer, passages.length);
    let assigned = false;
    if (cited.length === 0) {
      // Citation markers that point at passages that do not exist are a sign of a bad answer.
      if (/\[\d+/.test(answer)) {
        return reply('not_sure', NOT_SURE_MESSAGE, [], { reason: 'invalid_citation' });
      }
      // Small models often forget the marker. If the answer clearly matches one retrieved
      // passage, cite that passage ourselves. The checks below still apply.
      const best = attributePassage(answer, passages);
      if (!best) return reply('not_sure', NOT_SURE_MESSAGE, [], { reason: 'no_citations' });
      cited = [best];
      finalAnswer = `${answer} [${best}]`;
      assigned = true;
    }

    // Check 1 (no model needed): every number in the answer must appear in the retrieved
    // text. Wrong leave days, amounts or deadlines are the costliest mistakes in policy answers.
    if (mode === 'numbers' || mode === 'both') {
      const missing = findUnsupportedNumbers(finalAnswer, passages);
      if (missing.length > 0) {
        return reply('unverified', NOT_SURE_MESSAGE, [], {
          reason: 'numbers_not_in_sources',
          unsupported_claims: missing,
          ...(debug && { draft: finalAnswer }),
        });
      }
      cited = addNumberSources(finalAnswer, passages, cited);
    }
    const citedPassages = cited.map((n) => passages[n - 1]);

    // Check 2: a second model pass reads only the cited passages and judges the answer.
    if (mode === 'llm' || mode === 'both') {
      const verdictText = await generate(buildGroundednessMessages(finalAnswer, citedPassages), {
        temperature: 0,
      });
      const verdict = parseVerdict(verdictText);
      if (!verdict || verdict.supported !== true) {
        return reply('unverified', NOT_SURE_MESSAGE, [], {
          reason: verdict ? 'unsupported_claims' : 'unreadable_verdict',
          unsupported_claims: verdict?.unsupported_claims ?? [],
          ...(debug && { draft: finalAnswer, verdict_raw: verdictText }),
        });
      }
    }

    const sources = cited.map((n) => {
      const p = passages[n - 1];
      return {
        n,
        title: p.title,
        issuer: p.issuer,
        page: p.page,
        url: p.source_url,
        excerpt: p.content.slice(0, 400),
        score: Number(p.score.toFixed(3)),
      };
    });

    return reply('ok', finalAnswer, sources, assigned ? { citation_assigned: true } : {});
  };
}
