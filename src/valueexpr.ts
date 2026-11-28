/**
 * Integer expressions for multi-bit outputs, C-like, evaluated with unbounded
 * integers and then truncated to the output's width (two's complement).
 *
 *   literals  12  0x1F  0b1010      names: input pins (unsigned values)
 *   unary     -x  ~x  !x
 *   binary    * / %   + -   << >>   < <= > >=   == !=   &   ^   |   &&   ||
 *   ternary   c ? a : b
 *   functions signed(x, bits) · popcount(x) · min(a, b) · max(a, b) · bit(x, i)
 * Division or remainder by zero gives 0. Comparisons and logic give 0 or 1.
 */
export type IntExpr =
  | { k: "num"; v: bigint }
  | { k: "var"; name: string }
  | { k: "un"; op: string; a: IntExpr }
  | { k: "bin"; op: string; a: IntExpr; b: IntExpr }
  | { k: "if"; c: IntExpr; a: IntExpr; b: IntExpr }
  | { k: "call"; fn: string; args: IntExpr[] };

const FUNCTIONS: Record<string, number> = { signed: 2, popcount: 1, min: 2, max: 2, bit: 2 };
const LEVELS = [["||"], ["&&"], ["|"], ["^"], ["&"], ["==", "!="], ["<", "<=", ">", ">="], ["<<", ">>"], ["+", "-"], ["*", "/", "%"]];
const SYMBOLS = ["<<", ">>", "<=", ">=", "==", "!=", "&&", "||", "+", "-", "*", "/", "%", "&", "|", "^", "~", "!", "<", ">", "?", ":", "(", ")", ","];

type Token = { t: "num" | "name" | "sym"; s: string; at: number };

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    if (/\s/.test(src[i]!)) { i++; continue; }
    const rest = src.slice(i);
    const number = /^(0x[0-9a-fA-F]+|0b[01]+|[0-9]+)/.exec(rest);
    if (number) { out.push({ t: "num", s: number[0], at: i }); i += number[0].length; continue; }
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest);
    if (name) { out.push({ t: "name", s: name[0], at: i }); i += name[0].length; continue; }
    const sym = SYMBOLS.find(s => rest.startsWith(s));
    if (!sym) throw new Error(`Unexpected character "${src[i]}" at position ${i + 1}.`);
    out.push({ t: "sym", s: sym, at: i });
    i += sym.length;
  }
  return out;
}

export function parseIntExpr(src: string, names: readonly string[]): IntExpr {
  const tokens = tokenize(src);
  if (!tokens.length) throw new Error("Expression is empty.");
  let i = 0;
  const peek = () => tokens[i];
  const where = () => (peek() ? `at position ${peek()!.at + 1}` : "at the end");
  const expect = (s: string) => { if (peek()?.s !== s) throw new Error(`Expected "${s}" ${where()}.`); i++; };
  const ternary = (): IntExpr => {
    const c = binary(0);
    if (peek()?.s !== "?") return c;
    i++;
    const a = ternary();
    expect(":");
    return { k: "if", c, a, b: ternary() };
  };
  const binary = (level: number): IntExpr => {
    if (level === LEVELS.length) return unary();
    let left = binary(level + 1);
    while (peek()?.t === "sym" && LEVELS[level]!.includes(peek()!.s)) {
      const op = tokens[i++]!.s;
      left = { k: "bin", op, a: left, b: binary(level + 1) };
    }
    return left;
  };
  const unary = (): IntExpr => {
    const t = peek();
    if (t?.t === "sym" && (t.s === "-" || t.s === "~" || t.s === "!")) { i++; return { k: "un", op: t.s, a: unary() }; }
    return primary();
  };
  const primary = (): IntExpr => {
    const t = peek();
    if (!t) throw new Error("Expression ends too early.");
    i++;
    if (t.t === "num") return { k: "num", v: BigInt(t.s) };
    if (t.t === "name") {
      if (peek()?.s === "(") {
        const arity = FUNCTIONS[t.s];
        if (arity === undefined) throw new Error(`Unknown function "${t.s}" (known: ${Object.keys(FUNCTIONS).join(", ")}).`);
        i++;
        const args: IntExpr[] = [];
        if (peek()?.s !== ")") { args.push(ternary()); while (peek()?.s === ",") { i++; args.push(ternary()); } }
        expect(")");
        if (args.length !== arity) throw new Error(`${t.s}() takes ${arity} argument${arity === 1 ? "" : "s"}.`);
        return { k: "call", fn: t.s, args };
      }
      if (!names.includes(t.s)) {
        const near = names.find(n => n.toLowerCase() === t.s.toLowerCase());
        throw new Error(`Unknown input "${t.s}" at position ${t.at + 1}${near ? ` (did you mean "${near}"?)` : ""}. Known inputs: ${names.join(", ") || "none"}.`);
      }
      return { k: "var", name: t.s };
    }
    if (t.s === "(") { const inner = ternary(); expect(")"); return inner; }
    throw new Error(`Unexpected "${t.s}" at position ${t.at + 1}.`);
  };
  const expr = ternary();
  if (i < tokens.length) throw new Error(`Unexpected "${tokens[i]!.s}" ${where()}.`);
  return expr;
}

const truth = (b: boolean) => (b ? 1n : 0n);

export function evalInt(e: IntExpr, vars: Readonly<Record<string, bigint>>): bigint {
  switch (e.k) {
    case "num": return e.v;
    case "var": return vars[e.name] ?? 0n;
    case "un": {
      const a = evalInt(e.a, vars);
      return e.op === "-" ? -a : e.op === "~" ? ~a : truth(a === 0n);
    }
    case "if": return evalInt(e.c, vars) !== 0n ? evalInt(e.a, vars) : evalInt(e.b, vars);
    case "call": {
      const [x = 0n, y = 0n] = e.args.map(a => evalInt(a, vars));
      switch (e.fn) {
        case "signed": { const bits = Number(y); if (bits < 1 || bits > 64) return x; const m = 1n << BigInt(bits); const v = ((x % m) + m) % m; return v >= m / 2n ? v - m : v; }
        case "popcount": { let n = x < 0n ? -x : x, c = 0n; while (n) { c += n & 1n; n >>= 1n; } return c; }
        case "min": return x < y ? x : y;
        case "max": return x > y ? x : y;
        default: return y < 0n ? 0n : (x >> y) & 1n;
      }
    }
    case "bin": {
      if (e.op === "&&") return truth(evalInt(e.a, vars) !== 0n && evalInt(e.b, vars) !== 0n);
      if (e.op === "||") return truth(evalInt(e.a, vars) !== 0n || evalInt(e.b, vars) !== 0n);
      const a = evalInt(e.a, vars), b = evalInt(e.b, vars);
      switch (e.op) {
        case "*": return a * b;
        case "/": return b === 0n ? 0n : a / b;
        case "%": return b === 0n ? 0n : a % b;
        case "+": return a + b;
        case "-": return a - b;
        case "<<": return b < 0n || b > 256n ? 0n : a << b;
        case ">>": return b < 0n ? a : a >> b;
        case "<": return truth(a < b);
        case "<=": return truth(a <= b);
        case ">": return truth(a > b);
        case ">=": return truth(a >= b);
        case "==": return truth(a === b);
        case "!=": return truth(a !== b);
        case "&": return a & b;
        case "^": return a ^ b;
        default: return a | b;
      }
    }
  }
}
