// A-IN-4: every string in an event, object keys included, must be storable in Postgres: no
// U+0000 (NUL) and no unpaired UTF-16 surrogate.
//
// JSON allows both as escapes ("\u0000", "\ud800"), JSON.parse keeps them, and the schema would
// pass them (even in an ignored extra field). But the raw body is stored in a jsonb column for
// audit (A-IN-6), and Postgres rejects both there: the insert fails, the sender gets a 500 and
// retries the same event forever. Even outside jsonb, node-postgres encodes a lone surrogate as
// U+FFFD, so rings "\ud800" and "\udc01" would be stored as one ID. Rejecting such an event up
// front with a 400 tells the sender the event itself is unusable. A surrogate *pair* (an emoji)
// is well-formed and stored as is.

export interface InvalidString {
  /** JSON Pointer (RFC 6901) of the first offending value or key; `/` for the body itself. */
  path: string;
  inKey: boolean;
  /** What is wrong, for the error message. */
  problem: string;
}

function problemOf(s: string): string | undefined {
  if (s.includes('\u0000')) return 'U+0000 (NUL)';
  if (!s.isWellFormed()) return 'an unpaired UTF-16 surrogate';
  return undefined;
}

/**
 * The first string (value or object key) in `value` that Postgres cannot store, or undefined
 * if there is none. Iterative, so a deeply nested body cannot overflow the stack.
 */
export function findInvalidString(value: unknown): InvalidString | undefined {
  const stack: { value: unknown; path: string }[] = [{ value, path: '' }];
  while (stack.length > 0) {
    const { value: v, path } = stack.pop() as { value: unknown; path: string };
    if (typeof v === 'string') {
      const problem = problemOf(v);
      if (problem) return { path: path || '/', inKey: false, problem };
    } else if (Array.isArray(v)) {
      for (let i = v.length - 1; i >= 0; i--) stack.push({ value: v[i], path: `${path}/${i}` });
    } else if (v !== null && typeof v === 'object') {
      const entries = Object.entries(v);
      for (let i = entries.length - 1; i >= 0; i--) {
        const [key, child] = entries[i] as [string, unknown];
        const childPath = `${path}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`;
        const problem = problemOf(key);
        if (problem) return { path: childPath, inKey: true, problem };
        stack.push({ value: child, path: childPath });
      }
    }
  }
  return undefined;
}
