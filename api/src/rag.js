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

// Returns the passage numbers cited in the text that exist (1..max). Accepts [1], [1][3],
// [1, 3], [ 2 ], [1-3] and [1 and 3].
export function extractCitations(text, max) {
  const found = new Set();
  for (const m of text.matchAll(/\[\s*(\d+(?:\s*(?:,|-|–|—|&|\band\b)\s*\d+)*)\s*\]/gi)) {
    for (const part of m[1].split(/\s*(?:,|&|\band\b)\s*/i)) {
      const range = part.match(/^(\d+)\s*[-–—]\s*(\d+)$/);
      const from = Number(range ? range[1] : part);
      const to = Number(range ? range[2] : part);
      for (let n = Math.max(1, from); n <= Math.min(to, max); n++) found.add(n);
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

// Returns the numbers that appear in the answer but in none of the given passages.
export function findUnsupportedNumbers(answer, passages) {
  const allowed = new Set();
  for (const p of passages) {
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

// Share of the answer's content words that also appear in the passage (0 to 1).
// Returns null when the answer has no content words to compare.
export function overlapScore(answer, passageText) {
  const words = contentWords(answer);
  if (words.size === 0) return null;
  const pw = contentWords(passageText);
  let hits = 0;
  for (const w of words) if (pw.has(w)) hits++;
  return hits / words.size;
}

// Scores every passage against the answer and picks the best one (1-based number).
export function scorePassages(answer, passages) {
  const scores = passages.map((p) => overlapScore(answer, p.content));
  let best = null;
  scores.forEach((s, i) => {
    if (s !== null && (best === null || s > best.score)) best = { n: i + 1, score: s };
  });
  return { scores, best };
}

// For an answer with no citation marker: the passage it matches best, or null if none is
// close enough.
export function attributePassage(answer, passages, minOverlap = 0.5) {
  const { best } = scorePassages(answer, passages);
  return best && best.score >= minOverlap ? best.n : null;
}

// Removes "According to passage [4]," style openings that small models add, and capitalises.
export function tidyAnswer(text) {
  const t = text
    .replace(/\b(?:according to|as stated in|as per)\s+passages?\s*\[?\d+\]?\s*,?\s*/gi, '')
    .replace(/^\s*[*\-\u2022]\s+/, '') // a leading bullet marker some models add
    .replace(/\s{2,}/g, ' ')
    .trim();
  return t ? t[0].toUpperCase() + t.slice(1) : t;
}

// A readable excerpt for the source card: ends at a sentence if possible, never mid-word.
export function makeExcerpt(content, max = 500) {
  const text = String(content ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '));
  if (end > max * 0.5) return head.slice(0, end + 1);
  return `${head.slice(0, head.lastIndexOf(' ')).trimEnd()}\u2026`;
}

// Replaces every citation marker in the text with a single [n] at the end.
export function replaceMarkers(text, n) {
  return `${text.replace(/\s*\[[^\]]*\d[^\]]*\]/g, '').trim()} [${n}]`;
}

// off | numbers | llm | both.
//   numbers (default): every figure in the answer must appear in the retrieved text.
//   llm:               a second model pass judges the answer against the cited text.
//   both:              numbers first, then llm. Best with a strong model; a 3B model is too harsh.
export function parseGroundednessMode(value) {
  const v = String(value ?? '').trim().toLowerCase();
  if (v === '') return 'numbers';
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
    minAttribution = 0.5, // overlap needed to add a citation the model forgot
    minSupport = 0.4, // overlap needed between the answer and the passage it cites
    correctionMargin = 0.15, // how much better another passage must match to replace a citation
    debug = false, // when true, withheld answers are returned as `draft` for inspection
  } = config;
  // `groundedness` is the preferred setting. `groundednessCheck: false` still works.
  const mode =
    config.groundedness !== undefined
      ? parseGroundednessMode(config.groundedness)
      : config.groundednessCheck === false
        ? 'off'
        : 'numbers';

  // `context` is passed to `search` untouched (for example { sessionId } to include a user's uploads).
  return async function ask(rawQuestion, context = {}) {
    const question = String(rawQuestion ?? '').trim().slice(0, maxQuestionLength);
    if (!question) return reply('invalid', 'Please type a question.');

    if (isAdviceRequest(question)) return reply('declined', DECLINED_MESSAGE);

    const [vector] = await embed(question, 'query');
    const hits = await search(vector, k, context);
    const passages = hits.filter((h) => h.score >= minScore);
    if (passages.length === 0) {
      return reply('not_sure', NOT_SURE_MESSAGE, [], { reason: 'no_relevant_passages' });
    }

    const raw = (await generate(buildAnswerMessages(question, passages))).trim();
    const withDraft = debug ? { draft: raw } : {};

    if (raw.includes('NOT_COVERED')) {
      return reply('not_sure', NOT_SURE_MESSAGE, [], { reason: 'model_not_covered', ...withDraft });
    }

    let finalAnswer = tidyAnswer(raw);
    let cited = extractCitations(finalAnswer, passages.length);
    const { scores, best } = scorePassages(finalAnswer, passages);
    let assigned = false;
    let corrected = false;

    if (cited.length === 0) {
      // Small models often forget the marker, or cite a number that is not a passage (such as
      // a section number from a heading). Drop such markers and, if the answer clearly matches
      // one retrieved passage, cite that passage ourselves. The checks below still apply.
      finalAnswer = finalAnswer.replace(/\s*\[[^\]]*\d[^\]]*\]/g, '').trim();
      if (!best || best.score < minAttribution) {
        return reply('not_sure', NOT_SURE_MESSAGE, [], { reason: 'no_citations', ...withDraft });
      }
      cited = [best.n];
      finalAnswer = `${finalAnswer} [${best.n}]`;
      assigned = true;
    } else if (best) {
      // Small models sometimes cite the wrong passage. If another passage matches the answer
      // clearly better, cite that one instead.
      const citedBest = Math.max(...cited.map((n) => scores[n - 1] ?? 0));
      if (citedBest + correctionMargin < best.score) {
        cited = [best.n];
        finalAnswer = replaceMarkers(finalAnswer, best.n);
        corrected = true;
      }
    }

    // The answer must resemble the passage(s) it cites.
    if (mode !== 'off' && best) {
      const support = Math.max(...cited.map((n) => scores[n - 1] ?? 0));
      if (support < minSupport) {
        return reply('unverified', NOT_SURE_MESSAGE, [], {
          reason: 'low_overlap',
          ...(debug && { draft: finalAnswer }),
        });
      }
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
        excerpt: makeExcerpt(p.content),
        score: Number(p.score.toFixed(3)),
      };
    });

    return reply('ok', finalAnswer, sources, {
      ...(assigned && { citation_assigned: true }),
      ...(corrected && { citation_corrected: true }),
    });
  };
}
