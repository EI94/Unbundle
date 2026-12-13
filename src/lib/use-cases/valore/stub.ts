/**
 * Gli stub del contratto della 8.3b (B1): le funzioni che i pacchetti B2-B5 scriveranno esistono già con la loro firma,
 * così ogni pacchetto compila e prova contro le firme degli altri prima che arrivino. Nessuno stub è chiamato da un percorso
 * vivo dell'app.
 *
 * - {@link notYet}: una funzione interna di un pacchetto, non ancora scritta. Lancia, con il pacchetto e il nome.
 * - {@link stubbed}: una cucitura fra pacchetti che deve rispondere neutro finché il suo pacchetto non c'è (le voci di «Da
 *   fare per te» vuote, la coda delle proposte assente): chi integra (B4) la può chiamare da subito.
 *
 * Quando l'ultimo stub è sostituito, questo modulo si cancella (B6 lo controlla: `grep -rn "notYet(\|stubbed(" src`).
 * Modulo puro: nessun import.
 */

/** I pacchetti della 8.3b dopo B1. */
export type ValorePackage = "B2" | "B3" | "B4" | "B5";

export class NotYetImplemented extends Error {
  readonly pkg: ValorePackage;
  readonly fn: string;
  constructor(pkg: ValorePackage, fn: string) {
    super(`8.3b ${pkg}: ${fn} non è ancora scritta (stub di B1, docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md).`);
    this.name = "NotYetImplemented";
    this.pkg = pkg;
    this.fn = fn;
  }
}

/** Una funzione del contratto che il suo pacchetto deve ancora scrivere: lancia sempre. */
export function notYet(pkg: ValorePackage, fn: string, ...args: unknown[]): never {
  void args;
  throw new NotYetImplemented(pkg, fn);
}

/** Una cucitura che risponde neutro finché il suo pacchetto non la scrive: «usa» i parametri senza fare niente. */
export function stubbed(...args: unknown[]): void {
  void args;
}
