/**
 * Test end-to-end du SDK des scripts (browser_script / skill) en vrai navigateur, sur une page example.com
 * dont on remplace le contenu par une maquette :
 * 1. click("libellé") et fill("libellé", valeur) visent par libellé (target), sans find préalable ;
 * 2. pageFetch() envoie la requête depuis l'onglet (cookies : credentials "include"), type le corps JSON,
 *    retire le préfixe anti-XSSI )]}' et rend { status, ok, json } ;
 * 3. un libellé ambigu fait échouer le script sans rien cliquer (jamais de choix au hasard) ;
 * 4. get_page_text relu à l'identique est signalé (sans bloquer la lecture).
 *
 * Lancer avec : node test/e2e-sdk-sandbox.ts (extension + démon actifs ; réseau requis pour example.com)
 */
import assert from "node:assert";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const client = new Client({ name: "e2e-sdk-sandbox-test", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: ["server/mcp.ts"] }));

type Res = { isError?: true; content: { type: string; text?: string }[] };
const all = (res: unknown) => (res as Res).content.map((b) => b.text ?? "").join("\n");
const textOf = (res: unknown): string => {
  assert.strictEqual((res as Res).isError, undefined, `outil sans erreur : ${all(res).slice(0, 600)}`);
  return all(res);
};
const errorOf = (res: unknown): string => {
  assert.strictEqual((res as Res).isError, true, `erreur attendue, reçu : ${all(res).slice(0, 300)}`);
  return all(res);
};

