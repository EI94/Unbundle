import type { AiReadinessTemplateDefinition } from "./types";
import type { UseCaseBlock } from "./use-case-form";

/**
 * Documenti "da cliente" per le domande dell'assessment: un file per la
 * survey organizzazione e uno per le schede referenti, in PDF (impaginato
 * con gerarchia tipografica, bande di sezione e tabelle livelli) e in Excel
 * (workbook stilizzato). Sempre generati dal template effettivo
 * dell'assessment: ogni modifica alle domande si riflette al download.
 */

export type QuestionDocPayload = {
  assessmentName: string;
  displayName: string;
  anonymous: boolean;
  trackTitle: string;
  trackSubtitle: string;
  generatedAt: Date;
  definition: AiReadinessTemplateDefinition;
  /** (RB-2) Le aree della rilevazione: accese, le domande per alcune aree lo dicono. */
  areas?: ReadinessAreasConfig | null;
};

import { INK, ACCENT, GRAY, LIGHT, HAIR, esc, PdfBuilder, PAGE_W, PAGE_H, MARGIN, CONTENT_W } from "../documents/pdf.ts";
import { writeStyledXlsx, type StyledCell as Cell } from "../spreadsheet/write-styled.ts";
import { READINESS_TEXT } from "./dashboard-text.ts";
import type { ReadinessAreasConfig } from "./areas.ts";
import { isAddedChoice, isChoiceType, isScoredQuestion, questionAreasLabel } from "./choice.ts";
import type { AiReadinessQuestion } from "./types";

const CH = READINESS_TEXT.questions.choices;

function typeLabel(t: string) {
  return t === "scale"
    ? "Scala 1-5"
    : t === "single_choice"
      ? "Scelta singola"
      : t === "multi_choice"
        ? CH.multi
        : "Risposta aperta";
}

/** (RB-1, RB-2) Il tipo con i suoi segni: fuori dal punteggio, al massimo N scelte, solo per alcune aree. */
function typeMeta(question: AiReadinessQuestion, areas: ReadinessAreasConfig | null | undefined) {
  return [
    typeLabel(question.answerType),
    isAddedChoice(question) ? CH.unscored : null,
    question.maxChoices ? CH.maxShort(question.maxChoices) : null,
    questionAreasLabel(question.areaIds, areas),
  ]
    .filter(Boolean)
    .join("  ·  ");
}

/** (RB-1) Le opzioni di una domanda a scelta, con «Altro (specificare)» in fondo. */
function optionLabels(question: AiReadinessQuestion): string[] {
  if (!isChoiceType(question.answerType)) return [];
  return [...(question.options ?? []).map((o) => o.label), ...(question.allowOther ? [CH.otherLabel] : [])];
}

/** «12 domande a punteggio + 2 a scelta + 3 aperte». */
function questionCounts(questions: readonly AiReadinessQuestion[], words: { scored: string; choice: string; open: string }) {
  const scored = questions.filter(isScoredQuestion).length;
  const choice = questions.filter(isAddedChoice).length;
  const open = questions.filter((q) => q.answerType === "text").length;
  return { scored, choice, open, text: `${scored} ${words.scored}${choice ? ` + ${choice} ${words.choice}` : ""}${open ? ` + ${open} ${words.open}` : ""}` };
}

