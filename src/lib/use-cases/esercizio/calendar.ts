/**
 * I giorni lavorativi dell'esercizio (rilascio 8.3a, §4.2 «L'ok aspetta da 3 giorni lavorativi»): il calendario unico di
 * Roma (`uc/calendar.ts`, feste comprese).
 *
 * Modulo puro: import relativi `.ts`.
 */
import { addCalendarDays, isWorkingDay, romeDate } from "../../uc/calendar.ts";

/** I giorni lavorativi di Roma passati da `from` a `to`: quelli dopo il giorno di `from`, fino al giorno di `to` compreso. */
export function workingDaysBetween(from: Date, to: Date): number {
  const end = romeDate(to);
  let day = romeDate(from);
  let n = 0;
  for (let guard = 0; guard < 400 && day < end; guard++) {
    day = addCalendarDays(day, 1);
    if (isWorkingDay(day)) n++;
  }
  return n;
}
