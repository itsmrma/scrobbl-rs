// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Copyright-safe SVG artwork placeholders for the demo (ticket #338).
 *
 * Three minimal, self-contained 512x512 templates — a vinyl disc, equalizer
 * bars in the scrobbl.rs brand motif, and concentric rings — render on the
 * dark slate card (#1c1f27) with one of the six design-system accent
 * presets. Every artist/album identifier pairs deterministically with one
 * template and one accent (FNV-1a over "kind:id"), so covers stay stable
 * across sessions and render with clean contrast in both themes.
 *
 * The templates use explicit numeric width/height, pure-ASCII geometry and
 * zero external references or <foreignObject>, which keeps the encoded
 * data:image/svg+xml URLs safe to rasterize onto <canvas> (collage export,
 * lightbox) and free of network requests under the scoped /demo/* CSP.
 */
import type { ImageCredit } from "../../frontend/src/generated";

/** Intrinsic size of every placeholder; also the collage raster target. */
export const ARTWORK_SIZE = 512;

/** Dark slate card every placeholder renders on (both light and dark themes). */
export const ARTWORK_BACKDROP = "#1c1f27";

/** The six design-system accent presets (Settings -> Appearance palette). */
export const ARTWORK_ACCENTS: readonly string[] = [
  "#c9ee8b",
  "#91c9f7",
  "#c5a3ee",
  "#f7b68b",
  "#f099ad",
  "#64d9c3",
];

export type ArtworkTemplate = {
  id: string;
  title: string;
  subtitle: string;
};

/** The three selectable placeholder templates, in picker display order. */
export const ARTWORK_TEMPLATES: readonly ArtworkTemplate[] = [
  {
    id: "vinyl",
    title: "Vinyl disc",
    subtitle: "Minimal 512x512 SVG placeholder",
  },
  {
    id: "equalizer",
    title: "Equalizer bars",
    subtitle: "Minimal 512x512 SVG placeholder",
  },
  {
    id: "rings",
    title: "Concentric rings",
    subtitle: "Minimal 512x512 SVG placeholder",
  },
];

/** FNV-1a over "kind:id": stable across sessions, unlike Date or Math.random. */
function hashKey(kind: string, id: string): number {
  let hash = 0x811c9dc5;
  const key = `${kind}:${id}`;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** The deterministic default template for one entity. */
export function defaultTemplateIndex(kind: string, id: string): number {
  return hashKey(kind, id) % ARTWORK_TEMPLATES.length;
}

/** The deterministic accent for one entity (independent residue of the hash). */
export function accentIndexFor(kind: string, id: string): number {
  return (
    Math.floor(hashKey(kind, id) / ARTWORK_TEMPLATES.length) %
    ARTWORK_ACCENTS.length
  );
}

function accentAt(index: number): string {
  return ARTWORK_ACCENTS.at(index) ?? ARTWORK_BACKDROP;
}

function vinylDisc(accent: string): string {
  return (
    `<rect width="512" height="512" fill="${ARTWORK_BACKDROP}"/>` +
    '<circle cx="256" cy="256" r="196" fill="#252a37"/>' +
    '<circle cx="256" cy="256" r="170" fill="none" stroke="#343a4b" stroke-width="3"/>' +
    '<circle cx="256" cy="256" r="144" fill="none" stroke="#343a4b" stroke-width="3"/>' +
    '<circle cx="256" cy="256" r="118" fill="none" stroke="#343a4b" stroke-width="3"/>' +
    `<circle cx="256" cy="256" r="92" fill="none" stroke="${accent}" stroke-width="3" stroke-opacity="0.5"/>` +
    `<circle cx="256" cy="256" r="64" fill="${accent}"/>` +
    `<circle cx="256" cy="256" r="8" fill="${ARTWORK_BACKDROP}"/>`
  );
}

function equalizerBars(accent: string): string {
  const heights = [160, 300, 210, 380, 250, 330, 180, 280, 220];
  const bars = heights
    .map((height, index) => {
      const x = 44 + index * 50;
      const y = 256 - height / 2;
      return `<rect x="${x}" y="${y}" width="24" height="${height}" rx="12" fill="${accent}"/>`;
    })
    .join("");
  return `<rect width="512" height="512" fill="${ARTWORK_BACKDROP}"/>${bars}`;
}

function concentricRings(accent: string): string {
  return (
    `<rect width="512" height="512" fill="${ARTWORK_BACKDROP}"/>` +
    `<circle cx="256" cy="256" r="212" fill="none" stroke="${accent}" stroke-width="8" stroke-opacity="0.28"/>` +
    `<circle cx="256" cy="256" r="172" fill="none" stroke="${accent}" stroke-width="10" stroke-opacity="0.5"/>` +
    `<circle cx="256" cy="256" r="132" fill="none" stroke="${accent}" stroke-width="12" stroke-opacity="0.75"/>` +
    `<circle cx="256" cy="256" r="92" fill="none" stroke="${accent}" stroke-width="14"/>` +
    `<circle cx="256" cy="256" r="24" fill="${accent}"/>`
  );
}

const TEMPLATE_BUILDERS = [vinylDisc, equalizerBars, concentricRings];

/**
 * Renders one template with one accent. The index is wrapped into range so
 * corrupt overlay state can never produce an invalid placeholder.
 */
export function templateSvg(templateIndex: number, accent: string): string {
  const count = TEMPLATE_BUILDERS.length;
  const index = ((Math.trunc(templateIndex) % count) + count) % count;
  const build = TEMPLATE_BUILDERS.at(index) ?? vinylDisc;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${ARTWORK_SIZE}" height="${ARTWORK_SIZE}" viewBox="0 0 ${ARTWORK_SIZE} ${ARTWORK_SIZE}">` +
    build(accent) +
    "</svg>"
  );
}

/** The full SVG for one entity, using its deterministic accent. */
export function entityArtworkSvg(
  kind: string,
  id: string,
  templateIndex: number,
): string {
  return templateSvg(templateIndex, accentAt(accentIndexFor(kind, id)));
}

/**
 * Encodes a placeholder as a data URL safe for <img>, canvas drawImage and
 * the download attribute: percent-encoded, attribute-safe, and identical
 * across engines (the geometry is pure ASCII). data: URLs never taint the
 * canvas, so collage rasterization stays clean on all three engines.
 */
export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** The deterministic cover data URL for one entity and template. */
export function entityArtworkDataUrl(
  kind: string,
  id: string,
  templateIndex: number,
): string {
  return svgDataUrl(entityArtworkSvg(kind, id, templateIndex));
}

/** Generic placeholder for previews without entity context (pasted URLs). */
export function placeholderSvg(): string {
  return templateSvg(0, accentAt(0));
}

/** Data URL form of {@link placeholderSvg}. */
export function placeholderDataUrl(): string {
  return svgDataUrl(placeholderSvg());
}

/**
 * Synthetic provenance for a generated placeholder: visible in the image
 * credit popover so every demo cover discloses its procedural origin.
 */
export function proceduralCredit(
  kind: string,
  id: string,
  templateIndex: number,
): ImageCredit {
  return {
    provider: "scrobbl.rs demo",
    source_url: "",
    image_url: `/api/v1/artwork/${kind}/${encodeURIComponent(id)}?template=${templateIndex}`,
    author: null,
    license: "GPL-3.0-or-later",
    license_url: null,
    credit:
      "Generated procedurally by the scrobbl.rs demo: a deterministic 512x512 SVG placeholder with no external assets.",
  };
}

/** Server upload ceiling (C-34): 5 MiB, mirrored client-side. */
export const UPLOAD_MAX_BYTES = 5 * 1024 * 1024;

/** Covers are square; uploads fit inside this box before storage. */
const UPLOAD_MAX_DIMENSION = 512;

const UPLOAD_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

/**
 * Mirrors the picker and the server (C-34): PNG, JPEG or WebP only, up to
 * 5 MB. Returns a user-facing error message, or null when the file passes.
 */
export function validateUploadFile(file: {
  size: number;
  type?: string;
  name?: string;
}): string | null {
  if (file.size === 0) return "Choose a valid image file.";
  if (file.size > UPLOAD_MAX_BYTES)
    return "Images are limited to 5 MB in the demo.";
  const type = typeof file.type === "string" ? file.type.toLowerCase() : "";
  if (UPLOAD_IMAGE_TYPES.has(type)) return null;
  if (/\.(png|jpe?g|webp)$/i.test(file.name ?? "")) return null;
  return "Choose a PNG, JPEG or WebP image. SVG and other file types are not supported.";
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: string,
  quality: number,
): Promise<Blob | null> {
  return new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, type, quality);
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () =>
      reject(reader.error ?? new Error("Failed to read the image."));
    reader.readAsDataURL(blob);
  });
}

