// Finds the places where a failure goes unnoticed: a handler that neither passes the error on, nor says that something
// failed, nor says in a comment why that is harmless. silent-failures.test.ts runs it over the code of squadrant.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/** A block comment, or lines of `//` that follow each other. */
const COMMENT = /\/\*[\s\S]*?\*\/|\/\/.*(?:\n\s*\/\/.*)*/g;
/** `harmless:` and a reason of at least three words, inside one comment. */
const harmless = (text: string): boolean => (text.match(COMMENT) ?? []).some((c) => (/\bharmless:([\s\S]*)/.exec(c)?.[1].replace(/\*\/$/, "").match(/[^\s/*]*\w[^\s/*]*/g) ?? []).length >= 3);
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*)/;
/** A call that tells a person, a log or Patrol. */
const TELLS = /(?:^|\.)(?:reportFault|report[A-Z]\w*|log[A-Z]?\w*|warn|error|info|reject)$|\bstderr\.write$/;
/** An answer over HTTP. It tells the caller when its status says so. */
const ANSWERS = /(?:^|\.)(?:writeHead|writeJson|send[A-Z]?\w*|\w+Error)$/;

export interface SilentPlace { file: string; line: number; text: string }

type Handler = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration;
const isHandler = (n: ts.Node): n is Handler => ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n);

/** What `.catch(…)` or the second place of `.then(…)` is given. */
function handedTo(n: ts.Node): ts.Expression | undefined {
  if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression)) return undefined;
  const name = n.expression.name.text;
  return name === "catch" && n.arguments.length === 1 ? n.arguments[0] : name === "then" && n.arguments.length === 2 ? n.arguments[1] : undefined;
}

