/**
 * Plusieurs sessions d'un même agent : chacune ses onglets.
 * 1. Registre du démon (server/sessions.ts) : quelles sessions sont ouvertes.
 * 2. Démon : chaque appel transmis à l'extension porte sa session et les autres sessions ouvertes, verbes compris.
 * 3. Extension (bg/sessions.js, bg/tabs.js) : service worker chargé comme dans extension-load, avec des onglets et
 *    des groupes en mémoire.
 * Lancer avec : node test/sessions.ts
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import vm from "node:vm";
import { QUIET_MS, RECONNECT_GRACE_MS, createSessions } from "../server/sessions.ts";
import { fakeExtension, sleep, startDaemon, stopDaemon, testEnv, until } from "./harness.ts";

// --- 1. Registre ------------------------------------------------------------------------------------------
{
  let t = 1_000_000;
  const s = createSessions(() => t);
  const end = s.follow("a");
  s.seen("a");
  s.seen("ancien");
  assert.deepStrictEqual(s.others("b"), ["a", "ancien"]);
  assert.deepStrictEqual(s.others("a"), ["ancien"], "jamais soi-même");
  t += QUIET_MS;
  assert.deepStrictEqual(s.others("b"), ["a"], "flux ouvert : ouverte même silencieuse ; sans flux, le silence la termine");
  end();
  assert.deepStrictEqual(s.others("b"), ["a"], "le temps que le shim reprenne son flux");
  t += RECONNECT_GRACE_MS;
  assert.deepStrictEqual(s.others("b"), [], "flux coupé : terminée");
  s.seen("a");
  assert.deepStrictEqual(s.others("b"), ["a"], "un appel la montre de nouveau ouverte");
  const un = s.follow("c");
  const deux = s.follow("c");
  un();
  un();
  t += RECONNECT_GRACE_MS * 2;
  assert.ok(s.others("b").includes("c"), "un second flux la garde ouverte, une fin répétée ne compte qu'une fois");
  deux();
}

// --- 2. Démon ---------------------------------------------------------------------------------------------
const t = await testEnv("sessions");
const daemon = await startDaemon(t);
try {
  const ext = fakeExtension(t.port, "chrome-extension://abcdefghijklmnopabcdefghijklmnop");
  await ext.opened;
  const headers = { "x-abc-token": t.token(), "content-type": "application/json" };
  const call = async (session: string | undefined, tool: string, args: Record<string, unknown> = {}) => {
    const res = await fetch(`${t.base}/call`, { method: "POST", headers, body: JSON.stringify({ agent: "claude-code", tool, args, session }) });
    assert.strictEqual(res.status, 200);
    return ext.messages.filter((m) => m.tool).at(-1) as { tool: string; session?: string; liveSessions?: string[] };
  };
  const follow = (session: string) => new Promise<() => void>((resolve, reject) => {
    const req = request(`${t.base}/events?session=${session}`, { headers }, (res) => {
      res.resume();
      res.on("error", () => {});
      resolve(() => req.destroy());
    });
    req.on("error", reject);
    req.end();
  });
  const stopA = await follow("sess-a");
  const b = await call("sess-b", "tabs_context");
  assert.strictEqual(b.session, "sess-b");
  assert.deepStrictEqual(b.liveSessions, ["sess-a"], "l'autre session ouverte est annoncée à l'extension");
  assert.deepStrictEqual((await call("sess-a", "tabs_context")).liveSessions, ["sess-b"], "dans les deux sens");
  const script = await call("sess-b", "search", { query: "essai" });
  assert.strictEqual(script.tool, "browser_script");
  assert.strictEqual(script.session, "sess-b", "un verbe travaille dans la session qui l'appelle");
  const none = await call(undefined, "tabs_context");
  assert.ok(!("session" in none) && !("liveSessions" in none), "sans session : comme avant");
  stopA();
  await sleep(200);
  assert.ok((await call("sess-b", "tabs_context")).liveSessions?.includes("sess-a"), "coupure brève : encore ouverte");
  ext.ws.close();
  await until(() => ext.closed !== null, 3000, "fausse extension fermée");
} finally {
  if (!(await stopDaemon(t))) daemon.kill();
  t.cleanup();
}

// --- 3. Extension -----------------------------------------------------------------------------------------
const EXT = join(import.meta.dirname, "..", "extension");
type Tab = { id: number; groupId: number; windowId: number; url: string; title: string; active: boolean; incognito: boolean; pinned: boolean; audible: boolean; lastAccessed: number };
type Group = { id: number; title: string; color: string; windowId: number };
const tabs = new Map<number, Tab>();
const groups = new Map<number, Group>();
const store: Record<string, Record<string, unknown>> = { session: {}, local: {} };
let nextTab = 100;
let nextGroup = 1;

/** Un groupe vidé de son dernier onglet disparaît, comme dans Chrome. */
const sweep = () => {
  for (const id of groups.keys()) if (![...tabs.values()].some((x) => x.groupId === id)) groups.delete(id);
};
const area = (name: string) => ({
  get: async (keys: string | string[]) => Object.fromEntries([keys].flat().filter((k) => k in store[name]).map((k) => [k, structuredClone(store[name][k])])),
  set: async (o: Record<string, unknown>) => void Object.assign(store[name], structuredClone(o)),
  onChanged: { addListener() {} },
});
const known: Record<string, unknown> = {
  storage: { session: area("session"), local: area("local"), onChanged: { addListener() {} } },
  tabs: {
    get: async (id: number) => {
      const x = tabs.get(id);
      if (!x) throw new Error("No tab");
      return { ...x };
    },
    query: async (q: { groupId?: number }) => [...tabs.values()].filter((x) => q.groupId === undefined || x.groupId === q.groupId).map((x) => ({ ...x })),
    create: async (o: { url: string }) => {
      const id = nextTab++;
      tabs.set(id, { id, groupId: -1, windowId: 1, url: o.url, title: `page ${id}`, active: false, incognito: false, pinned: false, audible: false, lastAccessed: 1 });
      return { ...tabs.get(id)! };
    },
    update: async (id: number) => ({ ...tabs.get(id)! }),
    group: async ({ groupId, tabIds }: { groupId?: number; tabIds: number[] }) => {
      const id = groupId ?? nextGroup++;
      if (!groups.has(id)) groups.set(id, { id, title: "", color: "grey", windowId: 1 });
      for (const x of tabIds) tabs.get(x)!.groupId = id;
      sweep();
      return id;
    },
    remove: async (ids: number | number[]) => {
      for (const id of [ids].flat()) tabs.delete(id);
      sweep();
    },
  },
  tabGroups: {
    get: async (id: number) => {
      if (!groups.has(id)) throw new Error("No group");
      return { ...groups.get(id)! };
    },
    query: async () => [...groups.values()].map((g) => ({ ...g })),
    update: async (id: number, o: Partial<Group>) => Object.assign(groups.get(id)!, o),
  },
  windows: { getAll: async () => [{ id: 1, incognito: false }], get: async () => ({ id: 1, state: "normal", focused: true }), update: async () => ({}) },
};
/** Faux `chrome` : ce qui est décrit ci-dessus, et pour le reste des fonctions qui ne font rien. */
function fake(path: string[], real: unknown): unknown {
  return new Proxy(typeof real === "function" ? (real as () => unknown) : () => Promise.resolve({}), {
    get(_t, prop) {
      if (prop === "then" || typeof prop === "symbol") return undefined;
      if (prop === "addListener") return () => {};
      if (prop === "id" && path.join(".") === "runtime") return "abcdefghijklmnopabcdefghijklmnop";
      return fake([...path, prop], (real as Record<string, unknown> | undefined)?.[prop]);
    },
    apply: (target, _self, args) => (target as (...a: unknown[]) => unknown)(...args),
  });
}
/** Service worker neuf sur les mêmes onglets. Rechargée, l'extension perd storage.session ; réveillée, elle le garde. */
function worker(): (code: string) => Promise<unknown> {
  const ctx: Record<string, unknown> = {
    chrome: fake([], known), console, URL, TextEncoder, TextDecoder, crypto: globalThis.crypto, atob, btoa, structuredClone,
    WebSocket: class { static OPEN = 1; readyState = 0; send() {} close() {} },
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, Math.min(ms ?? 0, 5)).unref(),
    clearTimeout, setInterval: () => 0, clearInterval: () => {},
    fetch: () => Promise.reject(new Error("pas de réseau")), navigator: { userAgent: "test" }, addEventListener: () => {},
  };
  ctx.self = ctx;
  ctx.globalThis = ctx;
  ctx.importScripts = (...files: string[]) => {
    for (const f of files) vm.runInContext(readFileSync(join(EXT, f), "utf8"), ctx as vm.Context, { filename: f });
  };
  vm.createContext(ctx);
  vm.runInContext(readFileSync(join(EXT, "background.js"), "utf8"), ctx as vm.Context, { filename: "background.js" });
  // Le debugger et les réglages n'ont pas d'importance ici.
  vm.runInContext("ensureAttached = async () => {}; foregroundTabs = async () => false;", ctx as vm.Context);
  return (code) => vm.runInContext(code, ctx as vm.Context) as Promise<unknown>;
}
let sw = worker();
type Result = { isError?: true; content: { text: string }[] };
/** Appel de l'extension par une session ; `live` : les autres sessions ouvertes (ce qu'annonce le démon). */
async function tool(session: string, live: string[], name: string, args: Record<string, unknown> = {}, agent = "claude-code"): Promise<{ text: string; error: boolean }> {
  const msg = session ? { session, liveSessions: live } : {};
  const r = (await sw(`runTool(${JSON.stringify(agent)}, ${JSON.stringify(name)}, ${JSON.stringify(args)}, { who: callerOf(${JSON.stringify(msg)}) })`)) as Result;
  return { text: r.content.map((c) => c.text).join("\n"), error: r.isError === true };
}
const create = async (session: string, live: string[], args: Record<string, unknown> = {}, agent?: string) => {
  const r = await tool(session, live, "tabs_create", args, agent);
  assert.ok(!r.error, r.text);
  return Number(/tabId (\d+)/.exec(r.text)![1]);
};
const titleOf = (tabId: number) => groups.get(tabs.get(tabId)!.groupId)?.title;

