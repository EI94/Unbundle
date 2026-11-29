"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ActionMenu, type ActionMenuItem } from "@/components/uc/ui/action-menu";
import { notifyDone } from "@/components/ui-10/toast";
import { createAgentKeyAction, revokeAgentKeyAction, rotateAgentKeyAction, type AgentKeyShown } from "@/lib/actions/use-case-esercizio";
import type { UcActionResult } from "@/lib/actions/uc-action-context";
import { AGENT_KEY_TEXT } from "@/lib/use-cases/esercizio/text";

/**
 * La chiave dell'agente di un caso (rilascio 8.3a, A0), solo per chi la gestisce (Lateral Space: il responsabile del caso o
 * chi gestisce il workspace): «Collega l'agente» › «Crea la chiave», «Ruota la chiave», «Revoca la chiave», con le finestre
 * dell'app e la finestra con la chiave, come la chiave della CI.
 *
 * - **La chiave si vede una volta**: arriva solo nella risposta di «Crea» e «Ruota» e resta qui finché non si tocca «Fatto».
 *   Mai nell'indirizzo, in un log o in un avviso; ricaricando la pagina non c'è più. Un tocco fuori non chiude la finestra.
 * - Pulsanti bordati: il pulsante pieno della pagina è il prossimo passo. «Revoca» è rosso solo nella sua conferma.
 */

type Ask = "collega" | "ruota" | "revoca";

const K = AGENT_KEY_TEXT;
const DAY = new Intl.DateTimeFormat("it-IT", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Rome" });

export function AgentKeyActions({ workspaceId, caseId, code, runsUrl, primary, menu }: { workspaceId: string; caseId: string; code: string; runsUrl: string; primary: "collega" | "rinnova" | "ruota" | null; menu: readonly ("ruota" | "revoca")[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<(AgentKeyShown & { rotated: boolean }) | null>(null);

  function open(next: Ask) {
    setError(null);
    setAsk(next);
  }

  function confirm(kind: Ask) {
    setError(null);
    start(async () => {
      let result: UcActionResult<AgentKeyShown> | UcActionResult<{ revoked: number }>;
      try {
        result = kind === "revoca" ? await revokeAgentKeyAction(workspaceId, caseId) : kind === "ruota" ? await rotateAgentKeyAction(workspaceId, caseId) : await createAgentKeyAction(workspaceId, caseId);
      } catch {
        setError("Non è stato possibile: riprova tra poco.");
        return;
      }
      if (!result.ok) {
        setError(result.message);
        router.refresh();
        return;
      }
      setAsk(null);
      notifyDone(result.message ?? "Fatto.");
      if (kind !== "revoca") setShown({ ...(result.data as AgentKeyShown), rotated: kind === "ruota" });
      router.refresh();
    });
  }

  const items: ActionMenuItem[] = menu.map((action) => (action === "ruota" ? { label: K.rotate, onSelect: () => open("ruota") } : { label: K.revoke, onSelect: () => open("revoca") }));
  const failure = error ? (
    <p role="alert" className="rounded-md border border-uc-rosso bg-uc-rosso-bg px-3 py-2 text-sm break-words">
      {error}
    </p>
  ) : null;
  const onOpenChange = (next: boolean) => {
    if (!next) {
      setAsk(null);
      setError(null);
    }
  };
  const primaryLabel = primary === "collega" ? K.connect : primary === "rinnova" ? K.renew : primary === "ruota" ? K.rotate : null;

  return (
    <div data-slot="agent-key-actions" className="flex shrink-0 items-center gap-2">
      {primaryLabel ? (
        <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" disabled={pending} onClick={() => open(primary === "ruota" ? "ruota" : "collega")}>
          {primaryLabel}
        </Button>
      ) : null}
      <ActionMenu items={items} label={`${K.title}: altre azioni`} />
      <ConfirmDialog open={ask === "collega"} onOpenChange={onOpenChange} title={K.connectTitle(code)} description={K.connectBody} confirmLabel={K.create} pending={pending} onConfirm={() => confirm("collega")}>
        {failure}
      </ConfirmDialog>
      <ConfirmDialog open={ask === "ruota"} onOpenChange={onOpenChange} title={K.rotateTitle(code)} description={K.rotateBody} confirmLabel={K.rotateButton} pending={pending} onConfirm={() => confirm("ruota")}>
        {failure}
      </ConfirmDialog>
      <ConfirmDialog open={ask === "revoca"} onOpenChange={onOpenChange} title={K.revokeTitle(code)} description={K.revokeBody} confirmLabel={K.revokeButton} destructive pending={pending} onConfirm={() => confirm("revoca")}>
        {failure}
      </ConfirmDialog>
      <Dialog
        open={shown !== null}
        disablePointerDismissal
        onOpenChange={(next) => {
          if (!next) setShown(null);
        }}
      >
        {shown ? (
          <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
            <AgentKeyShownBody code={code} keyValue={shown.key} expiresAt={shown.expiresAt} rotated={shown.rotated} runsUrl={runsUrl} />
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}

/** La finestra con la chiave: il titolo, «Copiala adesso», il campo con «Copia», dove metterla, fino a quando vale, «Fatto». */
export function AgentKeyShownBody({ code, keyValue, expiresAt, rotated, runsUrl }: { code: string; keyValue: string; expiresAt: string; rotated: boolean; runsUrl: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(keyValue);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div data-slot="agent-key-shown" className="grid min-w-0 gap-4">
      <DialogHeader>
        <DialogTitle>{K.shownTitle(code, rotated)}</DialogTitle>
        <DialogDescription>{K.shownOnce}</DialogDescription>
      </DialogHeader>
      <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
        <input
          type="text"
          readOnly
          value={keyValue}
          aria-label={K.title}
          autoComplete="off"
          spellCheck={false}
          onFocus={(event) => event.currentTarget.select()}
          className="min-h-11 w-full min-w-0 rounded-md border bg-muted px-2 font-mono text-base outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:min-h-9 sm:text-sm"
        />
        <Button type="button" variant="outline" className="min-h-11 shrink-0 sm:min-h-9" onClick={copy}>
          {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
          {copied ? K.copied : K.copy}
        </Button>
      </div>
      <p className="text-sm break-words">{rotated ? K.whereRotated : K.where(runsUrl)}</p>
      <p className="text-xs text-muted-foreground">{K.validity(DAY.format(new Date(expiresAt)))}</p>
      <DialogFooter>
        <DialogClose render={<Button type="button" className="h-11 sm:h-8" />}>{K.done}</DialogClose>
      </DialogFooter>
    </div>
  );
}
