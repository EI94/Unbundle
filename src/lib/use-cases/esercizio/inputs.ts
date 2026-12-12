/**
 * I corpi dell'esercizio (rilascio 8.3a; docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md §3, §4, §6.3): la sintesi di
 * un'esecuzione (il corpo del modello 1.6.0 e quello del modello 1.N), l'esito della persona, i giudizi, il battito, le
 * impostazioni di `agent.yaml` e la ricetta del progetto.
 *
 * - **Solo i campi dell'elenco:** un campo in più si rifiuta (400), così un testo non entra mai per sbaglio. Mai testi
 *   dell'agente, mai dati personali, mai chi ha dato un esito.
 * - **I messaggi** dicono il campo e la regola, in italiano, da mostrare così come sono.
 *
 * Modulo puro: import relativi `.ts`.
 */
import { MODEL_ID_RE, ROLE_RE } from "../factory/benchmark.ts";
import {
  CRITERION_RE,
  JUDGE_KEY_RE,
  RECIPE_KEY_RE,
  RECIPE_REF_RE,
  RELEASE_RE,
  RUN_REF_RE,
  SETTINGS_COMMIT_RE,
  TEMPLATE_VERSION_RE,
  TRACE_BASE_RE,
  TRACE_REF_RE,
} from "../../db/use-case-hub-esercizio-ddl.ts";
import {
  EXERCISE_LIMITS as L,
  HUMAN_OUTCOMES,
  PROFILES,
  RUN_OUTCOMES,
  SETTABLE_ALERT_THRESHOLDS,
  STEPS,
  TRIAL_ARMS,
  WEEKS_LOOKED,
  isStep,
  type HumanOutcome,
  type Profile,
  type RunOutcome,
  type SettableAlertThreshold,
  type Step,
  type TrialArm,
} from "./vocab.ts";

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const bad = <T = never>(message: string): Parsed<T> => ({ ok: false, message });

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** Il primo campo che non è dell'elenco, o null. */
function unknownField(body: Record<string, unknown>, allowed: readonly string[]): string | null {
  return Object.keys(body).find((k) => !allowed.includes(k)) ?? null;
}

const CASE_CODE = /^[A-Za-z0-9-]{3,40}$/;

/** Il codice del caso nel corpo (`caso`), o null. */
export function caseCodeOf(value: unknown): string | null {
  return typeof value === "string" && CASE_CODE.test(value.trim()) ? value.trim() : null;
}

const int = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const num = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;

// ─── La sintesi di un'esecuzione ─────────────────────────────────────

/** Una sintesi letta: il corpo del modello 1.6.0, con i campi del modello 1.N quando ci sono. */
export interface RunSummary {
  caseCode: string;
  /** `versione` del caso (`agent.yaml`), testo breve. */
  caseVersion: string | null;
  outcome: RunOutcome;
  durationMs: number;
  costEur: number | null;
  costUsd: number | null;
  /** Ruolo → id del modello. */
  models: Record<string, string>;
  tokensIn: number;
  tokensOut: number;
  traceRef: string | null;
  occurredAt: Date;
  /** Dal modello 1.N. */
  runRef: string | null;
  release: string | null;
  step: Step | null;
  fallbackUsed: boolean | null;
  rulesFired: number | null;
  units: number | null;
  arm: TrialArm | null;
  trial: { role: string; model: string } | null;
}

/** I campi della sintesi del modello 1.6.0 (contratto 5) e quelli del modello 1.N (§3.1). */
export const RUN_SUMMARY_FIELDS = Object.freeze([
  "caso",
  "versione",
  "esito",
  "durata_ms",
  "costo_eur",
  "modelli",
  "token",
  "traccia",
  "quando",
  "id",
  "rilascio",
  "gradino",
  "riserva",
  "regole",
  "unita",
  "braccio",
  "prova",
  "costo_usd",
]);

/** Quanto indietro e quanto avanti può stare `quando`. */
export const RUN_PAST_DAYS = 7;
export const RUN_FUTURE_MINUTES = 5;

/**
 * La sintesi del corpo, senza `caso` quando arriva dall'MCP (`report_run`: il caso lo dà la chiave). `now` serve per
 * controllare `quando`.
 */
