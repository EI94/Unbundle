import { z } from "zod";

export const companyValueThesisSchema = z.object({
  coreValueProposition: z
    .string()
    .describe("Dove l'azienda ritiene di creare valore principale"),
  strategicNodes: z
    .array(z.string())
    .describe("Nodi strategici che differenziano l'azienda"),
  commodityNodes: z
    .array(z.string())
    .describe("Nodi che sono commodity o possono diventarlo"),
  marginDrivers: z
    .array(z.string())
    .describe("Principali motori di margine"),
  keyRisks: z
    .array(z.string())
    .describe("Rischi chiave per il modello di business"),
  aiReadiness: z
    .string()
    .describe("Livello attuale di maturità AI dell'organizzazione"),
});

export const systemBoundarySchema = z.object({
  includedFunctions: z
    .array(z.string())
    .describe("Funzioni/aree incluse nell'analisi"),
  excludedFunctions: z
    .array(z.string())
    .describe("Funzioni/aree escluse dall'analisi"),
  rationale: z.string().describe("Motivazione per i confini scelti"),
  timeHorizon: z.string().describe("Orizzonte temporale dell'analisi"),
});
