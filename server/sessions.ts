/**
 * Sessions ouvertes des agents. Plusieurs sessions d'un même agent (deux fenêtres de Claude Code) partagent son
 * nom : l'extension leur sépare les onglets, et le démon lui dit lesquelles sont encore là. Les onglets d'une
 * session terminée redeviennent libres, pour qu'on puisse reprendre son travail.
 *
 * Une session est ouverte tant que son shim suit GET /events?session=<id> : le flux se coupe avec le processus.
 * Un shim plus ancien ne s'y annonce pas : on se fie alors à son dernier appel.
 */

/** Le shim reprend son flux 2 s après une coupure : on ne libère pas ses onglets entre-temps. */
export const RECONNECT_GRACE_MS = 10_000;
/** Silence au-delà duquel une session jamais annoncée (ancien shim) passe pour terminée. */
export const QUIET_MS = 30 * 60_000;

interface Entry {
  streams: number;
  /** Fin du dernier flux ; null tant que la session ne s'est jamais annoncée. */
  closedAt: number | null;
  lastCall: number;
}

export interface Sessions {
  /** Un appel d'outil de cette session vient d'arriver. */
  seen(id: string): void;
  /** Le shim de cette session suit les événements ; la fonction renvoyée note la fin du flux. */
  follow(id: string): () => void;
  /** Sessions ouvertes, sauf celle-ci. */
  others(id: string): string[];
}

export function createSessions(now: () => number = Date.now): Sessions {
  const all = new Map<string, Entry>();
  const entry = (id: string): Entry => {
    let e = all.get(id);
    if (!e) all.set(id, (e = { streams: 0, closedAt: null, lastCall: -Infinity }));
    return e;
  };
  const isOpen = (e: Entry): boolean => {
    if (e.streams > 0) return true;
    const t = now();
    // Flux coupé : seul un appel venu depuis montre que la session vit encore.
    if (e.closedAt !== null && e.lastCall <= e.closedAt) return t - e.closedAt < RECONNECT_GRACE_MS;
    return t - e.lastCall < QUIET_MS;
  };
  return {
    seen: (id) => void (entry(id).lastCall = now()),
    follow(id) {
      const e = entry(id);
      e.streams++;
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        e.streams--;
        e.closedAt = now();
        all.set(id, e); // oubliée entre-temps ? la fin du flux compte quand même
      };
    },
    others(id) {
      const open: string[] = [];
      for (const [key, e] of all) {
        if (!isOpen(e)) all.delete(key);
        else if (key !== id) open.push(key);
      }
      return open;
    },
  };
}
