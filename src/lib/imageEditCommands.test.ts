// @vitest-environment jsdom
import { expect, it } from "vitest";
import fixture from "../../fixtures/image-edit-commands.json";
import { executeAgentCommands, type ProjectCommand } from "./runtime";
import { createProjectConfig, parseProjectConfig } from "./project";
import { compileImageEdits } from "./imageEditing";
import { restoreGeneratedImage } from "./imageHistory";

const project = () => parseProjectConfig({ ...createProjectConfig({ name: "Editing", prompt: "Existing video", resolution: "1080p", aspectRatio: "16:9", targetDurationSeconds: 10 }), assets: [fixture.source] });
it("prepares independent editing, Zoom and character drafts and compiles masked edits", async () => {
  const before = project();
  const current = parseProjectConfig(await executeAgentCommands(before, fixture.commands as ProjectCommand[]));
  expect(current.assets.map((a) => a.id)).toEqual(["source", "edit", "zoom", "character"]);
  expect(current.assets[0]).toEqual(before.assets[0]);
  expect(current.assets.slice(1).every((a) => a.imageDraft && a.parentAssetId === "source" && (!a.relativePath || a.relativePath === fixture.source.relativePath) && !a.sourcePath)).toBe(true);
  expect(current.imageScene).toMatchObject({ rootType: "image", outputAssetId: "edit", sourceImage: { relativePath: "media/source.png" }, steps: 12, seed: 42 });
  const plan = compileImageEdits(current, { modelType: "ideogram4.6" });
  expect(plan.edits).toHaveLength(2);
  expect(plan.edits[1].maskPolygon).toHaveLength(3);
  expect(current.assets[2]).toMatchObject({ width: 640, height: 640, imageGeneration: { template: { kind: "extend", seed: 7, prompt: "Snowy landscape" } } });
  expect(current.assets[3]).toMatchObject({ width: 864, height: 512, imageGeneration: { template: { kind: "character-sheet", views: { front: true, side: true, back: true, closeUp: false } } } });
  expect(restoreGeneratedImage(current, "zoom").imageScene?.outputAssetId).toBe("zoom");
  expect(current.settings).toEqual(before.settings);
  expect(current.timeline).toEqual(before.timeline);
  expect(current.generationJobs).toEqual(before.generationJobs);
  expect(before.assets).toHaveLength(1);
});
it.each(fixture.invalid)("rejects invalid editing command transactionally: %j", async (command) => {
  const current = await executeAgentCommands(project(), fixture.commands as ProjectCommand[]);
  const before = structuredClone(current);
  await expect(executeAgentCommands(current, [{ op: "image.configure", prompt: "Must roll back" }, command as ProjectCommand])).rejects.toThrow();
  expect(current).toEqual(before);
});
it("clears masks and protects template recipes from ordinary composition edits", async () => {
  let current = await executeAgentCommands(project(), fixture.commands as ProjectCommand[]);
  current = await executeAgentCommands(current, [{ op: "image.mask.set", id: "hat", points: null }]);
  expect(current.imageScene?.nodes[1].lasso).toBeUndefined();
  current = await executeAgentCommands(current, [{ op: "image.draft.select", id: "zoom" }]);
  await expect(executeAgentCommands(current, [{ op: "image.configure", prompt: "Wrong editor" }])).rejects.toThrow("image.template.set");
});
