import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// (Rilascio 5) Il chip di «Raccolta informazioni» non c'è più nelle righe e nelle card: c'è lo stato del referente.
test("(rilascio 5) lo stato del referente arriva nelle card della Panoramica: hub → PanoramaLanes → LaneCard; (rilascio 10, §3.4) «Da decidere» no", () => {
  const flat = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8").replace(/\s+/g, " ");
  const hub = flat("./hub.tsx");
  const lanes = hub.slice(hub.indexOf("<PanoramaLanes "), hub.indexOf("/>", hub.indexOf("<PanoramaLanes ")));
  assert.match(lanes, /\breferentStates=\{data\.referentStates\}/);
  // (Rilascio 10, §3.4, D7) Il chip del referente fuori da «Da decidere»: lo stato si legge nel pannello e nella scheda.
  const decide = hub.slice(hub.indexOf("<DecideView "), hub.indexOf("/>", hub.indexOf("<DecideView ")));
  assert.doesNotMatch(decide, /\breferentStates=/);
  const panel = hub.slice(hub.indexOf("<UseCasePanel "), hub.indexOf("/>", hub.indexOf("<UseCasePanel ")));
  assert.match(panel, /\breferentState=\{data\.referentStates\?\.\[panelData\.item\.id\.toLowerCase\(\)\] \?\? null\}/);
  const view = flat("./panorama-lanes.tsx");
  const cards = [...view.matchAll(/<LaneCard [^>]*?\/>/g)].map((match) => match[0]);
  assert.equal(cards.length, 3, "corsie, «In realizzazione» e «Realizzati»");
  for (const card of cards) assert.match(card, /\breferentState=\{stateOf\(/, card);
  const laneCard = flat("./lane-card.tsx");
  // (Rilascio 10, D7) Un chip solo, per revisori e contributori, e solo quando chiede un'azione.
  assert.ok(laneCard.includes("const chip = cardReferentState(referentState);"));
  assert.equal((laneCard.match(/<ReferentChip state=\{chip\} form="puntino"/g) ?? []).length, 1, "revisori e contributori");
  assert.ok(!laneCard.includes("InfoChip") && !flat("./use-case-row.tsx").includes("InfoChip"), "il chip corto di «Raccolta informazioni» non c'è più");
});
