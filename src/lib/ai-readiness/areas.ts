/**
 * Le aree aziendali predefinite di una rilevazione AI Readiness (docs/ai-readiness/AREE-PREDEFINITE.md, Parte A).
 *
 * - **Dove stanno:** in `scoringConfig.areas` della rilevazione (D4: per rilevazione), senza tabelle nuove: l'interruttore
 *   «Usa aree predefinite» (RF-1), «Consenti "Un'altra area"» (RF-3), l'elenco ordinato con un id fisso per area (RF-2) e
 *   le aree libere segnate «Trasversale» (RF-7).
 * - **Come si legge l'area di una persona:** dal suo campo di sempre, `organization_unit`, confrontato con l'elenco senza
 *   distinguere maiuscole, minuscole e spazi (`normalizeAreaName`). Un nome dell'elenco: quell'area. Vuoto: «Trasversale»
 *   (la «Scheda per i referenti» senza area, RF-5). Un nome segnato «Trasversale»: «Trasversale». Ogni altro testo: «Da
 *   abbinare», con il suo testo (RF-7). «Trasversale» e «Da abbinare» restano nei risultati generali e non sono mai
 *   un'area della lettura per area.
 * - **Spento** (o acceso senza aree): `placeArea` dice null e tutto va come prima (CA-1).
 *
 * Modulo puro: lo usano il server, i componenti e i test.
 */

export const AREAS_CONFIG_KEY = "areas";
/** D3: al massimo 30 aree. */
export const AREAS_MAX = 30;
/** RF-2: un nome al massimo di 60 caratteri. */
export const AREA_NAME_MAX = 60;

export interface ReadinessArea {
  id: string;
  name: string;
}

export interface ReadinessAreasConfig {
  /** RF-1 «Usa aree predefinite». */
  enabled: boolean;
  /** RF-3 «Consenti "Un'altra area"». */
  allowOther: boolean;
  /** RF-2: l'ordine è quello mostrato. */
  list: ReadinessArea[];
  /** RF-7: le aree libere segnate «Trasversale», normalizzate. */
  transversal: string[];
}

export const EMPTY_AREAS: ReadinessAreasConfig = Object.freeze({ enabled: false, allowOther: false, list: [], transversal: [] }) as ReadinessAreasConfig;

const ID = /^[a-z0-9]{6,32}$/;

/**
 * «  Sales   Team » → «sales team». Il confronto si fa solo qui, in JavaScript: il database sposta le grafie esatte che
 * questo confronto trova (`areaSpellings`), perché il suo `lower()` dipende dalla collazione (in C, «QUALITÀ» resta
 * «qualitÀ»).
 */
export function normalizeAreaName(name: string | null | undefined): string {
  return typeof name === "string" ? name.replace(/\s+/g, " ").trim().toLowerCase() : "";
}

/** Il nome come si scrive: senza spazi in più. */
export function cleanAreaName(name: string): string {
  return name.replace(/\s+/g, " ").trim();
}

/** La configurazione salvata, letta con prudenza: un valore strano vale «spento». */
export function areasConfigOf(scoringConfig: unknown): ReadinessAreasConfig {
  const root = scoringConfig && typeof scoringConfig === "object" && !Array.isArray(scoringConfig) ? (scoringConfig as Record<string, unknown>) : {};
  const raw = root[AREAS_CONFIG_KEY];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...EMPTY_AREAS, list: [], transversal: [] };
  const value = raw as Record<string, unknown>;
  const seen = new Set<string>();
  const list: ReadinessArea[] = [];
  for (const item of Array.isArray(value.list) ? value.list : []) {
    if (!item || typeof item !== "object") continue;
    const id = (item as Record<string, unknown>).id;
    const name = (item as Record<string, unknown>).name;
    if (typeof id !== "string" || !ID.test(id) || typeof name !== "string") continue;
    const clean = cleanAreaName(name).slice(0, AREA_NAME_MAX);
    const key = normalizeAreaName(clean);
    if (!key || seen.has(key) || list.length >= AREAS_MAX) continue;
    seen.add(key);
    list.push({ id, name: clean });
  }
  const transversal = [...new Set((Array.isArray(value.transversal) ? value.transversal : []).filter((x): x is string => typeof x === "string").map(normalizeAreaName).filter(Boolean))];
  return { enabled: value.enabled === true, allowOther: value.allowOther === true, list, transversal };
}

/** Le aree valgono solo accese e con almeno un'area. */
export function areasActive(cfg: ReadinessAreasConfig | null | undefined): cfg is ReadinessAreasConfig {
  return Boolean(cfg && cfg.enabled && cfg.list.length > 0);
}

/** Il valore da salvare in `scoringConfig.areas`. */
export function areasConfigValue(cfg: ReadinessAreasConfig): Record<string, unknown> {
  return { enabled: cfg.enabled, allowOther: cfg.allowOther, list: cfg.list.map(({ id, name }) => ({ id, name })), transversal: [...cfg.transversal] };
}

export type AreaPlacement = { kind: "area"; id: string; name: string } | { kind: "trasversale" } | { kind: "da_abbinare"; key: string; label: string };

/** Dove sta una persona, con le aree accese; null con le aree spente (tutto come prima). */
export function placeArea(unit: string | null | undefined, cfg: ReadinessAreasConfig | null | undefined): AreaPlacement | null {
  if (!areasActive(cfg)) return null;
  const key = normalizeAreaName(unit);
  if (!key) return { kind: "trasversale" };
  const area = cfg.list.find((a) => normalizeAreaName(a.name) === key);
  if (area) return { kind: "area", id: area.id, name: area.name };
  if (cfg.transversal.includes(key)) return { kind: "trasversale" };
  return { kind: "da_abbinare", key, label: cleanAreaName(unit ?? "") };
}