export function parseRunSummary(body: unknown, now: Date, opts: { caseFromKey?: string } = {}): Parsed<RunSummary> {
  if (!isRecord(body)) return bad("Serve un oggetto JSON con la sintesi dell'esecuzione.");
  const extra = unknownField(body, opts.caseFromKey ? RUN_SUMMARY_FIELDS.filter((f) => f !== "caso") : RUN_SUMMARY_FIELDS);
  if (extra) return bad(`${extra}: non è un campo della sintesi. Solo numeri e codici, mai testi.`);
  const caseCode = opts.caseFromKey ?? caseCodeOf(body.caso);
  if (!caseCode) return bad("caso: il codice del caso, per esempio XX-0049.");
  const outcome = (RUN_OUTCOMES as readonly unknown[]).includes(body.esito) ? (body.esito as RunOutcome) : null;
  if (!outcome) return bad(`esito: ${RUN_OUTCOMES.join(", ")}.`);
  if (!int(body.durata_ms, 0, L.durationMsMax) && !num(body.durata_ms, 0, L.durationMsMax)) return bad(`durata_ms: i millisecondi, da 0 a ${L.durationMsMax}.`);
  const durationMs = Math.round(body.durata_ms as number);
  const cost = (v: unknown, field: string): Parsed<number | null> => (v === undefined || v === null ? ok(null) : num(v, 0, L.costUsdMax) ? ok(v as number) : bad(`${field}: un numero da 0 a ${L.costUsdMax}, o null.`));
  const costEur = cost(body.costo_eur, "costo_eur");
  if (!costEur.ok) return costEur;
  const costUsd = cost(body.costo_usd, "costo_usd");
  if (!costUsd.ok) return costUsd;
  const models: Record<string, string> = {};
  if (body.modelli !== undefined && body.modelli !== null) {
    if (!isRecord(body.modelli)) return bad("modelli: un oggetto ruolo → modello.");
    const entries = Object.entries(body.modelli);
    if (entries.length > L.modelsMax) return bad(`modelli: al massimo ${L.modelsMax} ruoli.`);
    for (const [role, model] of entries) {
      if (!ROLE_RE.test(role)) return bad("modelli: ogni chiave è un ruolo di agent.yaml, come «lettura».");
      if (typeof model !== "string" || !MODEL_ID_RE.test(model)) return bad(`modelli.${role}: l'id di un modello, come anthropic/claude-haiku-5-5.`);
      models[role] = model;
    }
  }
  let tokensIn = 0;
  let tokensOut = 0;
  if (body.token !== undefined && body.token !== null) {
    if (!isRecord(body.token) || unknownField(body.token, ["ingresso", "uscita"])) return bad("token: { ingresso, uscita }.");
    for (const [k, v] of Object.entries(body.token)) if (!int(v, 0, L.tokensMax)) return bad(`token.${k}: un intero da 0 a ${L.tokensMax}.`);
    tokensIn = (body.token.ingresso as number | undefined) ?? 0;
    tokensOut = (body.token.uscita as number | undefined) ?? 0;
  }
  const traceRef = body.traccia === undefined || body.traccia === null ? null : typeof body.traccia === "string" && TRACE_REF_RE.test(body.traccia) ? body.traccia : undefined;
  if (traceRef === undefined) return bad("traccia: l'id della traccia (1-64 caratteri: lettere, cifre, - e _), o null.");
  if (typeof body.quando !== "string" || body.quando.length > 40) return bad("quando: l'istante ISO dell'esecuzione.");
  const occurredAt = new Date(body.quando);
  if (Number.isNaN(occurredAt.getTime())) return bad("quando: l'istante ISO dell'esecuzione.");
  if (occurredAt.getTime() < now.getTime() - RUN_PAST_DAYS * 86_400_000 || occurredAt.getTime() > now.getTime() + RUN_FUTURE_MINUTES * 60_000) {
    return bad(`quando: un istante degli ultimi ${RUN_PAST_DAYS} giorni.`);
  }
  const caseVersion = body.versione === undefined || body.versione === null ? null : typeof body.versione === "string" && /^[A-Za-z0-9._-]{1,20}$/.test(body.versione) ? body.versione : undefined;
  if (caseVersion === undefined) return bad("versione: la versione del caso di agent.yaml (al massimo 20 caratteri).");
  // I campi del modello 1.N.
  const runRef = body.id === undefined || body.id === null ? null : typeof body.id === "string" && RUN_REF_RE.test(body.id) ? body.id : undefined;
  if (runRef === undefined) return bad("id: l'id dell'esecuzione (8-64 caratteri: lettere, cifre, - e _).");
  const release = body.rilascio === undefined || body.rilascio === null ? null : typeof body.rilascio === "string" && RELEASE_RE.test(body.rilascio) ? body.rilascio : undefined;
  if (release === undefined) return bad("rilascio: il commit del deploy, da 7 a 40 cifre esadecimali in minuscolo.");
  const step = body.gradino === undefined || body.gradino === null ? null : isStep(body.gradino) ? body.gradino : undefined;
  if (step === undefined) return bad(`gradino: uno tra ${STEPS.join(", ")}.`);
  if (body.riserva !== undefined && body.riserva !== null && typeof body.riserva !== "boolean") return bad("riserva: true o false.");
  if (body.regole !== undefined && body.regole !== null && !int(body.regole, 0, L.rulesMax)) return bad(`regole: quante regole sono scattate, da 0 a ${L.rulesMax}.`);
  if (body.unita !== undefined && body.unita !== null && !int(body.unita, 0, L.unitsMax)) return bad(`unita: le unità di lavoro, da 0 a ${L.unitsMax}.`);
  const arm = body.braccio === undefined || body.braccio === null ? null : (TRIAL_ARMS as readonly unknown[]).includes(body.braccio) ? (body.braccio as TrialArm) : undefined;
  if (arm === undefined) return bad("braccio: base o prova.");
  let trial: { role: string; model: string } | null = null;
  if (body.prova !== undefined && body.prova !== null) {
    if (!isRecord(body.prova) || unknownField(body.prova, ["ruolo", "modello"])) return bad("prova: { ruolo, modello }.");
    const { ruolo, modello } = body.prova;
    if (typeof ruolo !== "string" || !ROLE_RE.test(ruolo)) return bad("prova.ruolo: il ruolo in prova, come «lettura».");
    if (typeof modello !== "string" || !MODEL_ID_RE.test(modello)) return bad("prova.modello: l'id del modello in prova.");
    trial = { role: ruolo, model: modello };
  }
  if (arm && !trial) return bad("braccio: con la prova al 10 % serve anche prova: { ruolo, modello }.");
  return ok({
    caseCode,
    caseVersion,
    outcome,
    durationMs,
    costEur: costEur.value,
    costUsd: costUsd.value,
    models,
    tokensIn,
    tokensOut,
    traceRef,
    occurredAt,
    runRef,
    release,
    step,
    fallbackUsed: typeof body.riserva === "boolean" ? body.riserva : null,
    rulesFired: typeof body.regole === "number" ? body.regole : null,
    units: typeof body.unita === "number" ? body.unita : null,
    arm: trial ? (arm ?? "base") : null,
    trial,
  });
}

