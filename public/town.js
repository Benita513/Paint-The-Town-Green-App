// Draws the street. `painted` runs from 0 (all grey) to 1 (all green), and the
// building at the edge is painted part of the way up.
function drawTown(host, painted) {
  const NS = "http://www.w3.org/2000/svg";
  const GREENS = ["#2f8f4e", "#6fae3a", "#1f6f4a", "#93c24a", "#3fa66b"];
  const GREYS = ["#c3cac8", "#b4bdbb", "#cdd3d0", "#bac3c1", "#c8cecb"];
  // width, height, roof
  const SHAPES = [
    [92, 86, "gable"], [64, 138, "flat"], [84, 104, "tank"], [118, 72, "awning"],
    [58, 164, "flat"], [90, 96, "gable"], [74, 124, "tank"], [104, 80, "awning"],
    [66, 148, "flat"], [96, 90, "gable"],
  ];
  const H = 210;
  const width = Math.max(320, host.clientWidth);

  function shape(parent, tag, attrs) {
    const node = document.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(attrs))
      node.setAttribute(key, value);
    parent.append(node);
    return node;
  }

  const buildings = [];
  for (let x = 0, i = 0; x < width; i++) {
    const [w, h, roof] = SHAPES[i % SHAPES.length];
    buildings.push({ x, w, h, roof, i });
    x += w + 5;
  }
  // Stretch slightly so the street ends exactly at the edge of the page.
  const last = buildings.at(-1);
  const scale = width / (last.x + last.w);

  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${H}`);
  svg.setAttribute("role", "img");
  svg.setAttribute(
    "aria-label",
    `A street with ${Math.round(painted * 100)}% of its buildings painted green`
  );

  function facade(parent, b, color) {
    const { x, w, h, roof } = b;
    const top = H - 8 - h;
    shape(parent, "rect", { x, y: top, width: w, height: h, fill: color });
    if (roof === "gable")
      shape(parent, "path", {
        d: `M${x - 3} ${top}L${x + w / 2} ${top - 26}L${x + w + 3} ${top}Z`,
        fill: color,
      });
    if (roof === "tank") {
      shape(parent, "rect", { x: x + w * 0.55, y: top - 24, width: 22, height: 18, rx: 3, fill: color });
      shape(parent, "path", {
        d: `M${x + w * 0.55 + 4} ${top - 7}v7M${x + w * 0.55 + 18} ${top - 7}v7`,
        stroke: color,
        "stroke-width": 3,
      });
    }
  }

  function openings(parent, b) {
    const { x, w, h, roof } = b;
    const top = H - 8 - h;
    const cols = Math.max(2, Math.floor(w / 26));
    const step = w / cols;
    const glass = { fill: "#17342c", "fill-opacity": 0.42 };
    for (let y = top + 14; y < H - 58; y += 28)
      for (let c = 0; c < cols; c++)
        shape(parent, "rect", { x: x + step * c + step / 2 - 6, y, width: 12, height: 15, ...glass });
    if (roof === "awning") {
      shape(parent, "rect", { x: x + 10, y: H - 40, width: w - 20, height: 32, ...glass });
      shape(parent, "path", {
        d: `M${x + 4} ${H - 38}l6 -11h${w - 20}l6 11Z`,
        fill: "#f3f6f1",
      });
    } else {
      shape(parent, "rect", { x: x + w / 2 - 8, y: H - 36, width: 16, height: 28, ...glass });
    }
  }

  const defs = shape(svg, "defs", {});
  const street = shape(svg, "g", { transform: `scale(${scale} 1)` });
  const level = Math.min(1, Math.max(0, painted)) * buildings.length;

  for (const b of buildings) {
    const share = Math.min(1, Math.max(0, level - b.i));
    facade(street, b, GREYS[b.i % GREYS.length]);
    if (share > 0) {
      const full = b.h + 30;
      const clip = shape(defs, "clipPath", { id: `paint${b.i}` });
      shape(clip, "rect", {
        x: b.x - 4,
        y: H - 8 - full * share,
        width: b.w + 8,
        height: full * share,
      });
      const coat = shape(street, "g", { "clip-path": `url(#paint${b.i})` });
      facade(coat, b, GREENS[b.i % GREENS.length]);
    }
    openings(street, b);
  }
  shape(svg, "rect", { x: 0, y: H - 8, width, height: 8, fill: "#17342c" });
  host.replaceChildren(svg);
}
