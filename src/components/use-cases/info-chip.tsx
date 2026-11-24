import { INFO_PROGRESS_PARAM, INFO_PROGRESS_STATES, INFO_PROGRESS_TEXT, type InfoProgressState, type InfoProgressView } from "@/lib/use-cases/info-progress";

/**
 * Il filtro «Informazioni» della pagina (SPEC §P2.8, §P2.10.3–5): lo stato calcolato delle schede, solo per i
 * revisori, in «Altri filtri». Non è una fase. (Rilascio 5, §10.3) Nelle righe e nelle card il chip non c'è più: c'è
 * lo stato del referente (`referent-chip.tsx`).
 */
export interface InfoFilterOption {
  value: string;
  label: string;
}

/**
 * Le voci del filtro «Informazioni» della pagina: gli stati che hanno almeno una scheda, nell'ordine
 * di `INFO_PROGRESS_STATES`, più quello scelto nell'indirizzo anche se nessuna scheda lo ha più.
 * Vuoto: il campo non si mostra. Mai per persona: è lo stato delle schede.
 */
export function infoFilterOptions(info: Readonly<Record<string, InfoProgressView>> | null | undefined, selected: InfoProgressState | null): InfoFilterOption[] {
  if (!info) return [];
  const present = new Map<InfoProgressState, InfoProgressView>();
  for (const view of Object.values(info)) if (!present.has(view.state)) present.set(view.state, view);
  return INFO_PROGRESS_STATES.filter((state) => present.has(state) || state === selected).map((state) => ({
    value: INFO_PROGRESS_PARAM[state],
    label: present.get(state)?.option ?? INFO_PROGRESS_TEXT.states[state].option,
  }));
}