/**
 * Resizes an uploaded image client-side to a compact data URL (max
 * 512x512; WebP when the engine supports it, otherwise JPEG flattened onto
 * the slate backdrop) so the overlay stays small enough for localStorage.
 * Browser APIs only: never invoked outside the demo runtime.
 */
export async function encodeUploadedImage(file: Blob): Promise<string> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("The browser could not decode this image file.");
  }
  try {
    const scale = Math.min(
      1,
      UPLOAD_MAX_DIMENSION / Math.max(bitmap.width, bitmap.height),
    );
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable in this browser.");
    context.drawImage(bitmap, 0, 0, width, height);
    let blob = await canvasToBlob(canvas, "image/webp", 0.82);
    if (!blob || blob.type !== "image/webp") {
      // JPEG has no alpha channel: flatten onto the slate card instead.
      const flattened = document.createElement("canvas");
      flattened.width = width;
      flattened.height = height;
      const flatContext = flattened.getContext("2d");
      if (!flatContext)
        throw new Error("Canvas is unavailable in this browser.");
      flatContext.fillStyle = ARTWORK_BACKDROP;
      flatContext.fillRect(0, 0, width, height);
      flatContext.drawImage(bitmap, 0, 0, width, height);
      blob = await canvasToBlob(flattened, "image/jpeg", 0.85);
    }
    if (!blob) throw new Error("The browser could not compress this image.");
    return await blobToDataUrl(blob);
  } finally {
    bitmap.close();
  }
}