/** Il valore di «Trasversale (nessuna area)» nei menu del gestore. */
export const AREA_TRANSVERSAL = "trasversale";
/** Il valore di un'area dell'elenco nei menu del gestore: `area:<id>`. */
export const areaChoice = (id: string) => `area:${id}`;

/** Un'area dell'elenco da un valore di menu (`area:<id>`) o dal suo nome (maiuscole e spazi a parte). */
export function areaByChoice(value: string, cfg: ReadinessAreasConfig): ReadinessArea | null {
  if (value.startsWith("area:")) return cfg.list.find((a) => a.id === value.slice(5)) ?? null;
  const key = normalizeAreaName(value);
  return key ? (cfg.list.find((a) => normalizeAreaName(a.name) === key) ?? null) : null;
}

const CHOICE_ID = /^area:([a-z0-9]{6,32})$/;

/**
 * RF-4: l'area scelta all'avvio dal link per tutti, con l'elenco di adesso. Il menu manda `area:<id>`: una rinomina non
 * lo tocca. Spente: null (tutto come prima), tranne un `area:<id>` di un menu disegnato quando erano accese, che vale il
 * nome salvato. Accese: un'area dell'elenco; un nome di un menu disegnato prima dell'accensione (`fromMenu`) se è
 * nell'elenco, altrimenti `stale`; il testo di «Un'altra area», se consentita (arriva da abbinare). Gli errori: `stale`
 * (l'elenco è cambiato: si sceglie di nuovo), `pick` (scegli dall'elenco), `other` (scrivi l'area). Mai «Da abbinare»
 * per una voce di un menu vecchio.
 */
export function openStartArea(
  value: string,
  cfg: ReadinessAreasConfig | null | undefined,
  fromMenu = false,
): { ok: true; unit: string } | { ok: false; error: "pick" | "other" | "stale" } | null {
  const id = CHOICE_ID.exec(value)?.[1] ?? null;
  const saved = cfg?.list ?? [];
  if (!areasActive(cfg)) {
    if (!id) return null;
    const kept = saved.find((a) => a.id === id);
    return kept ? { ok: true, unit: kept.name } : { ok: false, error: "stale" };
  }
  if (id) {
    const area = cfg.list.find((a) => a.id === id);
    return area ? { ok: true, unit: area.name } : { ok: false, error: "stale" };
  }
  const key = normalizeAreaName(value);
  const named = key ? cfg.list.find((a) => normalizeAreaName(a.name) === key) : undefined;
  if (named) return { ok: true, unit: named.name };
  if (fromMenu) return { ok: false, error: "stale" };
  if (!cfg.allowOther) return { ok: false, error: "pick" };
  const text = cleanAreaName(value);
  return text.length >= 2 ? { ok: true, unit: text.slice(0, 255) } : { ok: false, error: "other" };
}

/**
 * RF-5: l'area di un invito personale con le aree accese. Spente: null (il testo libero di sempre). Accese: un'area
 * dell'elenco; per la «Scheda per i referenti» (`internal`) anche nessuna, «Trasversale» (CA-8); per gli altri percorsi
 * l'area è obbligatoria (D6: la sceglie il gestore).
 */
export function inviteArea(value: string, track: string, cfg: ReadinessAreasConfig | null | undefined): { ok: true; unit: string | null } | { ok: false } | null {
  if (!areasActive(cfg)) return null;
  if (value === AREA_TRANSVERSAL || !value.trim()) return track === "internal" ? { ok: true, unit: null } : { ok: false };
  const area = areaByChoice(value, cfg);
  return area ? { ok: true, unit: area.name } : { ok: false };
}

/** RF-2: incollando più righe, un'area per riga (le righe vuote non contano). */
export function parseAreaLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map(cleanAreaName)
    .filter(Boolean);
}

