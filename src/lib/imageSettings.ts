import type { AspectRatio, ProjectConfig, Resolution } from "./project";
import { outputDimensions } from "./export";

export const H3_IMAGE_MAX_PIXELS = 20 * 1024 * 1024;

/** Keep the stored preset as a stable index across image models. */
export function imageResolutionScale(modelType?: string) {
  return modelType === "h3_image" ? 1.675 : 1;
}

export function imageGenerationDimensions(resolution: Resolution, aspectRatio: AspectRatio, modelType?: string) {
  const size = outputDimensions(resolution, aspectRatio);
  const scale = imageResolutionScale(modelType);
  if (scale === 1) return size;
  // Round down to the generation grid to stay within the pixel budget.
  return { width: Math.floor(size.width * scale / 32) * 32, height: Math.floor(size.height * scale / 32) * 32 };
}

export function imageGenerationSizeError(size: { width: number; height: number }, modelType?: string) {
  if (modelType === "ideogram4.6" && (size.width < 256 || size.height < 256 || size.width > 8192 || size.height > 8192
    || size.width % 16 !== 0 || size.height % 16 !== 0 || size.width * size.height > 4096 * 4096
    || Math.max(size.width, size.height) > Math.min(size.width, size.height) * 6)) {
    return "Ideogram 4.6 needs sides of 256–8192 pixels in multiples of 16, at most 16 MP and an aspect ratio no wider than 6:1. Choose a smaller or less elongated resolution.";
  }
  return modelType === "h3_image" && size.width * size.height > H3_IMAGE_MAX_PIXELS
    ? "MiniMax H3 Image supports up to 20 MP. Choose a smaller resolution."
    : null;
}

/** Legacy images inherit project defaults until their own settings are saved. */
export function imageSettings(config: ProjectConfig): NonNullable<ProjectConfig["imageSettings"]> {
  const settings = config.imageSettings ?? config.settings;
  return { resolution: settings.resolution, aspectRatio: settings.aspectRatio, defaultLook: settings.defaultLook };
}