console.log("=== Démarrage des tests E2E du SDK des scripts ===");
const created: number[] = [];
try {
  const createRes = await client.callTool({ name: "tabs_create", arguments: { url: "https://example.com" } });
  const tabId = Number(textOf(createRes).match(/tabId\s+(\d+)/)?.[1]);
  assert.ok(tabId, "tabId extrait");
  created.push(tabId);
  const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: { tabId, ...args } });
  const script = (code: string) => client.callTool({ name: "browser_script", arguments: { tabId, code } });
  /** Maquette de page : un bouton, un champ, et un fetch qui répond comme une API Google (préfixe anti-XSSI). */
  const fixture = async (html: string) => {
    textOf(await call("javascript", {
      code: `(() => {
        document.body.innerHTML = ${JSON.stringify(html)};
        window.__clicked = [];
        window.__fetchCall = null;
        window.fetch = async (url, init) => {
          window.__fetchCall = { url: String(url), init };
          return new Response(")]}'\\n{\\"items\\":[1,2]}", { status: 200 });
        };
        document.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => window.__clicked.push(b.textContent.trim())));
        return "ok";
      })()`,
    }));
  };
  /** Contenu entre les balises <page_content> (les sorties issues de la page sont encapsulées comme non fiables). */
  const inner = (t: string) => (/<page_content[^>]*>\n?([\s\S]*?)\n?<\/page_content>/.exec(t)?.[1] ?? t).trim();
  const state = async () => inner(textOf(await call("javascript", { code: `JSON.stringify({ clicked: window.__clicked, to: (document.getElementById("to") || {}).value ?? null, call: window.__fetchCall && { url: window.__fetchCall.url, method: window.__fetchCall.init.method, credentials: window.__fetchCall.init.credentials, contentType: (window.__fetchCall.init.headers || {})["Content-Type"] ?? null, body: window.__fetchCall.init.body } })` })));

  console.log("\n1. click et fill par libellé, pageFetch avec session...");
  await fixture('<input id="to" aria-label="Destinataire" type="text"><button type="button">Envoyer</button>');
  const ran = textOf(await script(`
    await click("Envoyer");
    await fill("Destinataire", "a@b.fr");
    const r = await pageFetch("/api/items", { method: "POST", body: { page: 1 } });
    return { json: r.json, status: r.status, ok: r.ok };
  `));
  console.log(ran);
  assert.ok(/"items": \[\s*1,\s*2\s*\]/.test(ran), "json parsé après retrait du préfixe )]}'");
  assert.ok(/"status": 200/.test(ran) && /"ok": true/.test(ran), "statut et ok rendus");
  const s1 = JSON.parse(await state()) as { clicked: string[]; to: string | null; call: { url: string; method: string; credentials: string; contentType: string | null; body: string } };
  assert.deepStrictEqual(s1.clicked, ["Envoyer"], "le bouton visé par son libellé a été cliqué, une seule fois");
  assert.strictEqual(s1.to, "a@b.fr", "le champ visé par son libellé est rempli");
  assert.strictEqual(s1.call.url, "https://example.com/api/items", "URL relative résolue sur l'origine de l'onglet");
  assert.strictEqual(s1.call.method, "POST", "méthode transmise");
  assert.strictEqual(s1.call.credentials, "include", "cookies de l'onglet joints");
  assert.strictEqual(s1.call.contentType, "application/json", "corps objet : Content-Type JSON posé");
  assert.strictEqual(s1.call.body, '{"page":1}', "corps sérialisé en JSON");

  console.log("\n2. Libellé ambigu : le script échoue, rien n'est cliqué...");
  await fixture('<ul><li>Facture 12 <button type="button">Supprimer</button></li><li>Facture 13 <button type="button">Supprimer</button></li></ul>');
  const refused = errorOf(await script('await click("Supprimer"); return "cliqué";'));
  assert.ok(/ambiguë/.test(refused), `ambiguïté signalée : ${refused.slice(0, 300)}`);
  assert.deepStrictEqual((JSON.parse(await state()) as { clicked: string[] }).clicked, [], "aucun clic au hasard");

  console.log("\n3. Lecture de texte relue à l'identique : signalée, texte rendu quand même...");
  await fixture("<main><h1>Titre stable</h1><p>Contenu qui ne bouge pas.</p></main>");
  const first = textOf(await call("get_page_text"));
  assert.ok(first.includes("Contenu qui ne bouge pas.") && !/Texte inchangé/.test(first), "première lecture sans mise en garde");
  const again = textOf(await call("get_page_text"));
  assert.ok(again.includes("Contenu qui ne bouge pas."), "la relecture rend toujours le texte");
  assert.ok(/Texte inchangé depuis la lecture précédente \(2 lectures identiques/.test(again), `relecture signalée : ${again.slice(0, 200)}`);
  await fixture("<main><h1>Titre stable</h1><p>Contenu qui a changé.</p></main>");
  const changed = textOf(await call("get_page_text"));
  assert.ok(changed.includes("Contenu qui a changé.") && !/Texte inchangé/.test(changed), "texte différent : pas de mise en garde");

  console.log("\n4. credentials_fill avec slot seul : détection du formulaire de connexion...");
  // Aucun coffre sur le banc : un slot inexistant échoue forcément. Ce qui compte, c'est D'OÙ vient l'échec :
  // sur une page sans formulaire, la détection le dit ; sur un formulaire de connexion, elle trouve les champs
  // et l'échec vient du slot (et rien n'est rempli).
  await fixture("<main><p>Aucun formulaire ici.</p></main>");
  const noForm = errorOf(await call("credentials_fill", { slot: "e2e-absent" }));
  assert.ok(/Aucun champ de connexion/.test(noForm), `page sans formulaire : ${noForm.slice(0, 200)}`);
  await fixture('<form onsubmit="return false"><input name="username" aria-label="Identifiant" type="text"><input name="password" aria-label="Mot de passe" type="password"><button type="submit">Se connecter</button></form>');
  const withForm = errorOf(await call("credentials_fill", { slot: "e2e-absent" }));
  assert.ok(!/Aucun champ de connexion/.test(withForm), `formulaire détecté, l'échec vient du slot : ${withForm.slice(0, 200)}`);
  const filled = await call("javascript", { code: `JSON.stringify([...document.querySelectorAll("input")].map((i) => i.value))` });
  assert.ok(/\["",""\]/.test(inner(textOf(filled))), "aucun champ rempli avec un slot inexistant");

  console.log("\n✅ TOUS LES TESTS E2E DU SDK DES SCRIPTS ONT RÉUSSI !");
} finally {
  for (const id of created) await client.callTool({ name: "tabs_close", arguments: { tabId: id } }).catch(() => {});
  await client.close();
}
