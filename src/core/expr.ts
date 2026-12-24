/** Small safe expression language for flight programs. Angles are in degrees; true is 1 and false is 0. */
export type Getter = (name: string) => number;
export interface Compiled {
  run: (get: Getter) => number;
  names: string[];
}

const D = Math.PI / 180;
const FN: Record<string, [min: number, max: number, f: (...a: number[]) => number]> = {
  // No prototype: names such as 'constructor' must not resolve.
  __proto__: null as never,
  sin: [1, 1, (x) => Math.sin(x * D)],
  cos: [1, 1, (x) => Math.cos(x * D)],
  tan: [1, 1, (x) => Math.tan(x * D)],
  asin: [1, 1, (x) => Math.asin(Math.max(-1, Math.min(1, x))) / D],
  acos: [1, 1, (x) => Math.acos(Math.max(-1, Math.min(1, x))) / D],
  atan2: [2, 2, (y, x) => Math.atan2(y, x) / D],
  sqrt: [1, 1, (x) => Math.sqrt(Math.max(0, x))],
  abs: [1, 1, Math.abs],
  exp: [1, 1, Math.exp],
  ln: [1, 1, Math.log],
  floor: [1, 1, Math.floor],
  sign: [1, 1, Math.sign],
  min: [1, 20, Math.min],
  max: [1, 20, Math.max],
  clamp: [3, 3, (x, a, b) => Math.max(a, Math.min(b, x))],
  interp: [
    5,
    60,
    (x, ...p) => {
      if (x <= p[0]) return p[1];
      for (let i = 2; i < p.length; i += 2)
        if (x <= p[i]) return p[i - 1] + ((p[i + 1] - p[i - 1]) * (x - p[i - 2])) / (p[i] - p[i - 2] || 1);
      return p[p.length - 1];
    },
  ],
};
export const FUNCTIONS = Object.keys(FN);

type F = (g: Getter) => number;
const cache = new Map<string, Compiled>();

export function compile(src: string | number): Compiled {
  if (typeof src === 'number') {
    const n = src;
    return { run: () => n, names: [] };
  }
  const hit = cache.get(src);
  if (hit) return hit;
  const toks = src.match(/\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+|[A-Za-z_][A-Za-z_0-9.]*|<=|>=|==|!=|&&|\|\||[-+*/%^()<>!?:,]|\S/g) ?? [];
  let i = 0;
  const names: string[] = [];
  const fail = (m: string): never => {
    throw new Error(`Expression "${src}": ${m}`);
  };
  const eat = (t: string): void => {
    if (toks[i] !== t) fail(`expected '${t}' but found '${toks[i] ?? 'end'}'`);
    i++;
  };
  const BIN: Record<string, [number, (a: F, b: F) => F]> = {
    '||': [1, (a, b) => (g) => (a(g) || b(g) ? 1 : 0)],
    '&&': [2, (a, b) => (g) => (a(g) && b(g) ? 1 : 0)],
    '==': [3, (a, b) => (g) => +(a(g) === b(g))],
    '!=': [3, (a, b) => (g) => +(a(g) !== b(g))],
    '<': [4, (a, b) => (g) => +(a(g) < b(g))],
    '>': [4, (a, b) => (g) => +(a(g) > b(g))],
    '<=': [4, (a, b) => (g) => +(a(g) <= b(g))],
    '>=': [4, (a, b) => (g) => +(a(g) >= b(g))],
    '+': [5, (a, b) => (g) => a(g) + b(g)],
    '-': [5, (a, b) => (g) => a(g) - b(g)],
    '*': [6, (a, b) => (g) => a(g) * b(g)],
    '/': [6, (a, b) => (g) => a(g) / b(g)],
    '%': [6, (a, b) => (g) => a(g) % b(g)],
    '^': [8, (a, b) => (g) => Math.pow(a(g), b(g))],
  };
  const unary = (): F => {
    const t = toks[i++];
    if (t === '-') {
      const a = binary(7);
      return (g) => -a(g);
    }
    if (t === '+') return binary(7);
    if (t === '!') {
      const a = binary(7);
      return (g) => (a(g) ? 0 : 1);
    }
    if (t === '(') {
      const a = ternary();
      eat(')');
      return a;
    }
    if (t === undefined) return fail('unexpected end');
    if (/^[\d.]/.test(t)) {
      const n = Number(t);
      return () => n;
    }
    if (/^[A-Za-z_]/.test(t)) {
      if (toks[i] === '(') {
        const fn = FN[t];
        if (!fn) return fail(`unknown function '${t}'. Functions: ${FUNCTIONS.join(', ')}`);
        i++;
        const args: F[] = [];
        if (toks[i] !== ')') {
          args.push(ternary());
          while (toks[i] === ',') {
            i++;
            args.push(ternary());
          }
        }
        eat(')');
        if (args.length < fn[0] || args.length > fn[1] || (t === 'interp' && args.length % 2 === 0))
          return fail(`wrong number of arguments to ${t}${t === 'interp' ? ': use interp(x, x1,y1, x2,y2, ...)' : ''}`);
        return (g) => fn[2](...args.map((a) => a(g)));
      }
      if (t === 'true') return () => 1;
      if (t === 'false') return () => 0;
      if (t === 'and' || t === 'or' || t === 'not') return fail(`use &&, || and ! instead of '${t}'`);
      names.push(t);
      return (g) => g(t);
    }
    return fail(`unexpected '${t}'`);
  };
  const binary = (min: number): F => {
    let a = unary();
    for (;;) {
      const op = BIN[toks[i]];
      if (!op || op[0] < min) return a;
      i++;
      a = op[1](a, binary(op[0] === 8 ? 8 : op[0] + 1));
    }
  };
  let depth = 0;
  const ternary = (): F => {
    if (++depth > 60) fail('nested too deeply');
    const c = binary(1);
    let out = c;
    if (toks[i] === '?') {
      i++;
      const a = ternary();
      eat(':');
      const b = ternary();
      out = (g) => (c(g) ? a(g) : b(g));
    }
    depth--;
    return out;
  };
  if (src.length > 1000) fail('longer than 1000 characters');
  const run = ternary();
  if (i < toks.length) fail(`unexpected '${toks[i]}'`);
  const out = { run, names: [...new Set(names)] };
  if (cache.size > 5000) cache.clear();
  cache.set(src, out);
  return out;
}