export const AREA_ERRORS = Object.freeze({
  none: "Indica almeno un'area.",
  empty: "Scrivi il nome dell'area.",
  tooLong: (max: number) => `Al massimo ${max} caratteri per area.`,
  duplicate: (name: string) => `«${name}» c'è già (maiuscole e minuscole non contano).`,
  tooMany: (max: number) => `Al massimo ${max} aree.`,
  last: "Lascia almeno un'area, oppure spegni le aree predefinite.",
  destination: "Questa area ha risposte o inviti: scegli prima dove spostarli.",
  changed: "Le aree sono cambiate nel frattempo: riprova.",
  unknown: "Area non trovata.",
  pick: "Scegli un'area dall'elenco.",
  freeText: "Scrivi l'area o il team.",
  assessment: "Rilevazione non trovata.",
  person: "Persona non trovata.",
  /**
   * (Decisione del titolare: si blocca quando rivela) «Cambia area» per chi ha già risposto, e il motivo sotto il menu:
   * quale gruppo cambierebbe (decisione del titolare, 12/12/2026: i messaggi spiegano).
   */
  reveals: "Ora non si può: il punteggio di un'area cambierebbe solo per questa persona e si capirebbe il suo. Si può spostare chi non ha ancora risposto.",
  /** (RB-2, P6) Lo stesso quando a cambiare sarebbero i conteggi di una domanda a scelta limitata ad alcune aree. */
  revealsChoice: "Ora non si può: i conteggi di una domanda a scelta cambierebbero solo per questa persona e si capirebbe che cosa ha scelto. Si può spostare chi non ha ancora risposto.",
  /** (P6) Il motivo nel menu di «Cambia area», quando alcune scelte sono spente per un'area e altre per una domanda. */
  revealsBoth: "Ora non si può: il punteggio di un'area o i conteggi di una domanda a scelta cambierebbero solo per questa persona, e si capirebbe la sua risposta. Si può spostare chi non ha ancora risposto.",
  /**
   * Lo stesso per i cambi dell'elenco (accendere o spegnere, rinominare, abbinare, eliminare verso un'altra area): quante
   * persone, e che cosa si può fare invece. (P6) `choice`: a cambiare sarebbero i conteggi di una domanda a scelta.
   */
  revealsChange: (op: string, people: number, enabled = true, choice = false) =>
    `Ora non si può: ${
      choice
        ? `i conteggi di una domanda a scelta cambierebbero solo per ${people === 1 ? "questa persona" : `queste ${people.toLocaleString("it-IT")} persone`} e si capirebbe che cosa ${people === 1 ? "ha" : "hanno"} scelto`
        : `il punteggio di un'area cambierebbe solo per ${people === 1 ? "questa persona" : `queste ${people.toLocaleString("it-IT")} persone`} e si capirebbe ${people === 1 ? "il suo" : "il loro"}`
    }. ${
      op === "match" || op === "new_from_unmatched"
        ? "Si può farne una nuova area o segnarla «Trasversale»."
        : op === "delete_move"
          ? "Si può eliminarla verso «Da abbinare»."
          : op === "rename"
            ? enabled
              ? "Si può scegliere un altro nome."
              : "L'area tiene il nome di adesso; quello nuovo si può usare dalla prossima rilevazione."
            : op === "options" && !enabled
              ? "Le aree predefinite restano accese per questa rilevazione."
              : "Questa rilevazione tiene la lettura di adesso; le aree predefinite si possono usare dalla prossima, anche copiando questo elenco con «Copia da un'altra rilevazione»."
    }`,
  retry: "Le risposte sono cambiate nel frattempo: riprova.",
});

/** Gli esiti delle azioni, per l'avviso breve. */
export const AREA_DONE = Object.freeze({ saved: "Aree salvate.", person: "Area salvata." });

export type AreaCheck = { ok: true; names: string[] } | { ok: false; error: string };

/**
 * Nomi nuovi da aggiungere a un elenco (RF-2): ognuno pulito, non vuoto, al massimo 60 caratteri, mai un doppione (fra
 * loro o con l'elenco, maiuscole e minuscole a parte), e in tutto al massimo 30 aree.
 */
export function checkNewAreaNames(existing: readonly ReadinessArea[], names: readonly string[]): AreaCheck {
  const clean = names.map(cleanAreaName);
  if (clean.length === 0) return { ok: false, error: AREA_ERRORS.none };
  const seen = new Set(existing.map((a) => normalizeAreaName(a.name)));
  for (const name of clean) {
    if (!name) return { ok: false, error: AREA_ERRORS.empty };
    if (name.length > AREA_NAME_MAX) return { ok: false, error: AREA_ERRORS.tooLong(AREA_NAME_MAX) };
    const key = normalizeAreaName(name);
    if (seen.has(key)) return { ok: false, error: AREA_ERRORS.duplicate(name) };
    seen.add(key);
  }
  if (existing.length + clean.length > AREAS_MAX) return { ok: false, error: AREA_ERRORS.tooMany(AREAS_MAX) };
  return { ok: true, names: clean };
}

/** Un nome nuovo per un'area dell'elenco (RF-2): le stesse regole, senza contare l'area stessa. */
export function checkAreaRename(list: readonly ReadinessArea[], areaId: string, name: string): AreaCheck {
  const others = list.filter((a) => a.id !== areaId);
  if (others.length === list.length) return { ok: false, error: AREA_ERRORS.unknown };
  const check = checkNewAreaNames(others, [name]);
  return check.ok ? { ok: true, names: check.names } : check;
}

/** Un id fisso per un'area nuova: 12 caratteri, minuscole e cifre. */
export function newAreaId(random: () => string = () => crypto.randomUUID()): string {
  return random().replace(/-/g, "").slice(0, 12).toLowerCase();
}

/** RF-6: l'avviso, non bloccante, quando le risposte attese per area stanno sotto la soglia. */
export function areaThresholdWarning(i: { expected: number | null; areas: number; threshold: number }): string | null {
  if (!i.expected || i.expected <= 0 || i.areas <= 0) return null;
  if (i.expected / i.areas >= i.threshold) return null;
  return `Con ${i.expected.toLocaleString("it-IT")} risposte attese e ${i.areas.toLocaleString("it-IT")} ${i.areas === 1 ? "area" : "aree"}, è probabile che alcune aree restino sotto soglia.`;
}

/**
 * Le grafie salvate che la lettura mette in un'area (`key`, normalizzata): «Qualità», «QUALITÀ», «qualità ». Rinominare,
 * abbinare o eliminare verso un'area sposta proprio queste persone, con lo stesso confronto con cui le si conta.
 */
export function areaSpellings(people: readonly { unit: string | null }[], key: string): string[] {
  return [...new Set(people.map((person) => person.unit).filter((unit): unit is string => typeof unit === "string" && normalizeAreaName(unit) === key))];
}

/** Una persona della rilevazione, per i conteggi: il suo campo area, se ha inviato le risposte, se è un invito personale. */
export interface AreaPerson {
  unit: string | null;
  submitted: boolean;
  /** Un invito personale (con l'email), non chi è partito dal link per tutti. */
  invited: boolean;
}

export interface AreaCount {
  responses: number;
  invites: number;
  /** Tutte le persone collegate (inviti e link per tutti): un'area collegata non si elimina senza destinazione. */
  people: number;
}

export interface AreaGroup extends AreaCount {
  key: string;
  label: string;
}

export interface AreasSummary {
  areas: Array<ReadinessArea & AreaCount>;
  /** RF-7: le aree libere da abbinare, con i loro conteggi, dalla più numerosa. */
  unmatched: AreaGroup[];
  transversal: AreaCount;
}

const zero = (): AreaCount => ({ responses: 0, invites: 0, people: 0 });
const add = (count: AreaCount, p: AreaPerson) => {
  count.people++;
  if (p.submitted) count.responses++;
  if (p.invited) count.invites++;
};

/**
 * I conteggi per il gestore (RF-2, RF-7): ogni area dell'elenco, nell'ordine; le aree libere «Da abbinare» con il testo
 * più usato; «Trasversale». Le aree contano anche spente, se c'è un elenco: così chi accende vede subito che cosa resta da
 * abbinare.
 */
export function summarizeAreas(people: readonly AreaPerson[], cfg: ReadinessAreasConfig): AreasSummary {
  const forReading: ReadinessAreasConfig = { ...cfg, enabled: true };
  const areas = cfg.list.map((a) => ({ ...a, ...zero() }));
  const byId = new Map(areas.map((a) => [a.id, a]));
  const unmatched = new Map<string, AreaGroup & { spellings: Map<string, number> }>();
  const transversal = zero();
  for (const person of people) {
    const placed = cfg.list.length ? placeArea(person.unit, forReading) : normalizeAreaName(person.unit) ? { kind: "da_abbinare" as const, key: normalizeAreaName(person.unit), label: cleanAreaName(person.unit ?? "") } : { kind: "trasversale" as const };
    if (!placed) continue;
    if (placed.kind === "area") add(byId.get(placed.id)!, person);
    else if (placed.kind === "trasversale") add(transversal, person);
    else {
      const group = unmatched.get(placed.key) ?? { key: placed.key, label: placed.label, ...zero(), spellings: new Map<string, number>() };
      add(group, person);
      group.spellings.set(placed.label, (group.spellings.get(placed.label) ?? 0) + 1);
      unmatched.set(placed.key, group);
    }
  }
  const groups = [...unmatched.values()].map(({ spellings, ...group }) => ({
    ...group,
    // Il testo più usato, a parità il primo in ordine alfabetico: «Tecnica» e «TECNICA» sono un gruppo solo.
    label: [...spellings.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "it"))[0][0],
  }));
  groups.sort((a, b) => b.responses - a.responses || b.people - a.people || a.label.localeCompare(b.label, "it"));
  return { areas, unmatched: groups, transversal };
}

/** L'etichetta di una persona con le aree accese: l'area, «Trasversale» o «Da abbinare: testo». */
export function areaLabel(placement: AreaPlacement): string {
  if (placement.kind === "area") return placement.name;
  if (placement.kind === "trasversale") return "Trasversale";
  return `Da abbinare: ${placement.label}`;
}

// ── I cambi dell'elenco (le azioni li scrivono così come sono: `applyAreaPlan`) ──────────────────────────────────────

/**
 * Un cambio pronto da scrivere: l'elenco nuovo e, se serve, le persone da spostare nella stessa istruzione (da un'area,
 * normalizzata, a un nome). `op` va nel registro. Oppure l'errore, con il campo a cui appartiene.
 */
export type AreaPlan =
  | { ok: true; op: string; after: ReadinessAreasConfig; move: { fromKey: string; toName: string } | null; message: string }
  | { ok: false; error: string; field?: string };

const planned = (op: string, after: ReadinessAreasConfig, move: { fromKey: string; toName: string } | null = null): AreaPlan => ({ ok: true, op, after, move, message: AREA_DONE.saved });
const refused = (error: string, field?: string): AreaPlan => ({ ok: false, error, field });

/** RF-1, RF-3: «Usa aree predefinite» e «Consenti "Un'altra area"». Acceso senza aree non si salva (CA-2). */
export function planOptions(current: ReadinessAreasConfig, input: { enabled: boolean; allowOther: boolean }): AreaPlan {
  const enabled = input.enabled === true;
  if (enabled && current.list.length === 0) return refused(AREA_ERRORS.none, "areas");
  return planned("options", { ...current, enabled, allowOther: input.allowOther === true });
}

/** RF-2: una o più aree, una per riga (anche incollate), in fondo all'elenco. Un nome segnato «Trasversale» ne esce. */
export function planAdd(current: ReadinessAreasConfig, text: string, id: () => string = newAreaId): AreaPlan {
  const check = checkNewAreaNames(current.list, parseAreaLines(typeof text === "string" ? text : ""));
  if (!check.ok) return refused(check.error, "areas");
  const keys = new Set(check.names.map(normalizeAreaName));
  return planned("add", {
    ...current,
    list: [...current.list, ...check.names.map((name) => ({ id: id(), name }))],
    transversal: current.transversal.filter((key) => !keys.has(key)),
  });
}

/** RF-2, RF-7: un nome nuovo, che vale per tutte le risposte e gli inviti collegati. */
export function planRename(current: ReadinessAreasConfig, areaId: string, name: string): AreaPlan {
  const area = current.list.find((a) => a.id === areaId);
  if (!area) return refused(AREA_ERRORS.unknown);
  const check = checkAreaRename(current.list, areaId, typeof name === "string" ? name : "");
  if (!check.ok) return refused(check.error, "name");
  const next = check.names[0];
  return planned("rename", { ...current, list: current.list.map((a) => (a.id === areaId ? { ...a, name: next } : a)) }, { fromKey: normalizeAreaName(area.name), toName: next });
}

/** RF-2: l'ordine del menu, una posizione su o giù. */
export function planMove(current: ReadinessAreasConfig, areaId: string, direction: "su" | "giu"): AreaPlan {
  const list = [...current.list];
  const at = list.findIndex((a) => a.id === areaId);
  if (at < 0) return refused(AREA_ERRORS.unknown);
  const to = direction === "su" ? at - 1 : at + 1;
  if (to < 0 || to >= list.length) return planned("move", current);
  [list[at], list[to]] = [list[to], list[at]];
  return planned("move", { ...current, list });
}

/** La destinazione «Da abbinare» di un'area eliminata. */
export const AREA_UNMATCHED = "da_abbinare";

/**
 * RF-7, CA-10: un'area senza persone collegate si elimina subito; con persone, prima si sceglie la destinazione: un'altra
 * area (le persone ci passano) o «Da abbinare» (restano con il nome di prima, da abbinare). Nessuna risposta si cancella.
 * L'ultima area con le aree accese resta: prima si spengono.
 */
export function planDelete(current: ReadinessAreasConfig, summary: AreasSummary, areaId: string, destination: string | null): AreaPlan {
  const area = current.list.find((a) => a.id === areaId);
  if (!area) return refused(AREA_ERRORS.unknown);
  const list = current.list.filter((a) => a.id !== areaId);
  if (current.enabled && list.length === 0) return refused(AREA_ERRORS.last);
  const after = { ...current, list };
  const linked = summary.areas.find((a) => a.id === areaId)?.people ?? 0;
  if (linked === 0) return planned("delete", after);
  if (destination === AREA_UNMATCHED) return planned("delete_unmatched", after);
  const target = list.find((a) => a.id === destination);
  if (!target) return refused(AREA_ERRORS.destination, "destination");
  return planned("delete_move", after, { fromKey: normalizeAreaName(area.name), toName: target.name });
}

/**
 * RF-7: un'area libera «Da abbinare» (`key`, normalizzata). `area:<id>`: le sue persone prendono quell'area. `nuova`: ne
 * nasce un'area nuova, in fondo, con il testo più usato. `trasversale`: resta nei risultati generali, senza area (CA-7).
 */
export function planResolve(current: ReadinessAreasConfig, summary: AreasSummary, key: string, resolution: string, id: () => string = newAreaId): AreaPlan {
  const norm = normalizeAreaName(key);
  const group = summary.unmatched.find((g) => g.key === norm);
  if (!group) return refused(AREA_ERRORS.changed);
  if (resolution === AREA_TRANSVERSAL) return planned("transversal", { ...current, transversal: [...new Set([...current.transversal, norm])] });
  if (resolution === "nuova") {
    const check = checkNewAreaNames(current.list, [group.label]);
    if (!check.ok) return refused(check.error);
    return planned("new_from_unmatched", { ...current, list: [...current.list, { id: id(), name: check.names[0] }] });
  }
  const target = resolution.startsWith("area:") ? areaByChoice(resolution, current) : null;
  if (!target) return refused(AREA_ERRORS.unknown);
  return planned("match", current, { fromKey: norm, toName: target.name });
}

/** D4: le aree di un'altra rilevazione dello stesso workspace, in fondo e nello stesso ordine; quelle che ci sono già si saltano. */
export function planCopy(current: ReadinessAreasConfig, source: readonly ReadinessArea[], id: () => string = newAreaId): AreaPlan {
  const have = new Set(current.list.map((a) => normalizeAreaName(a.name)));
  const names = source.map((a) => a.name).filter((name) => !have.has(normalizeAreaName(name)));
  if (names.length === 0) return planned("copy", current);
  const check = checkNewAreaNames(current.list, names);
  if (!check.ok) return refused(check.error);
  const keys = new Set(check.names.map(normalizeAreaName));
  return planned("copy", {
    ...current,
    list: [...current.list, ...check.names.map((name) => ({ id: id(), name }))],
    transversal: current.transversal.filter((key) => !keys.has(key)),
  });
}

/**
 * RF-5: l'area di un invito già creato, dalla riga in «Raccolta», anche dopo la risposta. Spente: il testo scritto (almeno
 * 2 caratteri). Accese: un'area dell'elenco (`area:<id>`) o «Trasversale» (nessuna area).
 */
export function planRespondentArea(current: ReadinessAreasConfig, value: string): { ok: true; unit: string | null } | { ok: false; error: string } {
  const raw = typeof value === "string" ? value : "";
  if (areasActive(current)) {
    if (raw === AREA_TRANSVERSAL) return { ok: true, unit: null };
    const target = areaByChoice(raw, current);
    return target ? { ok: true, unit: target.name } : { ok: false, error: AREA_ERRORS.pick };
  }
  const text = cleanAreaName(raw);
  return text.length >= 2 ? { ok: true, unit: text.slice(0, 255) } : { ok: false, error: AREA_ERRORS.freeText };
}

// ── «Cambia area» per chi ha già risposto (decisione del titolare: si blocca quando renderebbe riconoscibile un punteggio) ──

/**
 * Il gruppo della lettura per area in cui sta una persona, cioè dove il suo punteggio può comparire. Accese: l'area
 * dell'elenco (`area:<id>`); «Trasversale» e «Da abbinare» non sono mai un'area (null). Spente: il team di prima, dal
 * testo scritto (`team:<testo>`, «Non specificata» se vuoto), come lo raggruppa `aggregateScores`.
 */
export function readingGroup(unit: string | null | undefined, cfg: ReadinessAreasConfig | null | undefined): string | null {
  if (areasActive(cfg)) {
    const placed = placeArea(unit, cfg);
    return placed?.kind === "area" ? areaChoice(placed.id) : null;
  }
  return `team:${unit?.trim() || "Non specificata"}`;
}

/** Le risposte inviate per gruppo della lettura (`readingGroup`). */
export function answeredByGroup(people: readonly { unit: string | null; answered: boolean }[], cfg: ReadinessAreasConfig | null | undefined): Map<string, number> {
  const counts = new Map<string, number>();
  for (const person of people) {
    if (!person.answered) continue;
    const group = readingGroup(person.unit, cfg);
    if (group) counts.set(group, (counts.get(group) ?? 0) + 1);
  }
  return counts;
}

/**
 * (Decisione del titolare: «si blocca quando rivela») La forma corta del controllo unico (`regroupingReveals`) per chi
 * sposta persone da un gruppo `from` a un gruppo `to` senza cambiare altro: il menu di «Cambia area» la usa per non
 * ricontare tutto a ogni scelta (i test la confrontano con il controllo unico, persona per persona e scelta per scelta).
 * Rivela quando la partenza si vede prima e dopo (risposte − moved ≥ soglia) o l'arrivo ha già la soglia; null
 * («Trasversale», «Da abbinare», un team che non si vede) non si vede mai. Le scritture passano sempre dal controllo unico.
 */
export function moveRevealsScore(i: { moved: number; from: string | null; to: string | null; counts: ReadonlyMap<string, number>; threshold: number }): boolean {
  if (i.moved <= 0 || i.moved >= i.threshold || i.from === i.to) return false;
  const fromShowsBoth = i.from !== null && (i.counts.get(i.from) ?? 0) - i.moved >= i.threshold;
  const toShowsBoth = i.to !== null && (i.counts.get(i.to) ?? 0) >= i.threshold;
  return fromShowsBoth || toShowsBoth;
}

export interface MovePerson {
  id: string;
  unit: string | null;
  answered: boolean;
  /**
   * (P6) Le domande a scelta aggiunte in cui conta, nelle risposte inviate (id): almeno una scelta che la domanda ha
   * ancora, come la contano i risultati (`countedChoices`).
   */
  choices?: readonly string[];
}

/** (RB-2, P6) Una domanda a scelta aggiunta, per il controllo: le aree (id) a cui è limitata; vuoto: tutti. */
export interface ChoiceScope {
  id: string;
  areaIds: readonly string[];
}

/**
 * (RB-2, P6) Chi entra nei conteggi di una domanda a scelta: con le aree accese e la domanda limitata, chi sta adesso in
 * una delle sue aree («Trasversale» e «Da abbinare» mai); con le aree spente, o senza limiti, tutti. Un'area eliminata
 * non comprende più nessuno.
 */
export function inChoiceScope(unit: string | null | undefined, cfg: ReadinessAreasConfig | null | undefined, areaIds: readonly string[]): boolean {
  if (!areasActive(cfg) || areaIds.length === 0) return true;
  const placed = placeArea(unit, cfg);
  return placed?.kind === "area" && areaIds.includes(placed.id);
}

// ── La soglia del controllo (decisione del titolare: si blocca quando rivela) ────────────────────────────────────────

/** La chiave di `scoringConfig` con la soglia più bassa in vigore dalla prima risposta inviata (`thresholdFloorOf`). */
export const THRESHOLD_FLOOR_KEY = "thresholdFloor";

/**
 * La soglia più bassa in vigore dalla prima risposta inviata, com'è salvata (`scoringConfig.thresholdFloor`): un intero da
 * 1 in su. null quando non c'è (la soglia non è cambiata da quando ci sono risposte inviate, o è cambiata prima di questo
 * controllo) o è un valore strano.
 */
export function thresholdFloorOf(scoringConfig: unknown): number | null {
  const root = scoringConfig && typeof scoringConfig === "object" && !Array.isArray(scoringConfig) ? (scoringConfig as Record<string, unknown>) : {};
  const raw = root[THRESHOLD_FLOOR_KEY];
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 1 ? raw : null;
}

/**
 * La soglia del controllo unico (`regroupingReveals`) e del menu di «Cambia area»: la più bassa fra quella di adesso e la
 * più bassa in vigore dalla prima risposta inviata (`floor`). Chi ha visto i risultati con la soglia bassa li ricorda:
 * con k = 3 «Vendite» si vede con 4 persone; si alza k a 50, si sposta una persona (a 50 nessun gruppo si vede), si
 * riabbassa a 3 e «Vendite» dice 3: la differenza sarebbe la persona spostata. Il controllo fa come se la soglia fosse la
 * più bassa usata. I risultati si vedono sempre con la soglia di adesso.
 */
export function regroupThreshold(current: number, floor: number | null): number {
  return floor !== null && floor < current ? floor : current;
}

/**
 * La soglia più bassa da salvare quando la soglia passa da `current` a `next`. Con almeno una risposta inviata: la più
 * bassa fra quella salvata (se non c'è, la soglia di prima), la soglia di prima e la nuova; la soglia di prima conta
 * anche quando una salvata c'è, perché il codice di prima (un ritorno indietro) può averla abbassata senza scriverlo.
 * Senza risposte inviate resta com'è: nessun gruppo si è ancora visto, la soglia si sposta libera. Abbassare e alzare la
 * soglia restano permessi.
 */
export function nextThresholdFloor(i: { submitted: boolean; stored: number | null; current: number; next: number }): number | null {
  if (!i.submitted) return i.stored;
  return Math.min(i.stored ?? i.current, i.current, i.next);
}

/**
 * Lo spostamento di una persona verso `toUnit` (null: nessuna area), con le risposte di adesso e la soglia del controllo
 * (`regroupThreshold`).
 */
export function respondentMoveCheck(i: {
  people: readonly MovePerson[];
  respondentId: string;
  toUnit: string | null;
  config: ReadinessAreasConfig;
  threshold: number;
  /** (P6) Le domande a scelta aggiunte: i loro conteggi sono gruppi che si vedono anche loro. */
  questions?: readonly ChoiceScope[];
}): { ok: true } | { ok: false; reason: "missing" | "reveals"; question?: string } {
  const person = i.people.find((p) => p.id === i.respondentId);
  if (!person) return { ok: false, reason: "missing" };
  // Il controllo unico; per una persona sola è la regola di `moveRevealsScore` (la sua partenza o il suo arrivo che si
  // vedono prima e dopo), che il menu usa per fare prima.
  const questions = i.questions ?? [];
  const check = regroupingReveals({ people: i.people, unitAfter: (p) => (p.id === person.id ? i.toUnit : p.unit), before: i.config, after: i.config, threshold: i.threshold, questions: { before: questions, after: questions } });
  return check.ok ? { ok: true } : { ok: false, reason: "reveals", ...(check.question ? { question: check.question } : {}) };
}

/**
 * (Decisione del titolare: si blocca quando rivela) Il controllo unico di ogni scrittura che può cambiare come si
 * raggruppano, nella lettura per area, le persone che hanno già risposto: «Cambia area», rinominare, accendere o
 * spegnere, abbinare, eliminare, aggiungere o copiare aree, «Fanne una nuova area», «Trasversale». Con le risposte di
 * adesso e la soglia del controllo k (`regroupThreshold`: la più bassa fra quella di adesso e quella più bassa in vigore
 * dalla prima risposta inviata), i gruppi della lettura prima e dopo sono insiemi di persone; un gruppo si vede quando è un gruppo
 * della lettura («Trasversale», «Da abbinare» e un team che non si vede mai) con almeno k risposte. Si rifiuta quando un
 * gruppo che si vede prima e uno che si vede dopo, qualunque (chi guarda può confrontare «Sales» prima con «Vendite»
 * dopo), differiscono per almeno una e al massimo k − 1 persone: la differenza è il loro punteggio. Insiemi uguali vanno;
 * con k ≤ 1 niente si rifiuta. Restituisce la differenza più piccola che rivela (quante persone).
 *
 * (RB-2, P6) Anche i conteggi di ogni domanda a scelta aggiunta sono un gruppo che si vede: chi ha risposto a quella
 * domanda (`choices`: almeno una scelta che i risultati contano) e sta nelle sue aree (`inChoiceScope`), quando sono
 * almeno k. Si confronta con lo stesso gruppo della stessa domanda dall'altra parte (le aree della domanda prima e dopo,
 * `questions`; chi conta dopo, `choicesAfter`, quando lo stesso salvataggio cambia anche le opzioni della domanda): la
 * differenza sarebbero le scelte di chi entra o esce. Mai con un'area o con un'altra domanda: misurano altro. A parità
 * vince l'area; `question` dice la domanda quando la differenza più piccola è la sua.
 */
export function regroupingReveals(i: {
  people: readonly MovePerson[];
  unitAfter: (person: MovePerson) => string | null;
  before: ReadinessAreasConfig;
  after: ReadinessAreasConfig;
  threshold: number;
  questions?: { before: readonly ChoiceScope[]; after: readonly ChoiceScope[] };
  /** (P6) Le domande a scelta in cui una persona conta dopo il cambio; senza, le stesse di prima (`choices`). */
  choicesAfter?: (person: MovePerson) => readonly string[] | undefined;
}): { ok: true } | { ok: false; people: number; question?: string } {
  const k = i.threshold;
  if (k <= 1) return { ok: true };
  const sizeBefore = new Map<string, number>();
  const sizeAfter = new Map<string, number>();
  const shared = new Map<string, Map<string, number>>();
  for (const person of i.people) {
    if (!person.answered) continue;
    const a = readingGroup(person.unit, i.before);
    const b = readingGroup(i.unitAfter(person), i.after);
    if (a !== null) sizeBefore.set(a, (sizeBefore.get(a) ?? 0) + 1);
    if (b !== null) sizeAfter.set(b, (sizeAfter.get(b) ?? 0) + 1);
    if (a !== null && b !== null) {
      const row = shared.get(a) ?? new Map<string, number>();
      row.set(b, (row.get(b) ?? 0) + 1);
      shared.set(a, row);
    }
  }
  // Due gruppi senza nessuno in comune differiscono per almeno 2k persone: contano solo le coppie che ne condividono.
  let smallest = Infinity;
  for (const [a, row] of shared) {
    const sizeA = sizeBefore.get(a) ?? 0;
    if (sizeA < k) continue;
    for (const [b, both] of row) {
      const sizeB = sizeAfter.get(b) ?? 0;
      if (sizeB < k) continue;
      const delta = sizeA + sizeB - 2 * both;
      if (delta >= 1 && delta <= k - 1) smallest = Math.min(smallest, delta);
    }
  }
  // L'unione: un gruppo G che si vede da una parte e i gruppi che si vedono dall'altra e stanno tutti dentro G (U). Chi
  // guarda può sommarli: G meno U è il punteggio di chi resta fuori. «Sales» 5 + «SALES» 5 prima, l'area «Sales» 11 dopo:
  // l'undicesima persona. Nei due versi; i gruppi di una parte sono disgiunti, quindi |U| è la somma delle loro misure.
  const inside = (outer: Map<string, number>, inner: Map<string, number>, both: (g: string, h: string) => number) => {
    for (const [g, sizeG] of outer) {
      if (sizeG < k) continue;
      let union = 0;
      for (const [h, sizeH] of inner) if (sizeH >= k && both(g, h) === sizeH) union += sizeH;
      const left = sizeG - union;
      if (union > 0 && left >= 1 && left <= k - 1) smallest = Math.min(smallest, left);
    }
  };
  inside(sizeAfter, sizeBefore, (after, before) => shared.get(before)?.get(after) ?? 0);
  inside(sizeBefore, sizeAfter, (before, after) => shared.get(before)?.get(after) ?? 0);
  // (P6) Ogni domanda a scelta: un gruppo per parte, quindi basta la coppia (l'unione è la coppia stessa).
  let choice = Infinity;
  let question: string | null = null;
  const scopesAfter = new Map((i.questions?.after ?? []).map((q) => [q.id, q]));
  const after = new Map(i.people.map((person) => [person, i.choicesAfter ? i.choicesAfter(person) : person.choices]));
  for (const scope of i.questions?.before ?? []) {
    const next = scopesAfter.get(scope.id);
    // Una domanda che nasce o sparisce non si confronta con niente: si vede da una parte sola.
    if (!next) continue;
    let sizeB = 0;
    let sizeA = 0;
    let both = 0;
    for (const person of i.people) {
      if (!person.answered) continue;
      const inB = Boolean(person.choices?.includes(scope.id)) && inChoiceScope(person.unit, i.before, scope.areaIds);
      const inA = Boolean(after.get(person)?.includes(scope.id)) && inChoiceScope(i.unitAfter(person), i.after, next.areaIds);
      if (inB) sizeB++;
      if (inA) sizeA++;
      if (inB && inA) both++;
    }
    if (sizeB < k || sizeA < k) continue;
    const delta = sizeB + sizeA - 2 * both;
    if (delta >= 1 && delta <= k - 1 && delta < choice) {
      choice = delta;
      question = scope.id;
    }
  }
  if (smallest !== Infinity && smallest <= choice) return { ok: false, people: smallest };
  if (choice !== Infinity && question) return { ok: false, people: choice, question };
  return { ok: true };
}

/**
 * Per il menu di «Cambia area» (aree accese): le scelte in cui ogni persona che ha risposto non si può spostare ora,
 * «Trasversale (nessuna area)» compresa, come valori del menu, con la soglia del controllo (`regroupThreshold`, la stessa
 * della scrittura). Le cifre si contano una volta per tutta la pagina.
 */
export function blockedMoveChoices(people: readonly MovePerson[], config: ReadinessAreasConfig, threshold: number, questions: readonly ChoiceScope[] = []): Map<string, string[]> {
  return new Map([...blockedMoves(people, config, threshold, questions)].map(([id, b]) => [id, b.choices]));
}

/** Perché una scelta di «Cambia area» è spenta: il punteggio di un'area, i conteggi di una domanda a scelta, o tutti e due. */
export type BlockedWhy = "score" | "choice" | "both";

/**
 * (P6) `blockedMoveChoices` con il perché, per il motivo sotto il menu (`AREA_ERRORS.reveals`, `revealsChoice`,
 * `revealsBoth`; decisione del titolare, 12/12/2026: i messaggi spiegano). Per le domande a scelta aggiunte
 * (`questions`) la forma corta è la stessa di `moveRevealsScore`: chi esce dai conteggi di una domanda che ha n risposte
 * nelle sue aree rivela se n − 1 ≥ k; chi entra, se n ≥ k (i test la confrontano con il controllo unico, persona per
 * persona e scelta per scelta).
 */
export function blockedMoves(people: readonly MovePerson[], config: ReadinessAreasConfig, threshold: number, questions: readonly ChoiceScope[] = []): Map<string, { choices: string[]; why: BlockedWhy }> {
  const blocked = new Map<string, { choices: string[]; why: BlockedWhy }>();
  if (!areasActive(config)) return blocked;
  const counts = answeredByGroup(people, config);
  const targets: Array<{ value: string; group: string | null; unit: string | null }> = [
    { value: AREA_TRANSVERSAL, group: null, unit: null },
    ...config.list.map((area) => ({ value: areaChoice(area.id), group: areaChoice(area.id), unit: area.name })),
  ];
  const population = new Map(questions.map((q) => [q.id, people.filter((p) => p.answered && p.choices?.includes(q.id) && inChoiceScope(p.unit, config, q.areaIds)).length]));
  const choiceReveals = (person: MovePerson, toUnit: string | null) =>
    threshold > 1 &&
    questions.some((q) => {
      if (!person.choices?.includes(q.id)) return false;
      const was = inChoiceScope(person.unit, config, q.areaIds);
      const will = inChoiceScope(toUnit, config, q.areaIds);
      if (was === will) return false;
      const n = population.get(q.id) ?? 0;
      return was ? n - 1 >= threshold : n >= threshold;
    });
  for (const person of people) {
    if (!person.answered) continue;
    const from = readingGroup(person.unit, config);
    let score = false;
    let choice = false;
    const choices: string[] = [];
    for (const t of targets) {
      const s = moveRevealsScore({ moved: 1, from, to: t.group, counts, threshold });
      // La stessa area: niente cambia, nemmeno per le domande.
      const c = !s && readingGroup(t.unit, config) !== from && choiceReveals(person, t.unit);
      if (s || c) choices.push(t.value);
      score ||= s;
      choice ||= c;
    }
    if (choices.length) blocked.set(person.id, { choices, why: score && choice ? "both" : choice ? "choice" : "score" });
  }
  return blocked;
}
