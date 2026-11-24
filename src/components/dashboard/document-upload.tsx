"use client";

import { CONTEXT_TEXT } from "@/lib/context/text";

/** La risposta di `POST /api/documents/upload` (rilascio 9a): il testo estratto non torna più al browser. */
interface UploadedDoc {
  id: string;
  sourceId: string;
  fileName: string;
  summary: string;
  textRead: boolean;
  ai: "ok" | "ok_mancante" | "non_serve";
}

/**
 * Che cosa dice il caricamento riuscito (rilascio 9a, RILASCIO-9a-COSTRUZIONE.md §6.3): senza l'ok ai sub-responsabili
 * il documento è salvato ma non letto con l'AI, e «Apri» porta a Impostazioni, dove si dà l'ok.
 */
export function uploadedNotice(doc: Pick<UploadedDoc, "fileName" | "ai">, workspaceId: string): { text: string; action: { label: string; href: string } | null } {
  if (doc.ai === "ok_mancante") {
    return {
      text: CONTEXT_TEXT.documents.savedNoConsent,
      action: { label: CONTEXT_TEXT.documents.openSettings, href: `/dashboard/${encodeURIComponent(workspaceId)}/settings#sub-responsabili` },
    };
  }
  return { text: `${doc.fileName} caricato e analizzato`, action: null };
}