// ─── L'esito della persona ───────────────────────────────────────────

export interface OutcomeInput {
  caseCode: string;
  runRef: string;
  outcome: HumanOutcome;
}

export function parseOutcome(body: unknown, opts: { caseFromKey?: string } = {}): Parsed<OutcomeInput> {
  if (!isRecord(body)) return bad("Serve un oggetto JSON con l'esito.");
  const allowed = opts.caseFromKey ? ["esecuzione", "esito"] : ["caso", "esecuzione", "esito"];
  const extra = unknownField(body, allowed);
  if (extra) return bad(`${extra}: non è un campo dell'esito. Mai chi l'ha dato, mai il testo.`);
  const caseCode = opts.caseFromKey ?? caseCodeOf(body.caso);
  if (!caseCode) return bad("caso: il codice del caso, per esempio XX-0049.");
  if (typeof body.esecuzione !== "string" || !RUN_REF_RE.test(body.esecuzione)) return bad("esecuzione: l'id dell'esecuzione della sintesi.");
  if (!(HUMAN_OUTCOMES as readonly unknown[]).includes(body.esito)) return bad(`esito: ${HUMAN_OUTCOMES.join(", ")}.`);
  return ok({ caseCode, runRef: body.esecuzione, outcome: body.esito as HumanOutcome });
}

// ─── I giudizi ───────────────────────────────────────────────────────

export interface JudgmentInput {
  judge: string;
  passed: boolean;
  criterion: string | null;
  model: string;
  costUsd: number;
}

