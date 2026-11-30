/**
 * L'API dell'agente (rilascio 8.3a; docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md §2.1, §3): gli errori, i limiti e le
 * risposte di `/api/agente/*`, senza il database. Le risposte d'errore sono `{ errore: { codice, messaggio } }`, con il
 * messaggio in italiano da mostrare com'è, come la CLI e la CI. Mai una persona nelle risposte.
 *
 * Modulo puro: import relativi `.ts`.
 */

/** I limiti per chiave (§2): 1.200 letture e 3.600 scritture l'ora; il corpo al massimo 64 KB, come la CLI. */
export const AGENT_ROUTE_LIMITS = Object.freeze({
  readsPerHour: 1200,
  writesPerHour: 3600,
  bodyBytes: 64 * 1024,
});

/** Quanto l'agente tiene lo stato prima di rileggerlo (D4). */
export const AGENT_STATE_MAX_AGE_SECONDS = 30;

/**
 * (Revisione del modello 1.9.0) Con l'area spenta per il workspace della chiave: tra quanto riprovare. Il modello 1.9.0 legge
 * `area_spenta` come «Unbundle non risponde» (il gradino di riserva, al più il 2), mentre 401 `chiave` e 404 `non_trovato`
 * fermano l'agente.
 */
export const AGENT_AREA_OFF_RETRY_SECONDS = 300;

/** Gli errori dell'API dell'agente, con lo stato HTTP e il messaggio. */
export const AGENT_ERRORS = Object.freeze({
  chiave: Object.freeze({ status: 401, message: "Chiave dell'agente mancante, scaduta o revocata: chiedine una nuova a Lateral Space." }),
  chiave_nell_indirizzo: Object.freeze({ status: 400, message: "La chiave non va mai nell'indirizzo: è stata bloccata. Serve una chiave nuova." }),
  non_trovato: Object.freeze({ status: 404, message: "Questo caso non è quello della chiave." }),
  area_spenta: Object.freeze({ status: 503, message: "Unbundle non è attivo per questo workspace: riprova più tardi." }),
  esecuzione_sconosciuta: Object.freeze({ status: 409, message: "Questa esecuzione non è ancora arrivata a Unbundle: manda prima la sintesi." }),
  troppe_richieste: Object.freeze({ status: 429, message: "Troppe richieste: riprova tra poco." }),
  non_disponibile: Object.freeze({ status: 503, message: "Unbundle non riceve ancora l'esercizio: riprova tra qualche minuto." }),
  metodo: Object.freeze({ status: 405, message: "Metodo non ammesso." }),
  origine: Object.freeze({ status: 403, message: "L'API dell'agente non si usa da un browser." }),
  json: Object.freeze({ status: 415, message: "Serve un corpo JSON." }),
  troppo_grande: Object.freeze({ status: 413, message: "La richiesta è troppo grande." }),
  // (Revisione) L'MCP dell'agente: una richiesta JSON-RPC alla volta (un batch passerebbe molte scritture con un solo giro del limite).
  batch: Object.freeze({ status: 400, message: "Una richiesta JSON-RPC alla volta: niente batch." }),
});
export type AgentErrorCode = keyof typeof AGENT_ERRORS;
