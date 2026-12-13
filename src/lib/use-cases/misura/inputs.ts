/**
 * B2 «Misura del mese»: i corpi delle richieste (il contratto, §B2).
 *
 * - `POST /api/rispondi/[token]/misura` ({@link parseMeasureAnswer}): un oggetto stretto (un campo fuori elenco è un errore),
 *   `mese` `AAAA-MM`, `beneficio` come `BENEFIT_KEY_RE`, `risposta` fra `si`, `meno`, `piu`, `non_so`, `euro`; i numeri
 *   nei limiti di `MEASURE_LIMITS` (lavoro intero da 0 a 100.000.000, minuti da 0 a 100.000 con due decimali, euro da 0 a
 *   1.000.000.000); con `meno` o `piu` almeno uno fra `lavoro` e `minutiAdesso`; con `euro` la cifra.
 * - `GET /api/cli/misura?caso=&mese=` ({@link parseMeasureMonth}): `mese` facoltativo, `AAAA-MM`, mai nel futuro.
 * - Mai testo libero: la risposta del referente è fatta solo di tocchi e numeri.
 * - (B2) Un rifiuto dice il campo (`field`) e la regola (`message`, «campo: regola»), da mostrare com'è: la pagina lo mette
 *   sotto il campo, la rotta lo manda come `issues`. I minuti e gli euro si arrotondano a due decimali (come le colonne);
 *   il lavoro è un intero.
 *
 * Modulo puro.
 */
import type { MonthCode, RispondiMisuraBody } from "../valore/contract.ts";
import { BENEFIT_KEY_RE, MEASURE_LIMITS, MEASURE_MONTH_RE } from "../valore/vocab.ts";
import { previousMonth, romeMonth } from "./calc.ts";

/** (B2) Un rifiuto con il campo: si usa anche come `Parsed` (il campo è in più). */
export type MeasureRefusal = { ok: false; field: string; message: string };
export type MeasureParsed<T> = { ok: true; value: T } | MeasureRefusal;

const bad = (field: string, rule: string): MeasureRefusal => ({ ok: false, field, message: `${field}: ${rule}` });

const it = (n: number) => new Intl.NumberFormat("it-IT", { useGrouping: "always", maximumFractionDigits: 0 }).format(n);

/** I campi ammessi per ogni risposta. */
const FIELDS: Readonly<Record<RispondiMisuraBody["risposta"], readonly string[]>> = Object.freeze({
  si: ["mese", "beneficio", "risposta", "minutiAdesso"],
  meno: ["mese", "beneficio", "risposta", "lavoro", "minutiAdesso"],
  piu: ["mese", "beneficio", "risposta", "lavoro", "minutiAdesso"],
  non_so: ["mese", "beneficio", "risposta"],
  euro: ["mese", "beneficio", "risposta", "euro"],
});

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const round2 = (n: number) => Math.round(n * 100) / 100;
const numberIn = (v: unknown, max: number): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max ? v : null);

/** Il corpo di `POST /api/rispondi/[token]/misura`, o il campo e la regola (in italiano, da mostrare com'è). */
export function parseMeasureAnswer(body: unknown): MeasureParsed<RispondiMisuraBody> {
  if (!isRecord(body)) return bad("risposta", "una risposta sulla misura.");
  const answer = body.risposta;
  if (typeof answer !== "string" || !Object.prototype.hasOwnProperty.call(FIELDS, answer)) return bad("risposta", "una fra «Sì», «Di meno», «Di più», «Non so» o la cifra in euro.");
  const risposta = answer as RispondiMisuraBody["risposta"];
  const extra = Object.keys(body).find((key) => !FIELDS[risposta].includes(key));
  if (extra) return bad(/^[A-Za-z]{1,20}$/.test(extra) ? extra : "risposta", "questo campo non serve con questa risposta.");
  const mese = body.mese;
  if (typeof mese !== "string" || !MEASURE_MONTH_RE.test(mese)) return bad("mese", "il mese della misura, AAAA-MM.");
  const beneficio = body.beneficio;
  if (typeof beneficio !== "string" || !BENEFIT_KEY_RE.test(beneficio)) return bad("beneficio", "la voce della misura.");
  const month = mese as MonthCode;
  const minutes = (): MeasureParsed<number | undefined> => {
    if (body.minutiAdesso === undefined || body.minutiAdesso === null) return { ok: true, value: undefined };
    const n = numberIn(body.minutiAdesso, MEASURE_LIMITS.minutesMax);
    return n === null ? bad("minutiAdesso", `i minuti, da 0 a ${it(MEASURE_LIMITS.minutesMax)}.`) : { ok: true, value: round2(n) };
  };
  switch (risposta) {
    case "non_so":
      return { ok: true, value: { mese: month, beneficio, risposta } };
    case "euro": {
      const euro = numberIn(body.euro, MEASURE_LIMITS.valueEurMax);
      if (euro === null) return bad("euro", `la cifra in euro, da 0 a ${it(MEASURE_LIMITS.valueEurMax)}.`);
      return { ok: true, value: { mese: month, beneficio, risposta, euro: round2(euro) } };
    }
    case "si": {
      const m = minutes();
      if (!m.ok) return m;
      return { ok: true, value: m.value === undefined ? { mese: month, beneficio, risposta } : { mese: month, beneficio, risposta, minutiAdesso: m.value } };
    }
    case "meno":
    case "piu": {
      const m = minutes();
      if (!m.ok) return m;
      let lavoro: number | undefined;
      if (body.lavoro !== undefined && body.lavoro !== null) {
        const n = numberIn(body.lavoro, MEASURE_LIMITS.workMax);
        if (n === null || !Number.isInteger(n)) return bad("lavoro", `un numero intero, da 0 a ${it(MEASURE_LIMITS.workMax)}.`);
        lavoro = n;
      }
      if (lavoro === undefined && m.value === undefined) return bad("lavoro", "con «Di meno» o «Di più» servono il lavoro o i minuti di adesso.");
      return {
        ok: true,
        value: { mese: month, beneficio, risposta, ...(lavoro === undefined ? {} : { lavoro }), ...(m.value === undefined ? {} : { minutiAdesso: m.value }) },
      };
    }
  }
}

/** `mese` di `GET /api/cli/misura`: null se manca (l'ultimo mese con una misura), un errore se non è un mese passato. */
export function parseMeasureMonth(raw: string | null, now: Date): MeasureParsed<MonthCode | null> {
  const value = raw?.trim() ?? "";
  if (!value) return { ok: true, value: null };
  if (!MEASURE_MONTH_RE.test(value)) return bad("mese", "il mese come AAAA-MM, per esempio 2027-03.");
  const last = previousMonth(romeMonth(now));
  if (value > last) return bad("mese", `un mese passato: l'ultimo che si misura è ${last}.`);
  return { ok: true, value: value as MonthCode };
}
