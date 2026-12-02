/** Deep copy that keeps class prototypes, typed arrays and shared/cyclic references
 * (the match is copied for undo, like Python's copy.deepcopy). */
export function deepClone<T>(obj: T): T {
  const seen = new Map<any, any>();
  const go = (v: any): any => {
    if (v === null || typeof v !== "object") return v;
    const hit = seen.get(v);
    if (hit !== undefined) return hit;
    if (ArrayBuffer.isView(v)) {
      const c = (v as any).slice();
      seen.set(v, c);
      return c;
    }
    if (Array.isArray(v)) {
      const c: any[] = [];
      seen.set(v, c);
      for (let i = 0; i < v.length; i++) c.push(go(v[i]));
      return c;
    }
    if (v instanceof Map) {
      const c = new Map();
      seen.set(v, c);
      for (const [k, x] of v) c.set(k, go(x));
      return c;
    }
    if (v instanceof Set) {
      const c = new Set();
      seen.set(v, c);
      for (const x of v) c.add(go(x));
      return c;
    }
    const c = Object.create(Object.getPrototypeOf(v));
    seen.set(v, c);
    for (const k of Object.keys(v)) c[k] = go(v[k]);
    return c;
  };
  return go(obj);
}
