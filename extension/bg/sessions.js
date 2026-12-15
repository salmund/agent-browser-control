// Agent Browser Control, service worker : à quelle session d'un agent appartient chaque groupe d'onglets.
// Script classique chargé par background.js (importScripts) : portée globale partagée.

// ---------------------------------------------------------------------------
// Plusieurs sessions d'un même agent (deux fenêtres de Claude Code) partagent son nom. Chacune a ses groupes, et
// ne touche pas à ceux d'une autre session ouverte. Le démon joint à chaque appel la session qui appelle et les
// autres sessions ouvertes. Un groupe dont la session est terminée (ou inconnue : extension rechargée) est libre :
// la première session qui agit dessus le reprend, pour continuer le travail laissé là.
// ---------------------------------------------------------------------------

/** Appelant sans session (surveillance du démon, MCP HTTP, ancien shim) : tous les onglets de l'agent sont à lui. */
const NO_SESSION = { session: "", live: [] };

/** Appelant d'un message du démon : { session, live }, live étant les autres sessions ouvertes. */
const callerOf = (msg) =>
  typeof msg?.session === "string" && msg.session
    ? { session: msg.session, live: Array.isArray(msg.liveSessions) ? msg.liveSessions : [] }
    : NO_SESSION;

/** groupId -> { session, label, incognito }. Survit au réveil du service worker, pas au rechargement de l'extension. */
const groupOwners = new Map();
const groupOwnersLoaded = chrome.storage.session.get("groupOwners").then(({ groupOwners: saved = [] }) => {
  for (const [id, owner] of saved) if (!groupOwners.has(id)) groupOwners.set(id, owner);
}).catch(() => {});

async function setGroupOwner(groupId, owner) {
  groupOwners.set(groupId, owner);
  // Groupes fermés depuis : oubliés ici. Seulement ceux notés avant le relevé, un autre appel peut en créer un pendant.
  const noted = [...groupOwners.keys()];
  const open = new Set((await chrome.tabGroups.query({})).map((g) => g.id));
  for (const id of noted) if (!open.has(id)) groupOwners.delete(id);
  await chrome.storage.session.set({ groupOwners: [...groupOwners] }).catch(() => {});
}

/** Ce groupe de l'agent, pour cet appelant : « mine » (à lui), « taken » (autre session ouverte) ou « free ». */
function groupStanding(groupId, who) {
  if (!who.session) return "mine";
  const owner = groupOwners.get(groupId);
  if (owner?.session === who.session) return "mine";
  return owner && who.live.includes(owner.session) ? "taken" : "free";
}

/** Étiquette de sous-agent d'un groupe : celle donnée à sa création, pas le numéro de session ajouté au titre. */
const labelOfGroup = (agent, group) =>
  groupOwners.get(group.id)?.label ?? labelOfTitle(agent, group.title).replace(/^session \d+$/, "");

/** Groupe de cette session pour cette étiquette, ou null. */
async function sessionGroup(agent, who, label = "", incognito) {
  await groupOwnersLoaded;
  return (await agentGroups(agent)).find((g) => {
    const owner = groupOwners.get(g.id);
    return owner?.session === who.session && owner.label === label && (incognito === undefined || owner.incognito === incognito);
  }) ?? null;
}

/**
 * Titre d'un groupe à créer. La première session prend le nom de l'agent ; tant que ce titre est pris, la suivante
 * est « agent · session 2 » (sous-agent : « agent · étiquette 2 »). Le panneau en fait une ligne à part, comme pour
 * un sous-agent. Le groupe privé d'une session porte le même nom que son groupe normal.
 */
async function newGroupTitle(agent, incognito, label, who) {
  if (!who.session) return groupTitle(agent, incognito, label);
  const twin = await sessionGroup(agent, who, label, !incognito);
  if (twin && ownsTitle(agent, twin.title)) return withoutPrivate(twin.title) + (incognito ? PRIVATE_SUFFIX : "");
  const open = await chrome.tabGroups.query({});
  const ids = new Set(open.map((g) => g.id));
  // Un groupe que l'utilisateur a renommé reste connu sous son ancien titre (voir agentGroups) : pris lui aussi.
  const { groups = {} } = await chrome.storage.session.get("groups");
  const taken = new Set([...open.map((g) => g.title), ...Object.keys(groups).filter((t) => ids.has(groups[t]))].map((t) => withoutPrivate(t)));
  for (let n = 1; ; n++) {
    const tag = n === 1 ? label : label ? `${label} ${n}` : `session ${n}`;
    if (!taken.has(groupTitle(agent, false, tag))) return groupTitle(agent, incognito, tag);
  }
}

/**
 * Avant qu'un outil agisse sur un onglet : refusé s'il est à une autre session ouverte. S'il est libre, la session
 * reprend son groupe, sauf pour le fermer (`claim: false`). Un onglet hors des groupes de l'agent n'est pas traité
 * ici : assertOwned dira pourquoi il est refusé.
 */
async function enterTab(agent, tab, who, { claim = true } = {}) {
  if (!who.session || !tab) return;
  await groupOwnersLoaded;
  const groupId = tab.groupId >= 0 ? tab.groupId : adoptedTabs.get(tab.id)?.groupId;
  if (groupId === undefined || groupStanding(groupId, who) === "mine") return;
  const group = (await agentGroups(agent)).find((g) => g.id === groupId);
  if (!group) return;
  // Relu après l'attente, puis noté sans attendre : deux sessions ne reprennent pas le même groupe.
  const standing = groupStanding(groupId, who);
  if (standing === "taken") {
    throw new Error(
      `L'onglet ${tab.id} est à une autre session ouverte de « ${agent} » (groupe « ${group.title} ») : elle y travaille peut-être. ` +
      "Ne pas insister : ouvrir la même adresse dans un onglet à toi avec tabs_create.",
    );
  }
  if (standing === "free" && claim) {
    await setGroupOwner(groupId, { session: who.session, label: labelOfGroup(agent, group), incognito: tab.incognito });
  }
}
