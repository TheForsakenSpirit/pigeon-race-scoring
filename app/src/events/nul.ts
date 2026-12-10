// A-IN-4: no string in an event may contain U+0000 (NUL).
//
// JSON allows "\u0000" in a string, and the schema would pass it (even in an ignored extra
// field), but Postgres cannot store it in `text` or `jsonb`: the insert fails, the sender gets a
// 500 and retries the same event forever. Rejecting it up front with a 400 tells the sender the
// event itself is unusable.

/**
 * The JSON Pointer of the first string (value or object key) in `value` that contains U+0000,
 * or undefined if there is none. Iterative, so a deeply nested body cannot overflow the stack.
 */
export function findNul(value: unknown): { path: string; inKey: boolean } | undefined {
  const stack: { value: unknown; path: string }[] = [{ value, path: '' }];
  while (stack.length > 0) {
    const { value: v, path } = stack.pop() as { value: unknown; path: string };
    if (typeof v === 'string') {
      if (v.includes('\u0000')) return { path: path || '/', inKey: false };
    } else if (Array.isArray(v)) {
      for (let i = v.length - 1; i >= 0; i--) stack.push({ value: v[i], path: `${path}/${i}` });
    } else if (v !== null && typeof v === 'object') {
      const entries = Object.entries(v);
      for (let i = entries.length - 1; i >= 0; i--) {
        const [key, child] = entries[i] as [string, unknown];
        const childPath = `${path}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`;
        if (key.includes('\u0000')) return { path: childPath, inKey: true };
        stack.push({ value: child, path: childPath });
      }
    }
  }
  return undefined;
}