export function parseJudgments(body: unknown): Parsed<{ caseCode: string; runRef: string; judgments: JudgmentInput[] }> {
  if (!isRecord(body)) return bad("Serve un oggetto JSON con i giudizi.");
  const extra = unknownField(body, ["caso", "esecuzione", "giudizi"]);
  if (extra) return bad(`${extra}: non è un campo dei giudizi. Mai il testo del giudizio.`);
  const caseCode = caseCodeOf(body.caso);
  if (!caseCode) return bad("caso: il codice del caso, per esempio XX-0049.");
  if (typeof body.esecuzione !== "string" || !RUN_REF_RE.test(body.esecuzione)) return bad("esecuzione: l'id dell'esecuzione della sintesi.");
  if (!Array.isArray(body.giudizi) || body.giudizi.length === 0 || body.giudizi.length > L.judgmentsPerCall) return bad(`giudizi: da 1 a ${L.judgmentsPerCall}.`);
  const out: JudgmentInput[] = [];
  const seen = new Set<string>();
  for (const [i, raw] of body.giudizi.entries()) {
    const at = `giudizi[${i}]`;
    if (!isRecord(raw)) return bad(`${at}: un oggetto.`);
    const field = unknownField(raw, ["giudice", "passa", "criterio", "modello", "costoUsd"]);
    if (field) return bad(`${at}.${field}: non è un campo del giudizio. Mai il testo del giudizio.`);
    if (typeof raw.giudice !== "string" || !JUDGE_KEY_RE.test(raw.giudice)) return bad(`${at}.giudice: la chiave della rubrica, come fonte_prezzo.`);
    if (seen.has(raw.giudice)) return bad(`${at}.giudice: un giudizio per giudice.`);
    seen.add(raw.giudice);
    if (typeof raw.passa !== "boolean") return bad(`${at}.passa: true o false.`);
    const criterion = raw.criterio === undefined || raw.criterio === null ? null : typeof raw.criterio === "string" && CRITERION_RE.test(raw.criterio) ? raw.criterio : undefined;
    if (criterion === undefined) return bad(`${at}.criterio: il codice di un criterio della rubrica, come senza_fonte.`);
    if (typeof raw.modello !== "string" || !MODEL_ID_RE.test(raw.modello)) return bad(`${at}.modello: l'id del modello del ruolo «giudizio».`);
    const cost = raw.costoUsd === undefined || raw.costoUsd === null ? 0 : raw.costoUsd;
    if (!num(cost, 0, L.costUsdMax)) return bad(`${at}.costoUsd: un numero da 0 a ${L.costUsdMax}.`);
    out.push({ judge: raw.giudice, passed: raw.passa, criterion, model: raw.modello, costUsd: cost as number });
  }
  return ok({ caseCode, runRef: body.esecuzione, judgments: out });
}

// ─── Il battito ──────────────────────────────────────────────────────

export function parseHeartbeat(body: unknown): Parsed<{ caseCode: string; release: string | null }> {
  if (!isRecord(body)) return bad("Serve un oggetto JSON: { caso, rilascio }.");
  const extra = unknownField(body, ["caso", "rilascio"]);
  if (extra) return bad(`${extra}: il battito ha solo caso e rilascio.`);
  const caseCode = caseCodeOf(body.caso);
  if (!caseCode) return bad("caso: il codice del caso, per esempio XX-0049.");
  const release = body.rilascio === undefined || body.rilascio === null ? null : typeof body.rilascio === "string" && RELEASE_RE.test(body.rilascio) ? body.rilascio : undefined;
  if (release === undefined) return bad("rilascio: il commit del deploy, da 7 a 40 cifre esadecimali in minuscolo.");
  return ok({ caseCode, release });
}

// ─── Le impostazioni di agent.yaml ───────────────────────────────────

/** La soglia di un gradino come la scrive `agent.yaml`: tutte facoltative. */
export interface StepThresholdOverride {
  ratio?: number;
  weeks?: number;
  minimum?: number;
}

export interface JudgeSetting {
  key: string;
  question: string;
  threshold: number;
  critical: boolean;
  wholeOutput: boolean;
}

export interface AgentSettings {
  caseCode: string;
  commit: string;
  templateVersion: string | null;
  recipe: string | null;
  profile: Profile | null;
  fallbackStep: Step | null;
  targetStep: Step | null;
  limits: string | null;
  stepThresholds: Partial<Record<Step, StepThresholdOverride>>;
  alertThresholds: Partial<Record<SettableAlertThreshold, number>>;
  judges: JudgeSetting[];
  benefits: string[];
  traceBase: string | null;
}