export function silentPlaces(file: string, src: string): SilentPlace[] {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : undefined);
  const lines = src.split("\n");
  const functions = new Map<string, Handler>();
  const names = (n: ts.Node): void => {
    if (ts.isFunctionDeclaration(n) && n.name) functions.set(n.name.text, n);
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && isHandler(n.initializer)) functions.set(n.name.text, n.initializer);
    ts.forEachChild(n, names);
  };
  names(sf);

  /** The body of a handler written at this node, and the name of its error. */
  const handlerAt = (n: ts.Node): { body: ts.Node; param?: ts.Node } | undefined => {
    if (ts.isCatchClause(n)) return { body: n.block, param: n.variableDeclaration?.name };
    const h = handedTo(n);
    return h && isHandler(h) && h.body ? { body: h.body, param: h.parameters[0]?.name } : undefined;
  };

  /** The text of a handler without the handlers inside it: their reason is not its own. */
  const ownText = (n: ts.Node): string => {
    let text = "", at = n.pos;
    const cut = (c: ts.Node): void => {
      const inner = handlerAt(c)?.body;
      if (!inner) return ts.forEachChild(c, cut);
      text += src.slice(at, inner.pos);
      at = inner.end;
    };
    ts.forEachChild(n, cut);
    return text + src.slice(at, n.end);
  };

  /** In a comment inside the node, or in the comment that ends on the line above it. */
  const saysHarmless = (n: ts.Node, start: number): boolean => {
    if (harmless(ownText(n))) return true;
    const at = sf.getLineAndCharacterOfPosition(start).line;
    let from = at;
    while (from > 0 && COMMENT_LINE.test(lines[from - 1])) from--;
    return harmless(lines.slice(from, at).join("\n"));
  };

  /** Does the handler tell anybody? */
  const tells = (body: ts.Node, param: ts.Node | undefined): boolean => {
    const caught = new Set<string>();
    const bind = (n: ts.Node | undefined): void => {
      if (!n) return;
      if (ts.isIdentifier(n)) caught.add(n.text);
      else if (ts.isObjectBindingPattern(n) || ts.isArrayBindingPattern(n)) n.elements.forEach((e) => ts.isBindingElement(e) && bind(e.name));
    };
    bind(param);
    let told = false;
    /** `asks`: inside a condition or a comparison, where the error only decides. */
    const visit = (n: ts.Node, asks: boolean): void => {
      if (told) return;
      // A handler inside this one tells of its own error, not of this one, unless it names it.
      const inner = handlerAt(n);
      if (inner) {
        const own = inner.param ? inner.param.getText(sf) : "";
        ts.forEachChild(n, (c) => { if (c !== inner.body && !isHandler(c)) visit(c, asks); });
        if (!told && !caught.has(own) && mentions(inner.body, caught)) told = true;
        return;
      }
      if (ts.isThrowStatement(n)) { told = true; return; }
      if (ts.isIdentifier(n) && caught.has(n.text) && !asks && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) { told = true; return; }
      if (ts.isCallExpression(n)) {
        const callee = n.expression.getText(sf).replace(/\?/g, "");
        if (TELLS.test(callee) || (ANSWERS.test(callee) && /\b[45]\d\d\b/.test(n.arguments.map((a) => a.getText(sf)).join()))) { told = true; return; }
      }
      // Another name for the error, or for a part of it.
      if (ts.isVariableDeclaration(n) && n.initializer && mentions(n.initializer, caught)) { bind(n.name); return; }
      if (ts.isIfStatement(n) || ts.isWhileStatement(n)) { visit(n.expression, true); ts.forEachChild(n, (c) => { if (c !== n.expression) visit(c, asks); }); return; }
      if (ts.isConditionalExpression(n)) { visit(n.condition, true); visit(n.whenTrue, asks); visit(n.whenFalse, asks); return; }
      if (ts.isSwitchStatement(n)) { visit(n.expression, true); visit(n.caseBlock, asks); return; }
      const compares = ts.isBinaryExpression(n) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.InstanceOfKeyword].includes(n.operatorToken.kind);
      ts.forEachChild(n, (c) => visit(c, asks || compares));
    };
    // With an arrow function whose body is an expression, the body itself is what is looked at.
    visit(body, false);
    return told;
  };
  const mentions = (n: ts.Node, caught: Set<string>): boolean => (ts.isIdentifier(n) && caught.has(n.text)) || (ts.forEachChild(n, (c) => mentions(c, caught) || undefined) ?? false);

  /** The second parameter of the function that a `new Promise` runs, whatever it is called. */
  const rejects = (h: ts.Node): boolean => {
    for (let p: ts.Node | undefined = h.parent; p; p = p.parent) if (isHandler(p) && p.parameters[1]?.name.getText(sf) === h.getText(sf)) return ts.isNewExpression(p.parent) && p.parent.expression.getText(sf) === "Promise";
    return false;
  };

  const found: SilentPlace[] = [];
  /** `named`: where a handler that is written elsewhere is handed over; its reason may stand there. */
  const check = (body: ts.Node, param: ts.Node | undefined, start: number, named?: ts.Node): void => {
    if (tells(body, param) || saysHarmless(body, start) || (named && saysHarmless(named, start))) return;
    const line = sf.getLineAndCharacterOfPosition(start).line;
    found.push({ file, line: line + 1, text: lines[line].trim() });
  };
  const walk = (n: ts.Node): void => {
    if (ts.isCatchClause(n)) check(n.block, n.variableDeclaration?.name, n.getStart(sf));
    else if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const h = handedTo(n);
      if (h) {
        const named = ts.isCallExpression(h) ? h.expression : h;
        const written = isHandler(h) ? h : ts.isIdentifier(named) ? functions.get(named.text) : undefined;
        // `.catch(broke(res))`: the handler is what the function gives back.
        const fn = ts.isCallExpression(h) && written?.body && isHandler(written.body) ? written.body : written;
        const start = n.expression.name.getStart(sf);
        // A function from elsewhere is handed the error; what it does with it is seen where it is written.
        if (fn?.body) check(fn.body, fn.parameters[0]?.name, start, h);
        else if (!TELLS.test(h.getText(sf)) && !rejects(h)) check(h, undefined, start);
      }
    }
    ts.forEachChild(n, walk);
  };
  walk(sf);
  return found;
}

const CODE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;
const NOT_OURS = /(?:^|\/)(?:node_modules|dist|__tests__|tests?|fixtures)(?:\/|$)|\.test\.|\.d\.ts$/;

/** The files that are checked: the packages, and the module that runs inside Claude. */
export function codeFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (NOT_OURS.test(relative(root, path))) continue;
      if (e.isDirectory()) walk(path);
      else if (CODE.test(e.name)) out.push(relative(root, path));
    }
  };
  for (const d of ["packages", "plugin/hooks"]) walk(join(root, d));
  return out.sort();
}

export const silentIn = (root: string): SilentPlace[] => codeFiles(root).flatMap((f) => silentPlaces(f, readFileSync(join(root, f), "utf-8")));
