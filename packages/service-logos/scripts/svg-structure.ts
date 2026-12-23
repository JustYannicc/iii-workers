// Most files need only paths and gradients. These exact blobs also have
// geometry or styling that project() in svgl.ts reconstructs by hand.
// A replacement needs its own check before it can reuse that geometry.
const projections = new Map([
  ["49b1596c11c2f26b0ca7801e7310e4fb4e7d827e", "1password"],
  ["b88d47c551105d80232aa2ee32b92090b2c7d40f", "1password"],
  ["8ab1351b939a780aa05645d31e5bed3fcf5c5493", "google"],
  ["f4973a9054e56dfb4d9737906b3cf43c4eb7b186", "googlecalendar"],
  ["374ce115650e9d5506aa3b002cd34be6838833aa", "googledrive"],
  ["0b5a917ba7d412859f46bf70940ffe7c3769dd70", "googlemeet"],
  ["da445b47a94d5a36d11fb42c174a15d6e2c1d651", "googlesheets"],
  ["8723fe6334fbc9defa94960757be26ab1d9a5593", "googleslides"],
  ["f5568a7dcff160ec85105a35c9c4d662f9ebe99a", "obsidian"],
  ["4d6937e27a00e7afdb46fd3847df3ed1dcce3c85", "todoist"],
  ["b2d9005714c6410092ab32fe582db7d2e022ffa4", "aws"],
  ["25ea3b08dc87e3db3167bc22c2b7dbba80f39ae2", "aws"],
  ["468b6119a3bff660e376ebf296d9aea2f643e100", "clerk"],
  ["f8f3a8c3e0ed13042aee24110dd821a9ff146edd", "modelcontextprotocol"],
  ["6d14c726cac93163690ffbc3d1fe7f5bc1f580a2", "slack"],
  ["d12912b993e3a286c26465a5dd6445dca56bdb95", "workos"],
]);

// Only strip the parts accounted for by the matching projection. Leave
// silhouettes in paint order for the indices in project().
export const projectedSvg = (
  slug: string,
  { file, blob }: { file: string; blob: string },
  text: string
) => {
  if (
    slug === "firecrawl" &&
    blob === "d49dff46d53f1bd0cfaaed712e9347835a14c023"
  ) {
    // The light path has an sRGB fallback for its display-p3 style.
    return text.replace(
      ' style="fill:#fa5d19;fill:color(display-p3 .9816 .3634 .0984);fill-opacity:1"',
      ""
    );
  }
  if (projections.get(blob) !== slug) {
    if ([...projections.values()].includes(slug)) {
      throw new Error(
        `${file}: no matching SVG projection for ${slug} blob ${blob}`
      );
    }
    return text;
  }
  switch (slug) {
    case "todoist": {
      // Both paths have the same effective translation. project supplies
      // the two solid fills and shifts the viewBox by that translation.
      return text
        .replaceAll(/<g transform="[^"]+" id="layer"\s*>/gu, "<g>")
        .replaceAll(/ style="[^"]+"\s+transform="[^"]+"/gu, "")
        .replaceAll(' stroke-linecap="round"', "");
    }
    case "aws": {
      return text.replace(' x="0" y="0"', "");
    }
    case "clerk": {
      // The dot as two half-circle arcs.
      return text.replace(
        '<circle cx="64" cy="64" r="20" fill="#6C47FF"/>',
        '<path fill="#6C47FF" d="M44 64a20 20 0 1 0 40 0a20 20 0 1 0-40 0Z"/>'
      );
    }
    case "modelcontextprotocol": {
      return text
        .replace(
          ' fill-rule="evenodd" height="1em" style="flex:none;line-height:1"',
          ""
        )
        .replace(' width="1em"', "")
        .replace("<title>ModelContextProtocol</title>", "")
        .replaceAll("<path ", '<path fill-rule="evenodd" ');
    }
    case "slack": {
      return text
        .replace('enable-background="new 0 0 2447.6 2452.5"', "")
        .replace(' clip-rule="evenodd" fill-rule="evenodd"', "")
        .replaceAll("<path", '<path fill-rule="evenodd"');
    }
    case "workos": {
      // Its one style rule colours both paths. The rest is Illustrator's own metadata.
      return text
        .replace(/<svg [^>]*>/u, '<svg viewBox="0 0 55.4 48">')
        .replace(/<style[^>]*>[^<]*<\/style>/u, "")
        .replace(/<metadata>.*<\/metadata>/su, "")
        .replaceAll(/ id="logo-icon(?:_1_)?" class="st0"/gu, ' fill="#6363F1"');
    }
    case "obsidian": {
      return text.replace(' fill-opacity=".3"', "");
    }
    case "1password": {
      return text
        .replace(' clip-path="url(#a)"', "")
        .replace(
          '<clipPath id="a"><path fill="#fff" d="M0 0h32v32H0z"/></clipPath>',
          ""
        );
    }
    case "google": {
      // Move the G outline out of defs. It becomes the clip for all nine layers.
      return text
        .replaceAll(/<filter [^>]+><feGaussianBlur [^>]+\/><\/filter>/gu, "")
        .replace('<clipPath id="i" clipPathUnits="userSpaceOnUse">', "</defs>")
        .replace(
          /<\/clipPath><\/defs><g clip-path="url\(#i\)" transform="[^"]+">/u,
          "<g>"
        )
        .replaceAll(/ filter="url\(#[kq]\)"/gu, "")
        .replace(' opacity=".5"', "");
    }
    default: {
      // The Google product marks use opaque masks as clips, with fixed
      // blurs. Meet's circle and Sheets' rectangles are converted to paths.
      return text
        .replaceAll(/<\/?mask\b[^>]*>/gu, "")
        .replaceAll(/ (?:mask|filter)="url\(#[\w-]+\)"/gu, "")
        .replace(
          /<filter [^>]+><feFlood [^>]+\/><feBlend [^>]+\/><feGaussianBlur [^>]+\/><\/filter>/u,
          ""
        )
        .replaceAll(/<(?:circle|rect) [^>]+\/>/gu, "")
        .replace(' transform="matrix(1 0 0 -1 13 172)"', "");
    }
  }
};