/** I limiti delle soglie degli allarmi che `agent.yaml` può dare: parti da 0 a 1, minuti e ore, volte. */
const ALERT_THRESHOLD_RANGES: Readonly<Record<SettableAlertThreshold, readonly [number, number]>> = Object.freeze({
  errori: [0.001, 1],
  erroriRientro: [0, 1],
  silenzioMinuti: [15, 1440],
  pocoLavoroOre: [1, 168],
  costoStima: [1, 10],
  costoMedia: [1, 20],
  lentezza: [1, 20],
  riserva: [0.001, 1],
  riservaRientro: [0, 1],
  giudiceCalo: [0.01, 1],
});

/**
 * Le abbreviazioni italiane con delle lettere dopo il punto, che la regola dei domini prenderebbe per un indirizzo: passano.
 * Quelle con una sola lettera prima del punto («p.es.», «c.so», «d.lgs») la regola non le prende già.
 */
const ITALIAN_ABBREVIATIONS: ReadonlySet<string> = new Set([
  "sig.ra", "sig.na", "sig.ri", "sigg.ri", "dott.ssa", "dott.ri", "prof.ssa", "prof.ri", "avv.ti", "ing.ri", "geom.ri",
  "gent.mo", "gent.ma", "gent.mi", "gent.me", "egr.mo", "egr.ma", "ill.mo", "ill.ma", "ill.mi", "preg.mo", "preg.ma", "preg.mi",
  "spett.le", "spett.li", "on.le", "rev.do", "ecc.mo", "ecc.ma", "chiar.mo", "chiar.ma", "all.to", "all.ti", "racc.ta", "dr.ssa",
  "tot.le", "rif.to", "cod.fisc", "ns.rif", "vs.rif",
]);

/**
 * Le estensioni dei file che non sono domini di primo livello (`agent.yaml`, `listino.xlsx`): passano. Mai quelle che lo
 * sono (`.md`, `.zip`, `.mov`, `.py`, `.sh`).
 */
const FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  "pdf", "csv", "xls", "xlsx", "doc", "docx", "ppt", "pptx", "odt", "ods", "txt", "rtf", "yaml", "yml", "json", "xml", "toml", "ini",
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "html", "htm", "css", "sql", "log", "png", "jpg", "jpeg", "gif", "svg", "webp", "eml", "msg",
]);

/** Un dominio scritto senza `https://`: un'etichetta di almeno 2 caratteri, un punto, un dominio di almeno 2 lettere. */
const BARE_DOMAIN = /(?<![\p{L}\p{N}.@-])((?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)*[\p{L}\p{N}][\p{L}\p{N}-]*[\p{L}\p{N}])\.(\p{L}{2,24})(?![\p{L}\p{N}-])/gu;

/**
 * Vero se il testo ha un indirizzo web o un'e-mail, anche senza `https://`: `https://…`, `www.x.y`, un'e-mail, un indirizzo
 * IPv4, `x.y/percorso`, e ogni `nome.dominio` con un'etichetta di almeno 2 caratteri (`unbundle-login.nl`, `aiuto.support`),
 * tranne le abbreviazioni italiane e le estensioni dei file. Le note e le frasi del team finiscono nello storico e nelle
 * e-mail, anche al cliente: mai un link che non si vede. Il testo si normalizza prima (NFKC: il punto «．» è un punto).
 */
export function hasLink(text: string): boolean {
  const t = text.normalize("NFKC");
  if (/https?:\/\/|\bwww\.|@[\p{L}\p{N}-]+\.\p{L}{2,}/iu.test(t)) return true;
  // Un indirizzo IPv4 (ogni parte fino a 255), con o senza porta o percorso.
  if (/(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.]*\d)/.test(t)) return true;
  // Un nome con un dominio e un percorso, anche con un'etichetta di una lettera (`t.co/abc`).
  if (/(?<![\p{L}\p{N}.@-])[\p{L}\p{N}][\p{L}\p{N}-]*(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,24}\/[^\s]/iu.test(t)) return true;
  for (const m of t.matchAll(BARE_DOMAIN)) {
    const whole = m[0].toLowerCase();
    const tld = m[2].toLowerCase();
    if (ITALIAN_ABBREVIATIONS.has(whole) || FILE_EXTENSIONS.has(tld)) continue;
    return true;
  }
  return false;
}

/** Una frase del team (limiti, domanda di un giudice): una riga, senza indirizzi. */
function teamLine(v: unknown, max: number, label: string): Parsed<string | null> {
  if (v === undefined || v === null) return ok(null);
  if (typeof v !== "string") return bad(`${label}: un testo di una riga.`);
  const clean = v.replace(/\s+/g, " ").trim();
  if (clean.length > max) return bad(`${label}: al massimo ${max} caratteri.`);
  if (hasLink(clean)) return bad(`${label}: niente indirizzi né e-mail.`);
  return ok(clean || null);
}

