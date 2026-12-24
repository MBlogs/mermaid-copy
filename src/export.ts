import { Notice } from "obsidian";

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

export function extractSvgString(svg: SVGSVGElement): string {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  freezeAppearance(svg, clone);

  if (!clone.getAttribute("width") || !clone.getAttribute("height")) {
    const bbox = svg.getBBox();
    clone.setAttribute("width", String(bbox.width));
    clone.setAttribute("height", String(bbox.height));
  }

  return new XMLSerializer().serializeToString(clone);
}

export async function svgToPngBlob(svg: SVGSVGElement, scale = 2): Promise<Blob> {
  const svgString = extractSvgString(svg);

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

  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;

  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Failed to get canvas 2d context");

  ctx.scale(scale, scale);
  ctx.drawImage(img, 0, 0, width, height);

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

export async function copyPngToClipboard(svg: SVGSVGElement): Promise<void> {
  const blob = await svgToPngBlob(svg);

  if (typeof ClipboardItem === "undefined" || !navigator.clipboard.write) {
    new Notice("PNG copy is not supported on this device — try SVG format in settings");
    return;
  }

  await navigator.clipboard.write([
    new ClipboardItem({ "image/png": blob }),
  ]);
  new Notice("PNG copied to clipboard");
}