const gradient = [
  "id",
  "gradientUnits",
  "gradientTransform",
  "spreadMethod",
  "href",
  "xlink:href",
];
const attributes = new Map([
  [
    "svg",
    [
      "viewBox",
      "xmlns",
      "xmlns:xlink",
      "width",
      "height",
      "preserveAspectRatio",
      "version",
      "xml:space",
      "aria-labelledby",
      "class",
      "overflow",
      "fill",
    ],
  ],
  [
    "path",
    [
      "d",
      "fill",
      "fill-rule",
      "clip-rule",
      "stroke",
      "stroke-width",
      "stroke-linecap",
      "style",
    ],
  ],
  ["g", ["fill"]],
  ["linearGradient", [...gradient, "x1", "y1", "x2", "y2"]],
  ["radialGradient", [...gradient, "cx", "cy", "r", "fx", "fy", "fr"]],
  ["stop", ["stop-color", "stop-opacity", "offset"]],
  ["desc", []],
  ["defs", []],
]);

const children = new Map([
  ["svg", ["desc", "defs", "g", "path", "linearGradient", "radialGradient"]],
  ["g", ["g", "path"]],
  ["defs", ["linearGradient", "radialGradient"]],
  ["linearGradient", ["stop"]],
  ["radialGradient", ["stop"]],
]);

export const checkChild = (parent: string, child: string) => {
  if (children.get(parent)?.includes(child) !== true) {
    throw new Error(`Unsupported SVG <${child}> inside <${parent}>`);
  }
};

// ViewBox supplies the dimensions, and the component supplies its own
// accessible title. No upstream class or presentation defaults are copied.
const fixed = new Map([
  ["xmlns", "http://www.w3.org/2000/svg"],
  ["xmlns:xlink", "http://www.w3.org/1999/xlink"],
  ["version", "1.1"],
  ["xml:space", "preserve"],
  ["preserveAspectRatio", "xMidYMid"],
  ["aria-labelledby", "tanukiHomeDesktop"],
  ["class", "logomark"],
  ["overflow", "hidden"],
  ["stroke-linecap", "round"],
  ["clip-rule", "evenodd"],
]);

const paint =
  /^(?:none|black|white|red|currentColor|#[\da-fA-F]{3}(?:[\da-fA-F]{3})?|url\(#[\w-]+\))$/u;

export const checkAttribute = (tag: string, name: string, value: string) => {
  const required = fixed.get(name);
  if (
    attributes.get(tag)?.includes(name) !== true ||
    (required !== undefined && required !== value) ||
    ((name === "width" || name === "height") && !/^\d+$/u.test(value)) ||
    ((name === "stroke" || name === "fill") && !paint.test(value)) ||
    (name === "fill-rule" && value !== "evenodd" && value !== "nonzero")
  ) {
    throw new Error(`Unsupported SVG attribute ${name} on <${tag}>`);
  }
};