/**
 * L'host dello strumento delle tracce: un nome con il suo dominio, mai un indirizzo IP, `localhost` o un nome locale. La
 * specifica non dà un elenco: solo https e un host vero, che la pagina scrive accanto a «Apri la traccia».
 */
export function traceHostOk(host: string): boolean {
  const h = host.toLowerCase();
  if (!/^[a-z0-9.-]{1,120}$/.test(h) || !h.includes(".")) return false;
  if (/^[0-9.]+$/.test(h) || h === "localhost" || /\.(local|localhost|internal|lan|home|corp|intranet)$/.test(h)) return false;
  return /\.[a-z]{2,24}$/.test(h);
}

/**
 * Le impostazioni da `agent.yaml` di main (§4): solo dalla CI, con la chiave della CI del repository (la revisione delle PR
 * le protegge). Una persona non le manda (la CLI risponde 403).
 */
export function parseAgentSettings(body: unknown): Parsed<AgentSettings> {
  if (!isRecord(body)) return bad("Serve un oggetto JSON con le impostazioni.");
  const fields = ["caso", "commit", "versioneModello", "ricetta", "profilo", "gradini", "allarmi", "giudici", "misure", "tracce"];
  const extra = unknownField(body, fields);
  if (extra) return bad(`${extra}: non è un campo delle impostazioni.`);
  const caseCode = caseCodeOf(body.caso);
  if (!caseCode) return bad("caso: il codice del caso, per esempio XX-0049.");
  if (typeof body.commit !== "string" || !SETTINGS_COMMIT_RE.test(body.commit)) return bad("commit: le 40 cifre del commit di main.");
  const templateVersion = body.versioneModello === undefined || body.versioneModello === null ? null : typeof body.versioneModello === "string" && TEMPLATE_VERSION_RE.test(body.versioneModello) ? body.versioneModello : undefined;
  if (templateVersion === undefined) return bad("versioneModello: come 1.9.0.");
  const recipe = body.ricetta === undefined || body.ricetta === null ? null : typeof body.ricetta === "string" && RECIPE_REF_RE.test(body.ricetta) ? body.ricetta : undefined;
  if (recipe === undefined) return bad("ricetta: chiave e versione, come rispondi@2.");
  const profile = body.profilo === undefined || body.profilo === null ? null : (PROFILES as readonly unknown[]).includes(body.profilo) ? (body.profilo as Profile) : undefined;
  if (profile === undefined) return bad(`profilo: uno tra ${PROFILES.join(", ")}.`);
  let fallbackStep: Step | null = null;
  let targetStep: Step | null = null;
  let limits: string | null = null;
  const stepThresholds: Partial<Record<Step, StepThresholdOverride>> = {};
  if (body.gradini !== undefined && body.gradini !== null) {
    const g = body.gradini;
    if (!isRecord(g) || unknownField(g, ["riserva", "obiettivo", "limiti", "soglie"])) return bad("gradini: { riserva, obiettivo, limiti, soglie }.");
    if (g.riserva !== undefined && g.riserva !== null && !isStep(g.riserva)) return bad(`gradini.riserva: uno tra ${STEPS.join(", ")}.`);
    if (g.obiettivo !== undefined && g.obiettivo !== null && !isStep(g.obiettivo)) return bad(`gradini.obiettivo: uno tra ${STEPS.join(", ")}.`);
    fallbackStep = isStep(g.riserva) ? g.riserva : null;
    targetStep = isStep(g.obiettivo) ? g.obiettivo : null;
    const l = teamLine(g.limiti, L.limits, "gradini.limiti");
    if (!l.ok) return l;
    limits = l.value;
    if (g.soglie !== undefined && g.soglie !== null) {
      if (!isRecord(g.soglie)) return bad("gradini.soglie: un oggetto gradino → { senzaCorrezioni, settimane, minimo }.");
      for (const [step, raw] of Object.entries(g.soglie)) {
        if (!isStep(step) || step === "0_ombra") return bad(`gradini.soglie: le chiavi sono i gradini da ${STEPS[1]} a ${STEPS[4]}.`);
        if (!isRecord(raw) || unknownField(raw, ["senzaCorrezioni", "giudici", "settimane", "minimo"])) return bad(`gradini.soglie.${step}: { senzaCorrezioni, settimane, minimo } (per il gradino 4: giudici).`);
        const t: StepThresholdOverride = {};
        const ratio = raw.senzaCorrezioni ?? raw.giudici;
        if (ratio !== undefined) {
          if (!num(ratio, 0.5, 1)) return bad(`gradini.soglie.${step}: la soglia è una parte da 0,5 a 1.`);
          t.ratio = ratio as number;
        }
        if (raw.settimane !== undefined) {
          if (!int(raw.settimane, 1, WEEKS_LOOKED)) return bad(`gradini.soglie.${step}.settimane: da 1 a ${WEEKS_LOOKED} (le settimane che Unbundle legge).`);
          t.weeks = raw.settimane as number;
        }
        if (raw.minimo !== undefined) {
          if (!int(raw.minimo, 1, 100_000)) return bad(`gradini.soglie.${step}.minimo: da 1 a 100.000.`);
          t.minimum = raw.minimo as number;
        }
        stepThresholds[step] = t;
      }
    }
  }
  const alertThresholds: Partial<Record<SettableAlertThreshold, number>> = {};
  if (body.allarmi !== undefined && body.allarmi !== null) {
    if (!isRecord(body.allarmi)) return bad("allarmi: un oggetto soglia → valore.");
    for (const [key, value] of Object.entries(body.allarmi)) {
      if (!(SETTABLE_ALERT_THRESHOLDS as readonly string[]).includes(key)) return bad(`allarmi.${key}: le soglie sono ${SETTABLE_ALERT_THRESHOLDS.join(", ")}.`);
      const [min, max] = ALERT_THRESHOLD_RANGES[key as SettableAlertThreshold];
      if (!num(value, min, max)) return bad(`allarmi.${key}: da ${min} a ${max}.`);
      alertThresholds[key as SettableAlertThreshold] = value as number;
    }
  }
  const judges: JudgeSetting[] = [];
  if (body.giudici !== undefined && body.giudici !== null) {
    if (!Array.isArray(body.giudici) || body.giudici.length > L.judgesMax) return bad(`giudici: al massimo ${L.judgesMax}.`);
    const seen = new Set<string>();
    for (const [i, raw] of body.giudici.entries()) {
      const at = `giudici[${i}]`;
      if (!isRecord(raw) || unknownField(raw, ["chiave", "domanda", "soglia", "critico", "tuttaLUscita"])) return bad(`${at}: { chiave, domanda, soglia, critico, tuttaLUscita }.`);
      if (typeof raw.chiave !== "string" || !JUDGE_KEY_RE.test(raw.chiave) || seen.has(raw.chiave)) return bad(`${at}.chiave: la chiave della rubrica, una volta sola.`);
      seen.add(raw.chiave);
      const question = teamLine(raw.domanda, L.judgeQuestion, `${at}.domanda`);
      if (!question.ok) return question;
      if (!question.value) return bad(`${at}.domanda: la domanda del giudice, per esempio «Il prezzo ha la sua fonte?».`);
      if (!num(raw.soglia, 0.5, 1)) return bad(`${at}.soglia: una parte da 0,5 a 1.`);
      judges.push({ key: raw.chiave, question: question.value, threshold: raw.soglia as number, critical: raw.critico === true, wholeOutput: raw.tuttaLUscita === true });
    }
  }
  const benefits: string[] = [];
  if (body.misure !== undefined && body.misure !== null) {
    if (!isRecord(body.misure) || unknownField(body.misure, ["benefici"])) return bad("misure: { benefici }.");
    const list = body.misure.benefici;
    if (list !== undefined && list !== null) {
      if (!Array.isArray(list) || list.length > L.benefitsMax) return bad(`misure.benefici: al massimo ${L.benefitsMax}.`);
      for (const b of list) {
        if (typeof b !== "string" || !/^[a-z][a-z0-9_]{0,59}$/.test(b)) return bad("misure.benefici: le chiavi dei benefici dello use case.");
        if (!benefits.includes(b)) benefits.push(b);
      }
    }
  }
  const traceBase =
    body.tracce === undefined || body.tracce === null
      ? null
      : typeof body.tracce === "string" && body.tracce.length <= L.traceBase && TRACE_BASE_RE.test(body.tracce) && traceHostOk(hostOfUrl(body.tracce))
        ? body.tracce
        : undefined;
  if (traceBase === undefined) return bad("tracce: dove si aprono le tracce del caso, solo https:// verso il nome dello strumento (mai un indirizzo IP o un nome locale).");
  return ok({ caseCode, commit: body.commit, templateVersion, recipe, profile, fallbackStep, targetStep, limits, stepThresholds, alertThresholds, judges, benefits, traceBase });
}

