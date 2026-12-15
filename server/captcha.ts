/**
 * Outil captcha_solve, par le module facultatif autoCaptcha (dépôt privé, posé à côté de celui-ci). Sans lui, ABC
 * marche entièrement : l'outil n'est pas servi, et ask_human passe la main à l'utilisateur. Le module n'est donc
 * jamais importé en dur : le démon ne démarrerait pas sur un appareil qui ne l'a pas.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { CallResult, ToolContent } from "./common.ts";
import { TOOLS } from "./tools.ts";

// --- Ce qu'ABC utilise d'autoCaptcha, décrit ici : les types se vérifient aussi sans le module -----------

interface Point { x: number; y: number }
interface Rect extends Point { w: number; h: number }
interface Detection { kind: string; confidence: unknown; signals: string[] }
interface VisionAnswer { action: string; drag?: unknown; points?: unknown }
interface VisionProvider { readonly name: string; ask(task: never): Promise<VisionAnswer> }

interface SolverDriver {
  js(code: string): Promise<string>;
  find(query: string): Promise<string>;
  clickRef(ref: string): Promise<void>;
  clickAt(x: number, y: number): Promise<void>;
  drag(from: Point, to: Point): Promise<void>;
  shotRegion(rect: Rect): Promise<string | null>;
}

type SolveEvent =
  | { type: "detection"; detection: Detection }
  | { type: "click"; n: number; token: boolean; challenge: string }
  | { type: "round"; n: number; state: string }
  | { type: "frame"; rect: Rect }
  | { type: "capture"; kilobytes: number }
  | { type: "vision"; answer: VisionAnswer }
  | { type: "action"; text: string };

interface AutoCaptcha {
  OpenAIVisionProvider: new (opts: { model?: string }) => VisionProvider;
  MuseExecVisionProvider: new (opts: { effort?: string }) => VisionProvider;
  FallbackVisionProvider: new (providers: VisionProvider[]) => VisionProvider;
  solveCaptcha(opts: { driver: SolverDriver; vision: VisionProvider; events?: (e: SolveEvent) => void }): Promise<{
    outcome: "solved" | "failed";
    widgets: number;
    detection: Detection;
    error?: string;
  }>;
}

const MODULE: string = "autocaptcha";

/** Le module est-il installé ici ? (lien npm vers un dossier absent compris : npm le crée sans rien dire) */
export function moduleInstalled(name: string): boolean {
  try {
    return existsSync(fileURLToPath(import.meta.resolve(name)));
  } catch {
    return false;
  }
}

let available: boolean | undefined;
export const captchaAvailable = (): boolean => (available ??= moduleInstalled(MODULE));

/** Outils servis sur cet appareil : tous ceux du code, sauf captcha_solve quand autoCaptcha n'y est pas. */
export const servedTools = (withCaptcha = captchaAvailable()): Tool[] =>
  withCaptcha ? TOOLS : TOOLS.filter((t) => t.name !== "captcha_solve");

/** Appel d'un outil implémenté par l'extension, depuis le démon. */
export type ExtensionCall = (tool: string, args: Record<string, unknown>) => Promise<CallResult>;

export interface CaptchaSolveOptions {
  provider?: string;
  model?: string;
  effort?: string;
}

function textsOf(result: CallResult): string[] {
  return result.content.filter((b): b is { type: "text"; text: string } => b.type === "text").map((b) => b.text);
}

function imageOf(result: CallResult): ToolContent | null {
  return result.content.find((b) => b.type === "image") ?? null;
}

function buildVision(lib: AutoCaptcha, opts: CaptchaSolveOptions): VisionProvider {
  const openai = (): VisionProvider => new lib.OpenAIVisionProvider({ model: opts.model });
  const muse = (): VisionProvider => new lib.MuseExecVisionProvider({ effort: opts.effort });
  if (opts.provider === "muse") return muse();
  if (opts.provider === "openai") return openai();
  return new lib.FallbackVisionProvider([openai(), muse()]);
}

function formatEvent(e: SolveEvent): string {
  switch (e.type) {
    case "detection":
      return `détection : ${e.detection.kind} (${e.detection.confidence}) [${e.detection.signals.join(", ")}]`;
    case "click":
      return `clic ${e.n} : jeton=${e.token ? "oui" : "non"} défi=${e.challenge}`;
    case "round":
      return `ronde ${e.n} : défi=${e.state}`;
    case "frame":
      return `cadre défi : ${e.rect.w}x${e.rect.h} en (${e.rect.x},${e.rect.y})`;
    case "capture":
      return `capture : ${e.kilobytes} ko`;
    case "vision":
      return `vision : ${e.answer.action} ${JSON.stringify(e.answer.action === "drag" ? e.answer.drag : e.answer.points)}`;
    case "action":
      return e.text;
  }
}

/**
 * Outil local captcha_solve : résout le captcha de l'onglet via autoCaptcha
 * (solveCaptcha), en pilotant les outils d'extension existants. Un échec de
 * résolution reste une réponse normale (pas isError) : le texte renvoie vers
 * ask_human. Ne lève que sur panne (extension, vision, pilote).
 */
export async function captchaSolve(
  tabId: number,
  call: ExtensionCall,
  opts: CaptchaSolveOptions = {},
): Promise<CallResult> {
  if (!captchaAvailable()) {
    return {
      content: [{ type: "text", text: "captcha_solve n'est pas disponible sur cet appareil (module facultatif autoCaptcha absent). Passe la main à l'utilisateur avec ask_human." }],
      isError: true,
    };
  }
  const lib = (await import(MODULE)) as AutoCaptcha;
  const driver: SolverDriver = {
    js: async (code) => textsOf(await call("javascript", { tabId, code })).join("\n"),
    find: async (query) => textsOf(await call("find", { tabId, query })).join("\n"),
    clickRef: async (ref) => {
      await call("computer", { tabId, action: "left_click", ref });
    },
    clickAt: async (x, y) => {
      await call("computer", { tabId, action: "left_click", coordinate: [x, y] });
    },
    drag: async (from, to) => {
      await call("computer", {
        tabId,
        action: "left_click_drag",
        start_coordinate: [from.x, from.y],
        coordinate: [to.x, to.y],
      });
    },
    shotRegion: async (rect) => {
      const shot = await call("computer", {
        tabId,
        action: "screenshot",
        region: [rect.x, rect.y, rect.x + rect.w, rect.y + rect.h],
      });
      const img = imageOf(shot);
      return img && img.type === "image" ? `data:${img.mimeType};base64,${img.data}` : null;
    },
  };
  const lines: string[] = [];
  const report = await lib.solveCaptcha({
    driver,
    vision: buildVision(lib, opts),
    events: (e) => {
      lines.push(formatEvent(e));
    },
  });
  const journal = lines.length ? `\n${lines.join("\n")}` : "";
  if (report.outcome === "solved") {
    return {
      content: [{
        type: "text",
        text: `Captcha résolu (${report.detection.kind}) : jeton présent (${report.widgets} widget(s)).${journal}`,
      }],
    };
  }
  return {
    content: [{
      type: "text",
      text: `Captcha NON résolu (${report.detection.kind}) : ${report.error}. ` +
        `Passe la main à l'utilisateur avec ask_human.${journal}`,
    }],
  };
}
