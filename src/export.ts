import { Notice, arrayBufferToBase64 } from "obsidian";

// Themes style diagrams from outside the SVG, so an exported copy must carry its
// own appearance. Covers paint, plus text layout so labels wrap as they do live.
const THEMED_PROPERTIES = [
  "color", "background-color", "opacity",
  "fill", "fill-opacity",
  "stroke", "stroke-opacity", "stroke-width", "stroke-dasharray", "stroke-linecap", "stroke-linejoin",
  "font-family", "font-size", "font-style", "font-weight",
  "line-height", "letter-spacing", "word-spacing", "white-space",
  "text-align", "text-anchor", "text-decoration", "text-transform",
];

type StyledElement = SVGElement | HTMLElement;

function freezeAppearance(source: SVGSVGElement, copy: SVGSVGElement): void {
  const sources = [source, ...Array.from(source.querySelectorAll<StyledElement>("*"))];
  const copies = [copy, ...Array.from(copy.querySelectorAll<StyledElement>("*"))];

  sources.forEach((element, i) => {
    const computed = getComputedStyle(element);
    for (const property of THEMED_PROPERTIES) {
      // "important" so the diagram's embedded stylesheet can't override the final value.
      copies[i].style.setProperty(property, computed.getPropertyValue(property), "important");
    }
  });

  // Dark themes often invert a wrapper around the diagram rather than the diagram itself.
  const filters: string[] = [];
  for (let el: Element | null = source; el; el = el.parentElement) {
    const { filter } = getComputedStyle(el);
    if (filter && filter !== "none") filters.push(filter);
  }
  if (filters.length) copy.style.setProperty("filter", filters.join(" "), "important");
}

const unquote = (family: string) => family.trim().replace(/^["']|["']$/g, "").toLowerCase();

const fontKey = (family: string, weight: string, style: string, range: string) =>
  [
    unquote(family),
    (weight || "400").replace("normal", "400").replace("bold", "700"),
    style || "normal",
    (range || "U+0-10FFFF").replace(/\s/g, "").toUpperCase(),
  ].join("|");

/**
 * An SVG drawn as an image can't use the page's web fonts, so return @font-face
 * rules with the files embedded. Limited to fonts the diagram names and the page
 * has already loaded, which skips unused weights and character sets.
 */
async function embedFonts(svg: SVGSVGElement): Promise<string> {
  const families = new Set<string>();
  for (const el of [svg, ...Array.from(svg.querySelectorAll("*"))]) {
    getComputedStyle(el).fontFamily.split(",").forEach((family) => families.add(unquote(family)));
  }

  const loaded = new Set<string>();
  document.fonts.forEach((font) => {
    if (font.status === "loaded" && families.has(unquote(font.family))) {
      loaded.add(fontKey(font.family, font.weight, font.style, font.unicodeRange));
    }
  });
  if (!loaded.size) return "";

  const embedded: Promise<string>[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRule[];
    try {
      rules = Array.from(sheet.cssRules);
    } catch {
      continue; // Cross-origin stylesheets can't be read.
    }
    for (const rule of rules) {
      if (!(rule instanceof CSSFontFaceRule)) continue;
      const get = (name: string) => rule.style.getPropertyValue(name);
      const key = fontKey(get("font-family"), get("font-weight"), get("font-style"), get("unicode-range"));
      if (loaded.has(key)) embedded.push(embedFontFace(rule, sheet.href ?? document.baseURI));
    }
  }
  return (await Promise.all(embedded)).join("\n");
}

async function embedFontFace(rule: CSSFontFaceRule, baseUrl: string): Promise<string> {
  const url = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/.exec(rule.style.getPropertyValue("src"));
  const href = url?.[1] ?? url?.[2] ?? url?.[3];
  if (!href) return "";

  try {
    const response = await fetch(new URL(href, baseUrl).href);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = arrayBufferToBase64(await response.arrayBuffer());
    const descriptors = ["font-family", "font-weight", "font-style", "font-stretch", "unicode-range"]
      .map((name) => [name, rule.style.getPropertyValue(name)])
      .filter(([, value]) => value)
      .map(([name, value]) => `${name}:${value};`)
      .join("");
    return `@font-face{${descriptors}src:url("data:application/octet-stream;base64,${data}");}`;
  } catch (err) {
    // A fallback font is better than no image.
    console.warn("Mermaid Copy: could not embed font", err);
    return "";
  }
}

export function extractSvgString(svg: SVGSVGElement, fontCss = ""): string {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  freezeAppearance(svg, clone);

  if (fontCss) {
    const style = document.createElementNS("http://www.w3.org/2000/svg", "style");
    style.textContent = fontCss;
    clone.prepend(style);
  }

  if (!clone.getAttribute("width") || !clone.getAttribute("height")) {
    const bbox = svg.getBBox();
    clone.setAttribute("width", String(bbox.width));
    clone.setAttribute("height", String(bbox.height));
  }

  return new XMLSerializer().serializeToString(clone);
}

const PNG_PADDING = 16;

/** Fill the canvas with whatever shows behind the diagram, outermost layer first. */
function paintBackground(ctx: CanvasRenderingContext2D, svg: SVGSVGElement): void {
  const layers: string[] = [];
  for (let el = svg.parentElement; el; el = el.parentElement) {
    layers.unshift(getComputedStyle(el).backgroundColor);
  }
  for (const color of layers) {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  }
}

export async function svgToPngBlob(svg: SVGSVGElement, transparent = false, scale = 2): Promise<Blob> {
  const fontCss = await embedFonts(svg);
  const svgString = extractSvgString(svg, fontCss);

  const width = parseFloat(svg.getAttribute("width") || String(svg.getBBox().width));
  const height = parseFloat(svg.getAttribute("height") || String(svg.getBBox().height));

  const base64 = btoa(
    Array.from(new TextEncoder().encode(svgString), (b) => String.fromCharCode(b)).join("")
  );
  const dataUrl = `data:image/svg+xml;base64,${base64}`;

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Failed to load SVG as image"));
    image.src = dataUrl;
  });
  // Embedded fonts become usable just after load (and after decode()), with no
  // event to wait for. Drawing too early leaves the labels blank.
  if (fontCss) await new Promise((resolve) => setTimeout(resolve, 100));

  const padding = transparent ? 0 : PNG_PADDING;
  const canvas = document.createElement("canvas");
  canvas.width = (width + padding * 2) * scale;
  canvas.height = (height + padding * 2) * scale;

  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Failed to get canvas 2d context");

  // Without a background, a dark theme's light text is unreadable on a white page.
  if (!transparent) paintBackground(ctx, svg);
  ctx.scale(scale, scale);
  ctx.drawImage(img, padding, padding, width, height);

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Failed to create PNG blob"))),
      "image/png"
    );
  });
}

export async function copySvgToClipboard(svg: SVGSVGElement): Promise<void> {
  const svgString = extractSvgString(svg);
  await navigator.clipboard.writeText(svgString);
  new Notice("SVG copied to clipboard");
}

export async function copyPngToClipboard(svg: SVGSVGElement, transparent: boolean): Promise<void> {
  const blob = await svgToPngBlob(svg, transparent);

  if (typeof ClipboardItem === "undefined" || !navigator.clipboard.write) {
    new Notice("PNG copy is not supported on this device — try SVG format in settings");
    return;
  }

  await navigator.clipboard.write([
    new ClipboardItem({ "image/png": blob }),
  ]);
  new Notice("PNG copied to clipboard");
}