/** L'host di un indirizzo, o "" se non si legge. */
function hostOfUrl(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

// ─── La ricetta del progetto ─────────────────────────────────────────

export interface RecipeStep {
  titolo: string;
  fisso: boolean;
}

export interface ProjectRecipe {
  key: string;
  version: number;
  name: string;
  steps: RecipeStep[];
}

/**
 * (Ricette, modello 1.12.0) Le stesse regole dei testi della ricetta nel modello (`strumenti/lib/ricette.mjs`): oltre a
 * quelle di `teamLine`, niente asterisco seguito da barra, che chiude un commento (i titoli entrano nei commenti del codice
 * del caso; un asterisco o una barra da soli vanno bene), e niente `, $, " e \ (la shell li legge anche tra le virgolette
 * doppie). Così il nome e i passi della ricetta, che tornano alla CLI con `setup <ID>`, non diventano mai un comando. Le
 * altre scelte del progetto non hanno questa regola: le protegge quella della skill «imposta» (`"$(cat <file>)"`).
 * Vale quando la ricetta si scrive: `recipeFromRow` non ricontrolla quelle già salvate.
 */
const RECIPE_SHELL_CHARS = /[`$"\\]/;
function recipeLine(v: unknown, max: number, label: string): Parsed<string | null> {
  const line = teamLine(v, max, label);
  if (!line.ok || !line.value) return line;
  if (line.value.includes("*/")) return bad(`${label}: niente «*/».`);
  if (RECIPE_SHELL_CHARS.test(line.value)) return bad(`${label}: niente \`, $, " e \\ (per le parole tra virgolette, «…»).`);
  return line;
}

