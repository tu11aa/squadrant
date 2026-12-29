// No failure of squadrant goes unnoticed (Patrol, part 3).
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { codeFiles, silentIn, silentPlaces } from "./silent-failures.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const silent = (src: string): number => silentPlaces("a.ts", src).length;

describe("what counts as silent", () => {
  it.each([
    ["swallows", "try { a(); } catch { }"],
    ["swallows with any comment", "try { a(); } catch { /* best-effort */ }"],
    ["names no reason", "try { a(); } catch { /* harmless: ok */ }"],
    ["only returns a fallback", "function f() { try { return a(); } catch { return null; } }"],
    ["uses the error only to decide", "try { a(); } catch (e) { if (e.code === 'ENOENT') b(); }"],
    ["the same under another name", "try { a(); } catch (e) { const code = e.code; if (code === 'ENOENT') b(); }"],
    ["answers a comparison", "const f = () => { try { return a(); } catch (e) { return e.code === 'EPERM'; } };"],
    ["a promise that swallows", "a().catch(() => {});"],
    ["a promise with a fallback", "a().catch(() => undefined);"],
    ["the second argument of then", "a().then(b, () => false);"],
    ["a named handler that does nothing", "const noop = () => {}; a().catch(noop);"],
    ["a handler that a function makes, and that does nothing", "const quiet = (res) => (e) => { res.destroy(); }; a().catch(quiet(res));"],
    ["the reason ends with the comment", "function f() { try { a(); } catch { /* harmless: ok */ return null; } }"],
    ["the reason is only code", "function f() { try { a(); } catch { // harmless:\nreturn some.other.thing(); } }"],
    ["the line above is code with a reason of its own", "try { a(); } catch { /* harmless: one two three */ }\ntry { b(); } catch { }"],
    ["only a promise inside it gives a reason", "try { a(); } catch { b().catch(() => { /* harmless: one two three */ }); }"],
    ["only a handler inside it tells, of its own error", "try { a(); } catch { try { b(); } catch (e) { log(e); } }"],
    ["only a promise inside it tells, of its own error", "try { a(); } catch { b().catch((e) => log(e)); }"],
    ["a handler inside it has the same name for its own error", "try { a(); } catch (e) { try { b(); } catch (e) { log(e); } }"],
    ["the same with a promise", "try { a(); } catch (e) { b().catch((e) => log(e)); }"],
    ["the same with a part of the error", "try { a(); } catch ({ message }) { try { b(); } catch ({ message }) { log(message); } }"],
    ["a function inside it uses the name for something else", "try { a(); } catch (e) { list.forEach((e) => use(e)); }"],
    ["a block inside it uses the name for something else", "try { a(); } catch (e) { { const e = 1; use(e); } }"],
    ["only a property has its name", "try { a(); } catch (e) { use({ e: 1 }, x.e); }"],
    ["a handler inside it only decides by it", "try { a(); } catch (e) { try { b(); } catch { /* harmless: one two three */ if (e.code) c(); } }"],
    ["the marker belongs to the place before", "try { a(); } catch { /* harmless: one two three */ }\nb();\ntry { a(); } catch { }"],
    ["only a handler inside it gives a reason", "try { a(); } catch { try { b(); } catch { /* harmless: one two three */ } }"],
    ["a good answer over HTTP", "try { a(); } catch { res.writeHead(200); }"],
  ])("%s", (_, src) => expect(silent(src)).toBe(1));

  it.each([
    ["throws", "try { a(); } catch { throw new Error('x'); }"],
    ["passes it on", "try { a(); } catch (e) { b(e); }"],
    ["returns a part of it", "function f() { try { a(); } catch (e) { const m = e.message; return { m }; } }"],
    ["decides and passes it on", "try { a(); } catch (e) { if (e.code !== 'ENOENT') log(e); }"],
    ["reports it", "try { a(); } catch { reportFault({ area: 'config', what: 'x' }); }"],
    ["says it in words", "try { a(); } catch { console.warn('a failed'); }"],
    ["answers with an error", "try { a(); } catch { res.writeHead(404).end(); }"],
    ["a promise that rejects", "a().catch(reject);"],
    ["a promise that rejects another one", "new Promise((ok, no) => { a().then(ok, no); });"],
    ["a named handler that logs", "const lost = (e) => log(e); a().catch(lost);"],
    ["a handler that a function makes, and that logs", "const lost = (what) => (e) => log(what, e); a().catch(lost('x'));"],
    ["a handler inside it tells of the outer error", "try { a(); } catch (e) { try { b(); } catch { log(e); } }"],
    ["a promise inside it tells of the outer error", "try { a(); } catch (e) { b().catch(() => log(e)); }"],
    ["a function inside it passes it on", "try { a(); } catch (e) { setTimeout(() => use(e), 1); }"],
    ["uses it, and the same name elsewhere", "try { a(); } catch (e) { list.forEach((e) => use(e)); use(e); }"],
    ["throws after a handler inside it", "try { a(); } catch (e) { try { b(); } catch { /* harmless: one two three */ } throw e; }"],
    ["says inside why it is harmless", "try { a(); } catch { /* harmless: the file may be missing */ }"],
    ["says it on the line above", "// harmless: the client has gone\na().catch(() => {});"],
    ["says it in a comment of several lines above", "// harmless: the client has gone,\n// so nobody waits for this\na().catch(() => {});"],
    ["says it where a named handler is handed over", "const end = () => stop(); a().then(end, /* harmless: both mean that it ended */ end);"],
    ["says it inside an expression", "a().catch(() => /* harmless: no answer means no */ false);"],
  ])("is not silent: %s", (_, src) => expect(silent(src)).toBe(0));
});

describe("the code of squadrant", () => {
  it("is looked at: every package and the module inside Claude", () => {
    const files = codeFiles(root);
    for (const d of ["shared", "patrol", "core", "agents", "workspaces", "web", "cli", "workspace-catalog"]) expect(files.some((f) => f.startsWith(`packages/${d}/src/`)), d).toBe(true);
    expect(files.some((f) => f.startsWith("plugin/hooks/"))).toBe(true);
  });

  it("has no failure that goes unnoticed", () => {
    const places = silentIn(root).map((p) => `${p.file}:${p.line}  ${p.text}`);
    expect(places, [
      `${places.length} place(s) hide a failure. Either report it (reportFault from @squadrant/shared, or a log line that says it failed),`,
      "or say in a comment inside the handler why it is right to say nothing: // harmless: <the reason>",
    ].join("\n")).toEqual([]);
  }, 60_000);
});
