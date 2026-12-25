import { imageScenePromptParts, type ImageNode, type ImageScene } from "./imageScene";

/** Ideogram's caption key order and [y0,x0,y1,x1] boxes are training contracts.
 * Keep Unicode and literal lettering intact; resolve references before serialization. */
export function ideogramPrompt(scene: ImageScene, resolve: (text: string) => string, look?: string, hasPictures = false): string {
  const root = scene.nodes.find((node) => node.kind === "root")!;
  const authored = root.description.trim();
  if (authored.startsWith("{")) {
    let caption: unknown;
    try { caption = JSON.parse(authored); } catch { throw new Error("The Ideogram caption is not valid JSON."); }
    if (!caption || typeof caption !== "object" || Array.isArray(caption)) throw new Error("Use a JSON object for an Ideogram caption.");
    if (scene.nodes.length > 1 || scene.background.trim() || scene.style.mode !== "none" || root.colors.length) {
      throw new Error("Use either a complete Ideogram JSON caption or the scene's composition, style and palette controls. Put these details inside the JSON caption when using one.");
    }
    const resolveValues = (value: unknown): unknown => typeof value === "string" ? resolve(value)
      : Array.isArray(value) ? value.map(resolveValues)
      : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveValues(item)])) : value;
    // Pasted captions without reference chips retain their original formatting.
    return authored.includes("@[ref:") ? JSON.stringify(resolveValues(caption)) : authored;
  }
  if (!scene.background.trim() && !scene.nodes.some((node) => node.description.trim() || node.kind === "text" && node.text)) return "";
  if (scene.rootType === "image" && hasPictures) {
    // Ideogram's multi-image edit schema uses ordered instructions. The
    // native mask supplies placement, so no coordinates belong in the caption.
    const instruction = resolve(authored);
    const changes = [{ type: "general_edits", desc: instruction }];
    const styles = [];
    const style = imageScenePromptParts(scene, look)?.style;
    if (style) styles.push({ type: "style_transfer", desc: resolve(style) });
    for (const node of scene.nodes) {
      if (node.kind === "text" && node.text) changes.push({ type: "text_add", desc: `Render the exact text "${node.text}".` });
      if (node.colors.length) styles.push({ type: "color_palette", desc: node.colors.join(", ").toUpperCase() });
    }
    return JSON.stringify({ instruction_caption: {
      high_level_instruction: instruction,
      content_change_instructions: changes,
      content_that_stay_the_same: [{ type: "background_reference", desc: "Keep everything else from image 1 unchanged." }],
      style_change_instructions: styles,
      style_that_stay_the_same: [],
    } });
  }
  const palette = (node: ImageNode, limit: number) => node.colors.length
    ? { color_palette: node.colors.slice(0, limit).map((color) => color.toUpperCase()) } : {};
  const style = scene.style;
  const styleDescription = style.mode !== "none" || root.colors.length ? {
    aesthetics: resolve([style.aesthetics.trim(), look].filter(Boolean).join(", ")),
    lighting: resolve(style.lighting.trim()),
    ...(style.mode === "photo"
      ? { photo: resolve(style.detail.trim()), medium: "photograph" }
      : { medium: resolve(style.medium.trim()), art_style: resolve(style.detail.trim()) }),
    ...palette(root, 16),
  } : undefined;
  const elements: object[] = [];
  const visit = (node: ImageNode) => {
    if (node.description.trim() || node.kind === "text" && node.text || node.colors.length) {
      const box = node.box;
      elements.push({ type: node.kind === "text" ? "text" : "obj",
        ...(box ? { bbox: [box.y, box.x, box.y + box.height, box.x + box.width].map(Math.round) } : {}),
        ...(node.kind === "text" ? { text: node.text } : {}),
        desc: resolve(node.description.trim()), ...palette(node, 5) });
    }
    scene.nodes.filter((child) => child.parentId === node.id).forEach(visit);
  };
  scene.nodes.filter((node) => node.parentId === root.id).forEach(visit);
  return JSON.stringify({ high_level_description: resolve(authored),
    ...(styleDescription ? { style_description: styleDescription } : {}),
    compositional_deconstruction: { background: resolve(scene.background.trim()), elements } });
}