export function buildQuestionDocPdf(payload: QuestionDocPayload) {
  const doc = new PdfBuilder();
  const def = payload.definition;
  const counts = questionCounts(def.questions, { scored: "domande a punteggio", choice: CH.counted, open: "aperte" });
  const dateLabel = payload.generatedAt.toLocaleDateString("it-IT", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });

  // ── Testata ──
  const headH = 118;
  doc.rect(0, PAGE_W, headH, INK, PAGE_H);
  doc.rect(0, PAGE_W, 3.5, ACCENT, PAGE_H - headH + 3.5);
  doc.ops.push(
    `BT /F2 8.5 Tf ${[0.62, 0.75, 0.72].join(" ")} rg ${MARGIN} ${PAGE_H - 40} Td (${esc(`${payload.displayName.toUpperCase()}  ·  ${READINESS_TEXT.pageTitle.toUpperCase()}`)}) Tj ET`,
    `BT /F2 21 Tf 1 1 1 rg ${MARGIN} ${PAGE_H - 66} Td (${esc(payload.trackTitle)}) Tj ET`,
    `BT /F1 9.5 Tf ${[0.78, 0.82, 0.86].join(" ")} rg ${MARGIN} ${PAGE_H - 84} Td (${esc(payload.trackSubtitle)}) Tj ET`,
    `BT /F1 8 Tf ${[0.62, 0.67, 0.73].join(" ")} rg ${MARGIN} ${PAGE_H - 102} Td (${esc(`${payload.assessmentName}   ·   ${counts.text}   ·   ${payload.anonymous ? "Raccolta anonima" : "Raccolta nominativa"}   ·   ${dateLabel}`)}) Tj ET`
  );
  doc.y = PAGE_H - headH - 22;

  // ── Guida rapida ──
  doc.text("Come si risponde", { size: 9, font: "B", color: ACCENT, after: 1 });
  doc.text(
    "Per ogni domanda a punteggio si sceglie il livello da 1 a 5 che descrive meglio la situazione: ogni livello è spiegato. Se non si conosce la risposta è disponibile l'opzione «Non so / non applicabile». Le risposte si salvano automaticamente e si può riprendere in qualsiasi momento.",
    { size: 8.5, color: GRAY, after: 10 }
  );

  // ── Sezioni ──
  let n = 0;
  for (const section of def.sections) {
    const pillar = def.pillars.find((p) => p.id === section.pillarId);
    const questions = def.questions.filter((q) => q.sectionId === section.id);
    if (questions.length === 0) continue;

    doc.ensure(70);
    doc.spacer(6);
    doc.bandText(
      `${(pillar?.title ?? "").toUpperCase()}   —   ${section.title}`,
      { bg: INK, size: 10.5 }
    );
    if (section.description) {
      doc.text(section.description, { size: 8.5, font: "O", color: GRAY, after: 6 });
    }

    for (const question of questions) {
      n += 1;
      const levels = question.answerType === "scale" ? question.levels ?? [] : [];
      const options = optionLabels(question);
      const blockEstimate =
        26 +
        (question.description ? 22 : 0) +
        (levels.length + options.length) * 13 +
        (question.allowUnsure ? 13 : 0);
      doc.ensure(Math.min(blockEstimate, 300));

      // numero in accent + domanda in bold
      const numLabel = `${String(n).padStart(2, "0")}`;
      doc.ensure(16);
      doc.y -= 10.5;
      doc.ops.push(
        `BT /F2 10 Tf ${ACCENT.join(" ")} rg ${MARGIN} ${doc.y.toFixed(1)} Td (${numLabel}) Tj ET`
      );
      doc.y += 10.5;
      doc.text(`${question.label}${question.required ? " *" : ""}`, {
        size: 10,
        font: "B",
        x: MARGIN + 24,
        after: 0.5,
      });
      const meta = typeMeta(question, payload.areas);
      if (question.description) {
        doc.text(question.description, {
          size: 8.3,
          font: "O",
          color: GRAY,
          x: MARGIN + 24,
          after: 1,
        });
      }
      doc.text(meta, { size: 7.3, font: "B", color: ACCENT, x: MARGIN + 24, after: 3 });

      if (levels.length > 0) {
        for (const level of levels) {
          doc.ensure(13);
          // pallino numerato: quadratino chiaro + numero
          doc.rect(MARGIN + 24, 12, 10.5, LIGHT, doc.y + 1);
          doc.y -= 8.5;
          doc.ops.push(
            `BT /F2 7.5 Tf ${INK.join(" ")} rg ${MARGIN + 27.5} ${(doc.y + 0.5).toFixed(1)} Td (${level.value}) Tj ET`
          );
          doc.y += 8.5;
          doc.text(level.label, { size: 8.5, x: MARGIN + 42, after: 2.2 });
        }
        if (question.allowUnsure) {
          doc.ensure(13);
          doc.rect(MARGIN + 24, 12, 10.5, LIGHT, doc.y + 1);
          doc.y -= 8.5;
          doc.ops.push(
            `BT /F2 7.5 Tf ${GRAY.join(" ")} rg ${MARGIN + 27.5} ${(doc.y + 0.5).toFixed(1)} Td (?) Tj ET`
          );
          doc.y += 8.5;
          doc.text("Non so / non applicabile", {
            size: 8.5,
            font: "O",
            color: GRAY,
            x: MARGIN + 42,
            after: 2.2,
          });
        }
      }
      for (const option of options) {
        doc.ensure(13);
        doc.text(`•  ${option}`, { size: 8.5, x: MARGIN + 30, after: 2.2 });
      }
      if (question.answerType === "text") {
        doc.text("Spazio per una risposta libera.", {
          size: 8,
          font: "O",
          color: GRAY,
          x: MARGIN + 24,
          after: 2,
        });
      }
      doc.spacer(7);
    }
    doc.spacer(4);
  }

  doc.spacer(4);
  doc.hr();
  doc.text("* risposta obbligatoria", { size: 7.5, color: GRAY });

  return doc.finalize(`${payload.displayName} · ${payload.trackTitle} · ${dateLabel}`);
}

