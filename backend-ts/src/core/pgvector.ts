/**
 * pgvector text-format helpers. Values are always sent as parameters and cast
 * (`$1::vector`) rather than interpolated into SQL.
 */
export function toPgVector(vector: readonly number[]): string {
  if (vector.length === 0) throw new Error('vector must not be empty');
  for (const value of vector) {
    if (!Number.isFinite(value)) throw new Error('vector values must be finite numbers');
  }
  return `[${vector.join(',')}]`;
}

export function parsePgVector(value: string): number[] {
  const trimmed = value.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error('invalid pgvector literal');
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];
  const parsed = inner.split(',').map((part) => Number(part.trim()));
  if (parsed.some((item) => !Number.isFinite(item))) {
    throw new Error('invalid pgvector literal');
  }
  return parsed;
}
