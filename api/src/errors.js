// Some failures (for example a database connection that times out on every address) arrive as an
// AggregateError with an empty message. This turns any error into readable text.
export function describeError(err) {
  if (!err) return 'Unknown error';
  const parts = [];
  if (err.message) parts.push(err.message);
  if (Array.isArray(err.errors) && err.errors.length) {
    parts.push(
      err.errors
        .map((e) => [e.code, e.address && `${e.address}:${e.port}`, e.message].filter(Boolean).join(' '))
        .join('; ')
    );
  }
  if (parts.length === 0 && err.code) parts.push(err.code);
  return parts.join(' - ') || String(err);
}
