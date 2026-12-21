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
