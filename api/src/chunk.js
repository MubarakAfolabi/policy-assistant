// Splits text into overlapping chunks by word count.
// ~350 words is roughly 450-500 tokens, with a small overlap so sentences
// that straddle a boundary are not lost.
// Defaults can be overridden with CHUNK_SIZE / CHUNK_OVERLAP in .env. Smaller chunks (about
// 150 words) suit short policy documents, where one chunk should cover one topic.
export function chunkText(
  text,
  {
    size = Number(process.env.CHUNK_SIZE) || 350,
    overlap = Number(process.env.CHUNK_OVERLAP) || 50,
  } = {}
) {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (words.length === 0) return [];

  const chunks = [];
  const step = Math.max(1, size - overlap);
  for (let start = 0; start < words.length; start += step) {
    const piece = words.slice(start, start + size).join(' ');
    // Skip tiny trailing fragments that are already covered by the overlap.
    if (start > 0 && piece.split(' ').length < overlap) break;
    chunks.push(piece);
    if (start + size >= words.length) break;
  }
  return chunks;
}

// Chunks a Markdown document by section instead of by word count, so each chunk covers one
// topic (for example "Expenses") and starts with the document title and section heading.
// Heading numbers ("8.") are dropped so a model does not mistake them for passage numbers.
// A section longer than maxWords is split with chunkText, and every piece keeps the prefix.
export function chunkMarkdown(
  text,
  { docTitle = '', maxWords = Number(process.env.CHUNK_MAX_SECTION) || 250, overlap = 30 } = {}
) {
  const cleanHeading = (h) => h.replace(/^\d+(?:\.\d+)*\.?\s*/, '').trim();

  const sections = [];
  let current = { heading: '', lines: [] };
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^#{1,6}\s+(.*)$/);
    if (m) {
      sections.push(current);
      current = { heading: cleanHeading(m[1]), lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  sections.push(current);

  const chunks = [];
  for (const { heading, lines } of sections) {
    const body = lines.join(' ').replace(/\s+/g, ' ').trim();
    if (!body) continue;
    const prefix = [docTitle, heading].filter(Boolean).join(' - ');
    const label = prefix ? `${prefix}: ` : '';
    const words = body.split(' ');
    if (words.length <= maxWords) chunks.push(label + body);
    else for (const piece of chunkText(body, { size: maxWords, overlap })) chunks.push(label + piece);
  }
  return chunks;
}
