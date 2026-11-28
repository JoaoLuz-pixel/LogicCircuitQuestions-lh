/**
 * Boolean expressions the teacher uses to state what each output must compute.
 *
 * Accepted notation (case-insensitive keywords, any whitespace):
 *   NOT  : not x · !x · ~x · ¬x · x'
 *   AND  : x and y · x & y · x && y · x * y · x · y · x ∧ y
 *   NAND : x nand y
 *   XOR  : x xor y · x ^ y · x ⊕ y
 *   XNOR : x xnor y
 *   OR   : x or y · x | y · x || y · x + y · x ∨ y
 *   NOR  : x nor y
 *   constants 0 1 true false, parentheses.
 * Precedence, tightest first: NOT, AND/NAND, XOR/XNOR, OR/NOR. Binary operators are
 * left-associative. Names are input pin names; implicit AND (juxtaposition) is not
 * supported because pin names can be longer than one letter.
 */
export type Expr =
  | { kind: "const"; value: boolean }
  | { kind: "var"; name: string }
  | { kind: "not"; operand: Expr }
  | { kind: "binary"; op: BinaryOp; left: Expr; right: Expr };
export type BinaryOp = "and" | "nand" | "or" | "nor" | "xor" | "xnor";

export const RESERVED_WORDS = new Set(["and", "or", "not", "xor", "nand", "nor", "xnor", "true", "false"]);

type Token = { type: "name" | "const" | "op" | "lparen" | "rparen" | "postnot"; text: string; at: number };

const symbolOps: Array<[string, string]> = [
  ["&&", "and"], ["||", "or"], ["&", "and"], ["*", "and"], ["·", "and"], ["∧", "and"],
  ["|", "or"], ["+", "or"], ["∨", "or"], ["^", "xor"], ["⊕", "xor"],
  ["!", "not"], ["~", "not"], ["¬", "not"],
];

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === "(") { tokens.push({ type: "lparen", text: ch, at: i++ }); continue; }
    if (ch === ")") { tokens.push({ type: "rparen", text: ch, at: i++ }); continue; }
    if (ch === "'" || ch === "’") { tokens.push({ type: "postnot", text: ch, at: i++ }); continue; }
    const symbol = symbolOps.find(([text]) => source.startsWith(text, i));
    if (symbol) { tokens.push({ type: "op", text: symbol[1], at: i }); i += symbol[0].length; continue; }
    const word = /^[A-Za-z_][A-Za-z0-9_]*|^[0-9]+/.exec(source.slice(i));
    if (!word) throw new Error(`Unexpected character "${ch}" at position ${i + 1}.`);
    const text = word[0];
    const lower = text.toLowerCase();
    if (text === "0" || text === "1" || lower === "true" || lower === "false") tokens.push({ type: "const", text: lower === "true" || text === "1" ? "1" : "0", at: i });
    else if (/^[0-9]/.test(text)) throw new Error(`Only 0 and 1 are constants; found "${text}" at position ${i + 1}.`);
    else if (RESERVED_WORDS.has(lower)) tokens.push({ type: "op", text: lower, at: i });
    else tokens.push({ type: "name", text, at: i });
    i += text.length;
  }
  return tokens;
}

/** Parse an expression; every name must be one of `names` (exact case). */
export function parseExpression(source: string, names: readonly string[]): Expr {
  const tokens = tokenize(source);
  if (tokens.length === 0) throw new Error("Expression is empty.");
  const known = new Set(names);
  let index = 0;
  const peek = () => tokens[index];
  const where = () => { const t = peek(); return t ? `at position ${t.at + 1}` : "at the end"; };

  const levels: BinaryOp[][] = [["or", "nor"], ["xor", "xnor"], ["and", "nand"]];
  const binary = (level: number): Expr => {
    if (level === levels.length) return unary();
    let left = binary(level + 1);
    for (;;) {
      const t = peek();
      if (!t || t.type !== "op" || !(levels[level] as string[]).includes(t.text)) return left;
      index++;
      left = { kind: "binary", op: t.text as BinaryOp, left, right: binary(level + 1) };
    }
  };
  const unary = (): Expr => {
    const t = peek();
    if (t?.type === "op" && t.text === "not") { index++; return { kind: "not", operand: unary() }; }
    let node = primary();
    while (peek()?.type === "postnot") { index++; node = { kind: "not", operand: node }; }
    return node;
  };
  const primary = (): Expr => {
    const t = peek();
    if (!t) throw new Error("Expression ends too early.");
    index++;
    if (t.type === "const") return { kind: "const", value: t.text === "1" };
    if (t.type === "name") {
      if (!known.has(t.text)) {
        const near = names.find(name => name.toLowerCase() === t.text.toLowerCase());
        throw new Error(`Unknown input "${t.text}" at position ${t.at + 1}${near ? ` (did you mean "${near}"?)` : ""}. Known inputs: ${names.join(", ") || "none"}.`);
      }
      return { kind: "var", name: t.text };
    }
    if (t.type === "lparen") {
      const inner = binary(0);
      if (peek()?.type !== "rparen") throw new Error(`Expected ")" ${where()}.`);
      index++;
      return inner;
    }
    throw new Error(`Unexpected "${t.text}" at position ${t.at + 1}.`);
  };

  const expr = binary(0);
  if (index < tokens.length) throw new Error(`Unexpected "${tokens[index]!.text}" ${where()}.`);
  return expr;
}

export function evaluate(expr: Expr, values: Readonly<Record<string, boolean>>): boolean {
  switch (expr.kind) {
    case "const": return expr.value;
    case "var": return values[expr.name] === true;
    case "not": return !evaluate(expr.operand, values);
    case "binary": {
      const a = evaluate(expr.left, values), b = evaluate(expr.right, values);
      switch (expr.op) {
        case "and": return a && b;
        case "nand": return !(a && b);
        case "or": return a || b;
        case "nor": return !(a || b);
        case "xor": return a !== b;
        case "xnor": return a === b;
      }
    }
  }
}