// ─── PDF modulo raccolta use case (OPIT-style) ─────────────────────────────

export type UseCaseFormDocPayload = {
  assessmentName: string;
  displayName: string;
  generatedAt: Date;
  blocks: UseCaseBlock[];
};

export function buildUseCaseFormPdf(payload: UseCaseFormDocPayload) {
  const doc = new PdfBuilder();
  const dateLabel = payload.generatedAt.toLocaleDateString("it-IT", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  const totalFields = payload.blocks.reduce(
    (sum, block) => sum + block.fields.length,
    0
  );

  // Testata
  const headH = 118;
  doc.rect(0, PAGE_W, headH, INK, PAGE_H);
  doc.rect(0, PAGE_W, 3.5, ACCENT, PAGE_H - headH + 3.5);
  doc.ops.push(
    `BT /F2 8.5 Tf ${[0.62, 0.75, 0.72].join(" ")} rg ${MARGIN} ${PAGE_H - 40} Td (${esc(payload.displayName.toUpperCase())}  ·  RACCOLTA USE CASE) Tj ET`,
    `BT /F2 21 Tf 1 1 1 rg ${MARGIN} ${PAGE_H - 66} Td (Modulo use case) Tj ET`,
    `BT /F1 9.5 Tf ${[0.78, 0.82, 0.86].join(" ")} rg ${MARGIN} ${PAGE_H - 84} Td (${esc("Come raccogliamo i casi d'uso con gli esperti di business, in tre passaggi.")}) Tj ET`,
    `BT /F1 8 Tf ${[0.62, 0.67, 0.73].join(" ")} rg ${MARGIN} ${PAGE_H - 102} Td (${esc(`${payload.assessmentName}   ·   ${totalFields} domande in 3 blocchi   ·   più casi per esperto   ·   ${dateLabel}`)}) Tj ET`
  );
  doc.y = PAGE_H - headH - 22;

  doc.text("Come funziona", { size: 9, font: "B", color: ACCENT, after: 1 });
  doc.text(
    "Chiediamo agli esperti di business di descrivere situazioni di lavoro reali dove l'AI potrebbe aiutare. Ogni caso si racconta in tre blocchi: il bisogno, com'è oggi (processo, persone, strumenti, dati) e come potrebbe cambiare. Non serve essere tecnici. Ogni persona può inviare più casi, uno alla volta.",
    { size: 8.5, color: GRAY, after: 12 }
  );

  let n = 0;
  for (const block of payload.blocks) {
    doc.ensure(60);
    doc.spacer(4);
    doc.bandText(block.title.toUpperCase(), { bg: INK, size: 10.5 });
    doc.text(block.subtitle, { size: 8.5, font: "O", color: GRAY, after: 6 });

    for (const field of block.fields) {
      n += 1;
      doc.ensure(40);
      doc.y -= 11;
      doc.ops.push(
        `BT /F2 10 Tf ${ACCENT.join(" ")} rg ${MARGIN} ${doc.y.toFixed(1)} Td (${String(n).padStart(2, "0")}) Tj ET`
      );
      doc.y += 11;
      doc.text(`${field.label}${field.required ? " *" : ""}`, {
        size: 10,
        font: "B",
        x: MARGIN + 24,
        after: 0.5,
      });
      if (field.help) {
        doc.text(field.help, {
          size: 8.3,
          font: "O",
          color: GRAY,
          x: MARGIN + 24,
          after: 1,
        });
      }
      if (field.type === "select" && field.options?.length) {
        doc.text(`Opzioni: ${field.options.join("  /  ")}`, {
          size: 8,
          font: "B",
          color: ACCENT,
          x: MARGIN + 24,
          after: 3,
        });
      } else {
        const meta =
          field.type === "number"
            ? "Numero indicativo"
            : field.type === "text"
              ? "Risposta breve"
              : "Risposta aperta";
        doc.text(meta, { size: 7.3, font: "B", color: ACCENT, x: MARGIN + 24, after: 1 });
        // riga vuota per la risposta a penna
        doc.ensure(16);
        doc.rect(MARGIN + 24, CONTENT_W - 24, 0.6, HAIR, doc.y - 6);
        doc.y -= 16;
      }
      doc.spacer(5);
    }
    doc.spacer(4);
  }

  doc.spacer(4);
  doc.hr();
  doc.text("* campo consigliato per iniziare bene l'analisi", { size: 7.5, color: GRAY });

  return doc.finalize(`${payload.displayName} · Modulo use case · ${dateLabel}`);
}

// ─── Excel ──────────────────────────────────────────────────────────────────

const XL_INK = "1A1F2E";
const XL_ACCENT = "067A6E";
const XL_LIGHT = "F1F5F4";
const XL_GRAY = "6B7280";

function headerCell(v: string): Cell {
  return {
    v,
    s: {
      font: { bold: true, color: { rgb: "FFFFFF" }, sz: 10, name: "Calibri" },
      fill: { fgColor: { rgb: XL_INK } },
      alignment: { vertical: "center", wrapText: true },
      border: { bottom: { style: "thin", color: { rgb: XL_INK } } },
    },
  };
}

function sectionCell(v: string): Cell {
  return {
    v,
    s: {
      font: { bold: true, color: { rgb: "FFFFFF" }, sz: 10, name: "Calibri" },
      fill: { fgColor: { rgb: XL_ACCENT } },
      alignment: { vertical: "center" },
    },
  };
}

function bodyCell(v: string, opts: { bold?: boolean; gray?: boolean; band?: boolean; center?: boolean } = {}): Cell {
  return {
    v,
    s: {
      font: {
        bold: opts.bold ?? false,
        sz: 9.5,
        name: "Calibri",
        color: { rgb: opts.gray ? XL_GRAY : XL_INK },
      },
      ...(opts.band ? { fill: { fgColor: { rgb: XL_LIGHT } } } : {}),
      alignment: {
        vertical: "top",
        wrapText: true,
        ...(opts.center ? { horizontal: "center" } : {}),
      },
      border: { bottom: { style: "thin", color: { rgb: "E5E7EB" } } },
    },
  };
}

export function buildQuestionDocXlsx(payload: QuestionDocPayload) {
  const def = payload.definition;

  // ── Copertina ──
  const counts = questionCounts(def.questions, { scored: "a punteggio", choice: CH.counted, open: "aperte" });
  const coverRows: Cell[][] = [
    [],
    [
      {
        v: payload.trackTitle,
        s: { font: { bold: true, sz: 20, color: { rgb: XL_INK }, name: "Calibri" } },
      },
    ],
    [{ v: payload.trackSubtitle, s: { font: { sz: 11, color: { rgb: XL_GRAY }, name: "Calibri" } } }],
    [],
    [bodyCell(READINESS_TEXT.questions.coverName, { bold: true }), bodyCell(payload.assessmentName)],
    [bodyCell("Organizzazione", { bold: true }), bodyCell(payload.displayName)],
    [
      bodyCell("Domande", { bold: true }),
      bodyCell(`${counts.scored} a punteggio + ${counts.choice ? `${counts.choice} a scelta + ` : ""}${counts.open} aperte`),
    ],
    [
      bodyCell("Raccolta", { bold: true }),
      bodyCell(payload.anonymous ? "Anonima (risultati aggregati)" : "Nominativa (risultati aggregati)"),
    ],
    [
      bodyCell("Generato il", { bold: true }),
      bodyCell(payload.generatedAt.toLocaleDateString("it-IT", { day: "numeric", month: "long", year: "numeric" })),
    ],
    [],
    [
      bodyCell(
        "Scala di risposta: per ogni domanda a punteggio si sceglie il livello 1-5 che descrive meglio la situazione (ogni livello è spiegato nel foglio Domande). È sempre disponibile l'opzione «Non so / non applicabile».",
        { gray: true }
      ),
    ],
  ];

  // ── Domande ──
  const header = [
    "N.",
    "Sezione",
    "Domanda",
    "Aiuto / esempio",
    "Tipo",
    "Obblig.",
    "Livello 1",
    "Livello 2",
    "Livello 3",
    "Livello 4",
    "Livello 5",
    "Opzioni (scelta singola o multipla)",
  ];
  const rows: Cell[][] = [header.map(headerCell)];
  const merges: Array<{ s: { r: number; c: number }; e: { r: number; c: number } }> = [];
  let n = 0;
  let r = 1;
  for (const section of def.sections) {
    const pillar = def.pillars.find((p) => p.id === section.pillarId);
    const questions = def.questions.filter((q) => q.sectionId === section.id);
    if (questions.length === 0) continue;
    rows.push([sectionCell(`${pillar?.title ?? ""} — ${section.title}`)]);
    merges.push({ s: { r, c: 0 }, e: { r, c: header.length - 1 } });
    r += 1;
    for (const question of questions) {
      n += 1;
      const band = n % 2 === 0;
      const levels = [1, 2, 3, 4, 5].map(
        (v) => question.levels?.find((l) => l.value === v)?.label ?? ""
      );
      rows.push([
        bodyCell(String(n), { bold: true, band, center: true }),
        bodyCell(section.title, { gray: true, band }),
        bodyCell(question.label, { bold: true, band }),
        bodyCell(question.description ?? "", { gray: true, band }),
        bodyCell(typeMeta(question, payload.areas), { band, center: true }),
        bodyCell(question.required ? "Si" : "No", { band, center: true }),
        ...levels.map((label) => bodyCell(label, { band })),
        bodyCell(
          optionLabels(question).map((label) => `• ${label}`).join("\n"),
          { band }
        ),
      ]);
      r += 1;
    }
  }

  return writeStyledXlsx([
    {
      name: "Copertina",
      rows: coverRows,
      cols: [{ wch: 20 }, { wch: 70 }],
      merges: [
        { s: { r: 1, c: 0 }, e: { r: 1, c: 1 } },
        { s: { r: 2, c: 0 }, e: { r: 2, c: 1 } },
        { s: { r: 10, c: 0 }, e: { r: 10, c: 1 } },
      ],
    },
    {
      name: "Domande",
      rows,
      cols: [
        { wch: 4 },
        { wch: 20 },
        { wch: 44 },
        { wch: 36 },
        { wch: 12 },
        { wch: 7 },
        { wch: 26 },
        { wch: 26 },
        { wch: 26 },
        { wch: 26 },
        { wch: 26 },
        { wch: 44 },
      ],
      rowHeights: [{ hpt: 26 }],
      merges,
    },
  ]);
}