/** La ricetta scelta nell'impostazione (`unbundle setup <ID> dettagli`), o null per «nessuna». */
export function parseRecipe(value: unknown): Parsed<ProjectRecipe | null> {
  if (value === null) return ok(null);
  if (!isRecord(value) || unknownField(value, ["chiave", "versione", "nome", "passi"])) return bad("ricetta: { chiave, versione, nome, passi }, o null.");
  if (typeof value.chiave !== "string" || !RECIPE_KEY_RE.test(value.chiave)) return bad("ricetta.chiave: come rispondi (minuscole, cifre e -).");
  if (!int(value.versione, 1, 999)) return bad("ricetta.versione: un intero da 1 a 999.");
  const name = recipeLine(value.nome, L.recipeName, "ricetta.nome");
  if (!name.ok) return name;
  if (!name.value) return bad("ricetta.nome: il nome della ricetta.");
  if (!Array.isArray(value.passi) || value.passi.length === 0 || value.passi.length > L.recipeStepsMax) return bad(`ricetta.passi: da 1 a ${L.recipeStepsMax}.`);
  const steps: RecipeStep[] = [];
  for (const [i, raw] of value.passi.entries()) {
    if (!isRecord(raw) || unknownField(raw, ["titolo", "fisso"])) return bad(`ricetta.passi[${i}]: { titolo, fisso }.`);
    const title = recipeLine(raw.titolo, L.recipeStepTitle, `ricetta.passi[${i}].titolo`);
    if (!title.ok) return title;
    if (!title.value) return bad(`ricetta.passi[${i}].titolo: il titolo del passo.`);
    steps.push({ titolo: title.value, fisso: raw.fisso === true });
  }
  return ok({ key: value.chiave, version: value.versione as number, name: name.value, steps });
}

/** La ricetta letta dal database (`recipe_steps`), o null se non è una ricetta valida. */
export function recipeFromRow(row: { key: unknown; version: unknown; name: unknown; steps: unknown }): ProjectRecipe | null {
  if (typeof row.key !== "string" || row.version === null || row.version === undefined || typeof row.name !== "string" || !Array.isArray(row.steps)) return null;
  const version = Number(row.version);
  if (!Number.isInteger(version)) return null;
  const steps = row.steps.filter(isRecord).map((s) => ({ titolo: String(s.titolo ?? ""), fisso: s.fisso === true })).filter((s) => s.titolo);
  return { key: row.key, version, name: row.name, steps };
}