// Deux sessions ouvertes : deux groupes, chacune ne voit et ne touche que le sien.
const a1 = await create("A", ["B"]);
const b1 = await create("B", ["A"]);
const a2 = await create("A", ["B"]);
assert.strictEqual(titleOf(a1), "claude-code");
assert.strictEqual(titleOf(a2), "claude-code", "même session, même groupe");
assert.strictEqual(titleOf(b1), "claude-code · session 2");
const vuB = await tool("B", ["A"], "tabs_context");
assert.ok(vuB.text.includes(`tabId ${b1}`) && !vuB.text.includes(`tabId ${a1}`), vuB.text);
assert.match(vuB.text, /2 autre\(s\) onglet\(s\) à d'autres sessions ouvertes/);
assert.ok(!vuB.text.includes("[session 2]"), "le numéro de session n'est pas donné pour une étiquette");
for (const name of ["tabs_close", "javascript", "get_page_text", "navigate"]) {
  const r = await tool("B", ["A"], name, { tabId: a1, url: "https://exemple.fr", code: "1" });
  assert.ok(r.error && r.text.includes("autre session ouverte"), `${name} refusé : ${r.text}`);
}
assert.ok(tabs.has(a1), "l'onglet de l'autre session est intact");

// Nettoyage : jamais les onglets d'une autre session ouverte, même demandé largement.
await tool("B", ["A"], "tabs_cleanup", { olderThanMinutes: 0, endedSessions: true, keepActive: false });
assert.ok(tabs.has(a1) && tabs.has(a2) && !tabs.has(b1), "seuls les siens sont fermés");

// Sous-agents : l'étiquette reste la leur, même prise par une autre session.
const la = await create("A", ["B"], { label: "prix" });
const lb = await create("B", ["A"], { label: "prix" });
assert.strictEqual(titleOf(la), "claude-code · prix");
assert.strictEqual(titleOf(lb), "claude-code · prix 2");
const vuPrix = await tool("B", ["A"], "tabs_context", { label: "prix" });
assert.ok(vuPrix.text.includes(`tabId ${lb}`) && !vuPrix.text.includes(`tabId ${la}`), vuPrix.text);
assert.ok((await tool("A", ["B"], "tabs_context")).text.includes(`tabId ${la} [prix]`), "la session voit ses sous-agents");

// Le service worker s'endort et se réveille : rien n'est oublié.
sw = worker();
assert.ok((await tool("B", ["A"], "tabs_close", { tabId: a1 })).error, "propriété gardée au réveil");

// Session A terminée : ses onglets sont listés à part, une nouvelle session ne les mélange pas aux siens, puis les reprend.
const c1 = await create("C", ["B"]);
assert.notStrictEqual(titleOf(c1), titleOf(a1), "pas versé dans le groupe laissé par A");
const vuC = await tool("C", ["B"], "tabs_context");
assert.ok(vuC.text.indexOf("session terminée") > 0 && vuC.text.indexOf(`tabId ${a1}`) > vuC.text.indexOf("session terminée"), vuC.text);
await tool("C", ["B"], "tabs_cleanup", { olderThanMinutes: 0, keepActive: false });
assert.ok(tabs.has(a1) && !tabs.has(c1), "nettoyage : pas ceux d'une session terminée sans le demander");
assert.ok(!(await tool("C", ["B"], "tabs_close", { tabId: a2 })).error, "fermer un onglet libre est permis");
assert.ok((await tool("D", ["B", "C"], "tabs_context")).text.includes(`tabId ${a1}`), "le fermer ne reprend pas le groupe");
await tool("C", ["B"], "javascript", { tabId: a1, code: "1" });
assert.ok((await tool("C", ["B"], "tabs_context")).text.split("session terminée")[0].includes(`tabId ${a1}`), "agir dessus reprend le groupe");
assert.ok((await tool("D", ["B", "C"], "tabs_close", { tabId: a1 })).error, "il est alors à C");

// Extension rechargée : propriétaires oubliés, chacun retrouve ses onglets en agissant dessus.
store.session = {};
sw = worker();
await tool("B", ["C"], "javascript", { tabId: lb, code: "1" });
assert.ok((await tool("C", ["B"], "tabs_close", { tabId: lb })).error, "repris par B");

// Sans session (surveillance du démon, MCP HTTP, ancien shim) : comme avant, et un autre agent reste à part.
assert.ok((await tool("", [], "tabs_context")).text.includes(`tabId ${lb}`), "tous les onglets de l'agent");
const m1 = await create("M", ["B", "C"], {}, "muse-code");
assert.strictEqual(titleOf(m1), "muse-code");
assert.match((await tool("B", ["C", "M"], "javascript", { tabId: m1, code: "1" })).text, /n'appartient pas au groupe de l'agent/);

console.log("sessions : OK (registre, annonce par le démon, groupes séparés, refus, sous-agents, reprise, rechargement)");
process.exit(0);
