'use strict';

const layout = require('./drawio_flow_layout.ts');
const FRAME_SCRIPT = require('./drawio_flow_frame_script.ts');

/** Helpers the layout module needs from this file (lazy: CANVAS is defined below). */
function layoutHelpers() {
  return {
    baseCanvas: CANVAS,
    isPageHeading,
    isPageSubheading,
    contentBounds: (page) => layout.contentBounds(page, layoutHelpers())
  };
}

function fitScale(page, canvas) { return layout.fitScale(page, canvas, layoutHelpers()); }
function contentBounds(page) { return layout.contentBounds(page, layoutHelpers()); }
const cardType = layout.cardType;
const { projectionInsets } = layout;

/**
 * Renders a drawio page as a self-contained animated HTML/SVG scene.
 *
 * The drawio architecture files are the source of truth for topology, so the animated
 * WebP diagrams are literal ports of the pages: same boxes, same colours, same labels,
 * same orthogonal routing. Links are pushed through `roundCorners` so no connector is
 * ever a hard elbow, and every process box carries an explicit `◈ <agent>` tag that is
 * a separate DOM element from the box label (`data-agent`), never inferred by a test
 * from the title text.
 */

const { roundCorners } = require('./flow_path_geometry.ts');

const ROSTER = ['sannin', 'genin', 'kage', 'chunin', 'jonin', 'anbu', 'tokubetsu-jonin', 'akatsuki', 'yamanaka'];
const HOST_AGENTS = ROSTER.concat(['host']);
const AGENT_RX = ROSTER.map((name) => ({ name, rx: new RegExp(`\\b${name.replace('-', '[- _]?')}s?\\b`, 'i') }));

// ── Konoha kit visual grammar ───────────────────────────────────────────────
// Topology comes from drawio; the LOOK is the frozen konoha-qa-flow.webp idiom:
// white rounded cards with a hued top bar and a soft drop shadow, 700-weight
// titles over 500-weight detail, dashed connectors riding a soft tinted track,
// mono ◈ agent tags, and a dotted brand wash behind the page. Drawio colours
// snap onto the six-hue kit palette so all nineteen tabs read as one family.
// Boxes never animate: only the connectors carry motion.
const KIT = {
  azure: '#3B82F6',
  teal: '#14B8A6',
  violet: '#8B5CF6',
  amber: '#F97316',
  emerald: '#10B981',
  crimson: '#EF4444',
  slate: '#64748B'
};
const KIT_SURFACE = '#FAFBFD';
const KIT_PANEL = '#F8FAFC';
const KIT_INK = '#0F172A';
const KIT_BODY = '#475569';
const KIT_MUTED = '#64748B';

/** Per-cell wording overrides (drawio stays verbatim; only the WebP is condensed). */
const LABEL_OVERRIDES = {
  'p13-qfb': 'fix backend code\nAPIs · routes · ops',
  'p15-akatsuki': 'Zero-Trust Attack Audit\ntoken validation · container\nboundaries'
};

/** Card inset on every side; text boxes are drawn from `box + CARD_PAD` inward. */
const CARD_PAD = 6;

const FONT_SANS = "'Inter', 'Noto Sans', 'DejaVu Sans', sans-serif";
const FONT_MONO = "'JetBrains Mono', 'DejaVu Sans Mono', monospace";

function esc(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function num(value) {
  return String(Math.round(value * 100) / 100);
}

/**
 * Owning ninja for a cell: explicit `agent=` style wins, else id/label mentions.
 * Annotation cells (titles, legends, notes) never own an agent — a page title that
 * happens to name a ninja must not render an agent tag or steal label height.
 */
function agentOf(vertex) {
  if (isTextBox(vertex)) return '';
  const explicit = vertex.style.agent;
  if (explicit && String(explicit).toLowerCase() === 'none') return '';
  if (explicit && HOST_AGENTS.includes(String(explicit).toLowerCase())) return String(explicit).toLowerCase();
  const haystack = `${vertex.id} ${vertex.label}`;
  for (const { name, rx } of AGENT_RX) if (rx.test(haystack)) return name;
  return '';
}

/**
 * Page heading = the document title / subtitle annotations pinned to the top band.
 * These are suppressed in the projection: the page label belongs in the bottom
 * caption only, so diagrams carry no top header.
 */
function isPageHeading(vertex, pageHeight) {
  if (!isTextBox(vertex) || !vertex.box || !(pageHeight > 0)) return false;
  return /^p\d+-title$/i.test(vertex.id) && vertex.box.y < pageHeight * 0.12;
}

/**
 * The subtitle line under the title: same top band, the only annotation cell
 * sitting just below the heading row. Titles go to the caption; captions stay short.
 */
function isPageSubheading(vertex, pageHeight, headingBottom) {
  if (!isTextBox(vertex) || !vertex.box || !(pageHeight > 0)) return false;
  if (vertex.box.y >= pageHeight * 0.12) return false;
  return vertex.box.y > headingBottom - 1;
}

/** Drawio writes `fillColor=none` for transparent annotation cells, not an absent key. */
function isTextBox(vertex) {
  const fill = vertex.style.fillColor;
  return vertex.style.text !== undefined && (!fill || fill === 'none');
}

function isNumberedStep(vertex) {
  return /^\d+\.\s/.test(vertex.label);
}

function pointOnBorder(box, toward, hint) {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  // drawio exit/entry hints are fractions of the box (0..1), exactly as the drawio tab reads them.
  if (hint && hint.x !== undefined) return { x: box.x + box.w * Number(hint.x), y: box.y + box.h * Number(hint.y) };
  const dx = toward.x - cx;
  const dy = toward.y - cy;
  if (!dx && !dy) return { x: cx, y: cy };
  const sx = dx ? (box.w / 2) / Math.abs(dx) : Infinity;
  const sy = dy ? (box.h / 2) / Math.abs(dy) : Infinity;
  const t = Math.min(sx, sy);
  return { x: cx + dx * t, y: cy + dy * t };
}

function polylineD(points) {
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${num(p.x)} ${num(p.y)}`).join(' ');
}

function elbowChain(start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (Math.abs(dx) < 1 || Math.abs(dy) < 1) return [start, end];
  if (Math.abs(dx) >= Math.abs(dy)) {
    const midX = start.x + dx / 2;
    return [start, { x: midX, y: start.y }, { x: midX, y: end.y }, end];
  }
  const midY = start.y + dy / 2;
  return [start, { x: start.x, y: midY }, { x: end.x, y: midY }, end];
}

/** Build the rounded `d` string for an edge, honouring explicit drawio waypoints. */
function routeEdge(edge, vertexById) {  // -> { d, mid } | null
  const src = vertexById.get(edge.source);
  const tgt = vertexById.get(edge.target);
  const sp = edge.sourcePoint || null;
  const tp = edge.targetPoint || null;
  const waypoints = edge.points.slice();

  // If neither vertex nor explicit point exists at an end, we can fall back to the other end.
  const hasStart = Boolean(src || sp || waypoints.length);
  const hasEnd = Boolean(tgt || tp || waypoints.length);
  if (!hasStart || !hasEnd) return null;

  const firstPt = waypoints[0] || tp || (tgt ? { x: tgt.box.x + tgt.box.w / 2, y: tgt.box.y + tgt.box.h / 2 } : null);
  const lastPt = waypoints[waypoints.length - 1] || sp || (src ? { x: src.box.x + src.box.w / 2, y: src.box.y + src.box.h / 2 } : null);

  let start;
  if (src) {
    const hint = src.style.exitX !== undefined ? { x: src.style.exitX, y: src.style.exitY } : null;
    start = pointOnBorder(src.box, firstPt || { x: src.box.x + src.box.w / 2, y: src.box.y + src.box.h / 2 }, hint);
  } else if (sp) {
    start = sp;
  } else {
    start = waypoints[0];
  }

  let end;
  if (tgt) {
    const hint = tgt.style.entryX !== undefined ? { x: tgt.style.entryX, y: tgt.style.entryY } : null;
    end = pointOnBorder(tgt.box, lastPt || { x: tgt.box.x + tgt.box.w / 2, y: tgt.box.y + tgt.box.h / 2 }, hint);
  } else if (tp) {
    end = tp;
  } else {
    end = waypoints[waypoints.length - 1];
  }

  if (!start || !end) return null;

  let chain;
  if (waypoints.length) {
    chain = [start, ...waypoints, end];
  } else if (edge.style.edgeStyle) {
    chain = elbowChain(start, end);
  } else {
    chain = [start, end];
  }

  const mid = chain[Math.floor((chain.length - 1) / 2)];
  return { d: roundCorners(polylineD(chain), 9), mid };
}

/** Characters that fit on one line inside a box at a given font size. */
function charsPerLine(width, size) {
  return Math.max(8, Math.floor((width - 12) / (size * 0.5)));
}

/** Greedy word wrap used when a drawio line is wider than its box. */
function reflowLine(line, capacity) {
  const words = line.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let current = '';
  for (const word of words) {
    if (!current) current = word;
    else if (`${current} ${word}`.length <= capacity) current += ` ${word}`;
    else { out.push(current); current = word; }
  }
  if (current) out.push(current);
  // Balance a lopsided break so the last line is never a single short word.
  if (out.length > 1) {
    const [prev, last] = [out[out.length - 2], out[out.length - 1]];
    const prevWords = prev.split(' ');
    if (prevWords.length > 1 && last.length < capacity * 0.34) {
      const moved = prevWords.pop();
      out[out.length - 2] = prevWords.join(' ');
      out[out.length - 1] = `${moved} ${last}`;
    }
  }
  return out;
}

/**
 * The WebP is a *simplified* rendering of the drawio tab: identical topology, condensed
 * wording. Simplification is deterministic (long parentheticals dropped, over-wide lines
 * re-wrapped, line count capped to the box height) so every diagram can be regenerated and
 * reviewed from the drawio source alone.
 */
function simplifyLabel(vertex) {
  if (LABEL_OVERRIDES[vertex.id]) return LABEL_OVERRIDES[vertex.id];
  const raw = String(vertex.label || '');
  if (isTextBox(vertex)) {
    const sentence = raw.replace(/\s+/g, ' ').trim();
    return sentence.length > 118 ? `${sentence.slice(0, 117).replace(/[\s,;:]\S*$/, '')}\u2026` : raw;
  }
  const agent = agentOf(vertex);
  // simplifyLabel works in drawio coordinates with the drawio font size, which is wider than
  // the projected kit type; it only guards degenerate cases, cardLines does the real cut.
  const capacity = charsPerLine(vertex.box.w, Number(vertex.style.fontSize || 16.5));
  const reserve = agent ? 12 : 0;
  const maxLines = Math.max(2, Math.floor((vertex.box.h - 8 - reserve) / 10.5));
  let lines = raw.split('\n')
    .map((line) => line.replace(/\s*\(([^)]{38,})\)/g, '').replace(/\s{2,}/g, ' ').trim())
    .filter(Boolean);
  if (agent) {
    // The `◈ agent` tag already names the owner, so drop a duplicated label prefix.
    const prefix = new RegExp(`^${agent.replace('-', '[- _]?')}\\s*:\\s*`, 'i');
    lines = lines.map((line, index) => (index === 0 ? line.replace(prefix, '') : line));
  }
  lines = lines.flatMap((line) => (line.length > capacity ? reflowLine(line, capacity) : [line]));
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = `${kept[maxLines - 1].slice(0, Math.max(4, capacity - 1))}\u2026`;
    lines = kept;
  }
  return lines.join('\n');
}

function rgbOf(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!match) return null;
  const value = parseInt(match[1], 16);
  return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 };
}

/** Snap a drawio colour onto the kit palette so every page shares one family. */
function hueOf(color, fallback) {
  const rgb = rgbOf(color);
  if (!rgb) return fallback || KIT.violet;
  let best = fallback || KIT.violet;
  let bestDistance = Infinity;
  for (const hex of Object.values(KIT)) {
    const candidate = rgbOf(hex);
    if (!candidate) continue;
    const distance = (candidate.r - rgb.r) ** 2 + (candidate.g - rgb.g) ** 2 + (candidate.b - rgb.b) ** 2;
    if (distance < bestDistance) { bestDistance = distance; best = hex; }
  }
  return best;
}

function hueKey(hex) {
  const found = Object.keys(KIT).find((key) => KIT[key] === hex);
  return found || 'violet';
}

/** Container cells (swimlanes, groups, big enclosures) draw as kit panels, not cards. */
function isPanel(vertex) {
  if (vertex.style.swimlane || vertex.style.group) return true;
  return vertex.box.w >= 360 && vertex.box.h >= 150;
}

/** Drawio label split into trimmed rows, with 2+ spaces collapsed the way the drawio tab is. */
function cardLines(vertex) {
  const label = LABEL_OVERRIDES[vertex.id] || String(vertex.label || '');
  return label.split('\n').map((line) => line.trim().replace(/\s{2,}/g, ' ')).filter(Boolean);
}

function textDiv(rect, text, opt) {
  const { x, y, w, h } = rect;
  const justify = opt.align === 'left' ? 'flex-start' : opt.align === 'right' ? 'flex-end' : 'center';
  const textAlign = opt.align === 'left' ? 'left' : opt.align === 'right' ? 'right' : 'center';
  return `<foreignObject x="${num(x)}" y="${num(y)}" width="${num(Math.max(8, w))}" height="${num(Math.max(8, h))}">`
    + `<div xmlns="http://www.w3.org/1999/xhtml" style="display:flex;align-items:${opt.vertical || 'center'};justify-content:${justify};`
    + `height:100%;font-family:${FONT_SANS};font-size:${num(opt.size)}px;font-weight:${opt.weight};color:${opt.color};`
    + `line-height:1.16;text-align:${textAlign};white-space:pre-wrap;overflow:hidden;">${text}</div></foreignObject>`;
}

/**
 * Average glyph advance used for every width budget: 0.56 em is an upper bound for the kit
 * type stack at weight 500-700, so a line cut to it can never overrun its box.
 */
const GLYPH_EM = 0.56;

/** Truncate a condensed line so it never wraps past the box it belongs to. */
function fitOneLine(text, width, size) {
  const capacity = Math.max(10, Math.floor(width / (size * GLYPH_EM)));
  if (text.length <= capacity) return text;
  return `${text.slice(0, capacity - 1).replace(/[\s,;:\u00b7]\S*$/, '')}\u2026`;
}

/**
 * Lay out a card's rows so every row fits its width budget at a legible size. A drawio line
 * written on two lines keeps its first line as the title and the rest as the detail; a single
 * long line is stepped down in type first, and only split on a word boundary when even the
 * 12px floor cannot hold it — which keeps the wording instead of ending the card in `...`.
 */
function fitCardRows(lines, width, type, usable) {

  const fits = (text, size) => text.length * size * GLYPH_EM <= width;
  const detailSize = (titleSize) => Math.min(type.detail, Math.max(12, titleSize - 1));
  // Drawio wraps card copy at its 12px default, so a line that fitted there fits here at that
  // size; the kit type only grows it when the whole row still fits within the card.
  const drawioSize = Number(type.fontSize) || 12;
  // A single line that drawio wrapped cannot fit at 12 either, so the title keeps the kit size
  // and is cut on a word boundary; only the stacked form is pinned to the 12px default.
  const fitsAtDrawio = lines[0].length * drawioSize * GLYPH_EM <= width;
  const stepDown = Math.max(12, Math.min(type.title,
    fitsAtDrawio ? drawioSize : type.title,
    width / (Math.max(8, lines[0].length) * GLYPH_EM)));
  // Two rows only when the agent tag still has its room under the detail; re-fit the title at
  // the next smaller size so a card that can host both rows keeps its second line.
  // The detail row keeps at least the 11px tag height, so two rows always leave the tag its band.
  const twoRowRoom = (titleSize) => usable >= titleSize * 1.17 + 1 + Math.max(11, detailSize(titleSize)) * 1.17;
  const pack = (title, titleSize, detail) => {
    let size = detailSize(titleSize);
    let trimmed = detail;
    if (detail && !twoRowRoom(titleSize)) {
      const smaller = Math.max(12, titleSize - 1.5);
      if (twoRowRoom(smaller)) { titleSize = smaller; trimmed = fits(title, smaller) ? title : fitOneLine(title, width, smaller); size = detailSize(smaller); }
      else trimmed = '';
    }
    // The tag band is already outside `usable`, so a detail row here can never reach the tag.
    return { title, titleSize, detail: trimmed ? fitOneLine(trimmed, width, size) : '', detailSize: size };
  };
  if (lines.length > 1) {
    // The first drawio line is the card name; the remaining lines are its one detail line.
    const title = fits(lines[0], stepDown) ? lines[0] : fitOneLine(lines[0], width, stepDown);
    return pack(title, stepDown, lines.slice(1).join(' \u00b7 '));
  }
  const whole = lines[0];
  if (fits(whole, stepDown)) return pack(whole, stepDown, '');
  const room = Math.floor(width / (stepDown * GLYPH_EM));
  const pivot = whole.slice(0, room + 2).lastIndexOf(' ');
  if (pivot <= 0) return { title: fitOneLine(whole, width, stepDown), titleSize: stepDown, detail: '', detailSize: detailSize(stepDown) };
  return pack(whole.slice(0, pivot), stepDown, whole.slice(pivot + 1));
}

/** Kit card labels: 700-weight title over one 500-weight detail line, inside the box. */
function labelMarkup(vertex, agent, insets = { typeScale: 1 }) {
  const { box, style } = vertex;
  const lines = cardLines(vertex);
  if (!lines.length) return '';
  const detailLines = lines.slice(1);
  if (isPanel(vertex)) {
    const head = Math.min(28, box.h * 0.4);
    const panelTitle = fitOneLine(lines[0], box.w - 16, 16);
    const title = textDiv({ x: box.x + 8, y: box.y + 2, w: box.w - 16, h: head }, esc(panelTitle),
      { size: 16, weight: 700, color: KIT_INK, align: 'left' });
    if (!detailLines.length || box.h < 52) return title;
    const available = box.h - head - 10;
    const maxLines = Math.max(1, Math.floor(available / 16));
    const kept = detailLines.slice(0, maxLines);
    if (detailLines.length > maxLines) kept[kept.length - 1] = `${kept[kept.length - 1].slice(0, 60)}\u2026`;
    return title + textDiv({ x: box.x + 8, y: box.y + head + 2, w: box.w - 16, h: available }, kept.map((line) => esc(line)).join('<br/>'),
      { size: 13.5, weight: 500, color: KIT_MUTED, align: 'left', vertical: 'flex-start' });
  }
  if (style.rhombus) {
    const innerW = box.w * 0.56;
    const innerH = box.h * 0.5;
    const label = lines.join(' \u00b7 ');
    // Decision text never shrinks below 12 and is never replaced by a bare `...`: the size is
    // chosen so the longest drawio line fits the rhombus, and multi-line labels keep a row each.
    const widest = Math.max(...lines.map((line) => line.length), 6);
    const size = Math.max(12, Math.min(17, box.h * 0.17, innerW / 9, (innerW - 12) / (widest * GLYPH_EM)));
    // Two rows, or `spec valid?` collapses to `spec ·…`, which hides the question the gate asks.
    const twoRows = lines.length > 1;
    const text = twoRows ? lines.join('\n') : fitOneLine(label, innerW, size);
    return textDiv({ x: box.x + (box.w - innerW) / 2, y: box.y + (box.h - innerH) / 2, w: innerW, h: innerH }, esc(text).replace(/\n/g, '<br/>'),
      { size, weight: 700, color: KIT_INK });
  }
  const type = { ...cardType(box, vertex.id, insets.typeScale), fontSize: style.fontSize };
  const width = Math.max(8, box.w - CARD_PAD * 2);
  const top = style.shape === 'cylinder3'
    ? box.y + Math.min(9, box.h / 5) + 2
    : box.y + (box.h >= 44 ? 3 : 2) + 2;
  // The agent tag is drawn 6px above the card's bottom edge and stands ~11px tall; a card with
  // a tag reserves that band, so the tag never prints over the card's last text row.
  const tagBand = agent ? Math.min(20, box.h * 0.35) : 0;
  const rows = fitCardRows(lines, width, type, box.h - (top - box.y) - tagBand);
  const lineTitle = rows.titleSize * 1.17 + 1;
  const title = textDiv({ x: box.x + CARD_PAD, y: top, w: width, h: lineTitle }, esc(rows.title),
    { size: rows.titleSize, weight: 700, color: KIT_INK });
  if (!rows.detail) return title;
  // The detail row sits directly under the title and ends above the tag band.
  const detailHeight = Math.max(0, box.y + box.h - tagBand - (top + lineTitle));
  return title + textDiv({ x: box.x + CARD_PAD, y: top + lineTitle, w: width, h: detailHeight },
    esc(rows.detail), { size: rows.detailSize, weight: 500, color: KIT_BODY, vertical: 'flex-start' });
}

function agentTagMarkup(vertex, agent) {
  if (!agent || vertex.box.h < 34 || isTextBox(vertex) || isPanel(vertex)) return '';
  const accent = hueOf(vertex.style.strokeColor, KIT.violet);
  return `<text class="card-agent" data-agent="${esc(agent)}" x="${num(vertex.box.x + 10)}" y="${num(vertex.box.y + vertex.box.h - 6)}"`
    + ` font-family="${FONT_MONO}" font-size="11" font-weight="700" letter-spacing="0.3" fill="${accent}">\u25c8 ${esc(agent)}</text>`;
}

function cylinderMarkup(vertex, accent) {
  const { box } = vertex;
  const rx = box.w / 2;
  const ry = Math.min(9, box.h / 5);
  const body = `M ${num(box.x)} ${num(box.y + ry)} L ${num(box.x)} ${num(box.y + box.h - ry)}`
    + ` A ${num(rx)} ${num(ry)} 0 0 0 ${num(box.x + box.w)} ${num(box.y + box.h - ry)}`
    + ` L ${num(box.x + box.w)} ${num(box.y + ry)} Z`;
  const cap = `<ellipse cx="${num(box.x + rx)}" cy="${num(box.y + ry)}" rx="${num(rx)}" ry="${num(ry)}"`
    + ` fill="#FFFFFF" stroke="${accent}" stroke-width="1.8"/>`;
  return `<path d="${body}" fill="#FFFFFF" stroke="${accent}" stroke-width="1.8" stroke-linejoin="round"/>${cap}`;
}

function shapeMarkup(vertex) {
  const { box, style } = vertex;
  const accent = hueOf(style.strokeColor, KIT.violet);
  const dash = style.dashed ? ' stroke-dasharray="5 4"' : '';
  if (isPanel(vertex)) {
    return `<rect x="${num(box.x)}" y="${num(box.y)}" width="${num(box.w)}" height="${num(box.h)}" rx="12"`
      + ` fill="${KIT_PANEL}" stroke="${accent}" stroke-width="1.4"${dash} filter="url(#panelShadow)"/>`;
  }
  if (style.shape === 'cylinder3') return cylinderMarkup(vertex, accent);
  if (style.rhombus) {
    const pts = [[box.x + box.w / 2, box.y], [box.x + box.w, box.y + box.h / 2], [box.x + box.w / 2, box.y + box.h], [box.x, box.y + box.h / 2]];
    return `<polygon points="${pts.map((p) => `${num(p[0])},${num(p[1])}`).join(' ')}" fill="url(#cardSurface)"`
      + ` stroke="${accent}" stroke-width="1.8"${dash} stroke-linejoin="round" filter="url(#cardShadow)"/>`;
  }
  const radius = Math.min(11, Math.max(4, box.h / 4));
  const barH = box.h >= 44 ? 4 : 3;
  return `<rect x="${num(box.x)}" y="${num(box.y)}" width="${num(box.w)}" height="${num(box.h)}" rx="${num(radius)}"`
    + ` fill="url(#cardSurface)" stroke="${accent}" stroke-width="1.8" filter="url(#cardShadow)"${dash}/>`
    + `<rect x="${num(box.x + 2)}" y="${num(box.y + 2)}" width="${num(Math.max(4, box.w - 4))}" height="${num(barH)}"`
    + ` rx="${num(barH / 2)}" fill="${accent}"/>`;
}

/** Edge label pill: short drawio verbiage only, in the connector's kit hue. */
function edgeLabelMarkup(edge, mid, accent) {
  const raw = String(edge.label || '').trim();
  if (!raw) return '';
  const label = raw.length > 24 ? `${raw.slice(0, 23).replace(/[\s,;/]+$/, '')}\u2026` : raw;
  const width = label.length * 5.2 + 8;
  return `<rect x="${num(mid.x - width / 2)}" y="${num(mid.y - 7)}" width="${num(width)}" height="14" rx="7"`
    + ` fill="#FFFFFF" stroke="${accent}" stroke-opacity="0.35" filter="url(#panelShadow)"/>`
    + `<text x="${num(mid.x)}" y="${num(mid.y + 3.3)}" text-anchor="middle" font-family="${FONT_SANS}"`
    + ` font-size="13" font-weight="700" fill="${accent}">${esc(label)}</text>`;
}

function textNodeMarkup(vertex) {
  const { box, style } = vertex;
  const raw = Number(style.fontSize || 12);
  const heading = raw >= 16;
  const size = heading ? Math.min(Math.max(raw, 18), 28) : 15;
  const weight = heading ? 800 : 500;
  const color = heading ? KIT_INK : KIT_MUTED;
  const justify = style.align === 'center' ? 'center' : style.align === 'right' ? 'flex-end' : 'flex-start';
  const text = esc(simplifyLabel(vertex)).replace(/\n/g, '<br/>');
  return `<foreignObject x="${num(box.x)}" y="${num(box.y - 1)}" width="${num(Math.max(8, box.w))}" height="${num(Math.max(10, box.h + 3))}">`
    + `<div xmlns="http://www.w3.org/1999/xhtml" style="display:flex;align-items:center;justify-content:${justify};height:100%;`
    + `font-family:${FONT_SANS};font-size:${num(size)}px;font-weight:${weight};color:${color};line-height:1.2;`
    + `text-align:${style.align || 'left'};white-space:pre-wrap;overflow:hidden;">${text}</div></foreignObject>`;
}

/**
 * One group per drawio cell. Boxes stay static for the whole loop (the user asked for
 * motion on the arrows only), so `data-step` here is a flow ordinal used to phase the
 * connector pulses, not an opacity reveal.
 */
function revealGroup(step, inner, cell, kind) {
  return `<g class="reveal" data-step="${step}" data-cell="${esc(cell)}" data-kind="${esc(kind)}">${inner}</g>`;
}

function stepPlan(page) {
  const drawable = page.vertices.filter((v) => !isTextBox(v));
  const ordered = drawable.slice().sort((a, b) => (a.box.y - b.box.y) || (a.box.x - b.box.x));
  const steps = new Map();
  const buckets = 6;
  ordered.forEach((v, i) => steps.set(v.id, Math.floor((i / Math.max(1, ordered.length)) * buckets)));
  for (const edge of page.edges) {
    const s = steps.get(edge.source);
    const t = steps.get(edge.target);
    if (s === undefined && t === undefined) continue;
    steps.set(edge.id, Math.max(s === undefined ? 0 : s, t === undefined ? 0 : t));
  }
  const max = Math.max(0, ...steps.values());
  return { steps, total: max + 1 };
}

function svgForPage(page, options) {
  const scale = fitScale(page, options);
  const insets = projectionInsets(page);
  const { steps, total } = stepPlan(page);
  const markerColors = new Map();
  const vertexById = new Map(page.vertices.map((v) => [v.id, v]));
  const parts: string[] = [];

  const pageHeight = page.pageHeight || page.height || 0;
  const headingBottom = Math.max(0, ...page.vertices.filter((v) => isPageHeading(v, pageHeight)).map((v) => v.box.y + v.box.h));
  for (const vertex of page.vertices) {
    if (isPageHeading(vertex, pageHeight) || isPageSubheading(vertex, pageHeight, headingBottom)) {
      // Suppressed visually (the label lives in the bottom caption), but still
      // projected as an anchor so the topology audit sees every drawio cell.
      parts.push(`<g class="heading-anchor" data-cell="${esc(vertex.id)}" data-kind="heading" aria-hidden="true"/>`);
      continue;
    }
    if (isTextBox(vertex)) {
      parts.push(revealGroup(-1, textNodeMarkup(vertex), vertex.id, 'text'));
      continue;
    }
    const agent = agentOf(vertex);
    const inner = shapeMarkup(vertex) + labelMarkup(vertex, agent, insets) + agentTagMarkup(vertex, agent);
    parts.push(revealGroup(-1, inner, vertex.id, 'vertex'));
  }

  for (const edge of page.edges) {
    const route = routeEdge(edge, vertexById);
    if (!route) continue;
    const accent = hueOf(edge.style.strokeColor, KIT.slate);
    const key = hueKey(accent);
    markerColors.set(key, accent);
    const d = route.d;
    const phase = num((steps.get(edge.id) || 0) / Math.max(1, total));
    const inner = `<path class="bg-track" d="${d}" fill="none" stroke="${accent}" stroke-width="6" stroke-opacity="0.14"`
      + ` stroke-linecap="round" stroke-linejoin="round"/>`
      + `<path class="flow-path" d="${d}" fill="none" stroke="${accent}" stroke-width="2.2" stroke-linecap="round"`
      + ` stroke-linejoin="round" stroke-dasharray="8 6" marker-end="url(#arrow-${key})"/>`
      + `<path class="pulse" data-phase="${phase}" d="${d}" fill="none" stroke="${accent}" stroke-width="3"`
      + ` stroke-linecap="round" opacity="0.4"/>`
      + edgeLabelMarkup(edge, route.mid, accent);
    parts.push(revealGroup(steps.get(edge.id) || 0, inner, edge.id, 'edge'));
  }

  // Bottom-centre caption only: the page label itself, with its drawio tab
  // number stripped and no version suffix. No top header is drawn anywhere.
  const footerY = page.pageHeight - 16;
  const caption = String(page.name).replace(/^\s*\d+\s*[.)-]?\s*/, '');
  const footer = `<text x="${num(page.pageWidth / 2)}" y="${num(footerY)}" text-anchor="middle" fill="${KIT_INK}"`
    + ` font-family="${FONT_SANS}" font-size="22" font-weight="800" letter-spacing="0.02em">`
    + `${esc(caption)}</text>`;

  // Centre the drawing itself on the viewBox centre, minus half the reserved caption
  // band on wide pages so the caption sits below the drawing instead of inside it.
  // contentBounds() walks page vertices only, so the caption never biases the aim.
  const bounds = contentBounds(page);
  const cx = bounds ? (bounds.minX + bounds.maxX) / 2 : page.pageWidth / 2;
  const cy = bounds ? (bounds.minY + bounds.maxY) / 2 : page.pageHeight / 2;
  const shiftX = page.pageWidth / 2 - cx;
  const shiftY = page.pageHeight / 2 - cy - insets.bottomCaption / 2;
  // The caption stays pinned to the page edge, outside that band.
  const footerShift = insets.bottomCaption > 0 ? ` translate(0 ${num(insets.bottomCaption / 2)})` : '';
  return {
    steps: total,
    svg: `<svg width="${num(page.pageWidth * scale)}" height="${num(page.pageHeight * scale)}"`
      + ` viewBox="0 0 ${page.pageWidth} ${page.pageHeight}" xmlns="http://www.w3.org/2000/svg">`
      + `<defs>${kitDefs(markerColors)}</defs>${kitBackground(page)}`
      + `<g transform="translate(${num(shiftX)} ${num(shiftY)})">${parts.join('')}</g>`
      + `<g transform="translate(${num(shiftX)} 0)${footerShift}">${footer}</g></svg>`
  };
}

/** Kit defs: card shadow, dotted paper, brand wash and one arrow per page hue. */
function kitDefs(markerColors) {
  const markers = [...markerColors.entries()].map(([key, color]) => `<marker id="arrow-${key}" viewBox="0 0 10 8"`
    + ` refX="8" refY="4" markerUnits="userSpaceOnUse" markerWidth="9" markerHeight="7.2" orient="auto">`
    + `<path d="M 0 1 L 8 4 L 0 7 L 1.5 4 Z" fill="${color}"/></marker>`).join('');
  return '<filter id="cardShadow" x="-15%" y="-15%" width="135%" height="135%">'
    + '<feDropShadow dx="0" dy="2" stdDeviation="3" flood-color="#0F172A" flood-opacity="0.05"/>'
    + '<feDropShadow dx="0" dy="6" stdDeviation="8" flood-color="#0F172A" flood-opacity="0.08"/></filter>'
    + '<filter id="panelShadow" x="-5%" y="-5%" width="110%" height="110%">'
    + '<feDropShadow dx="0" dy="2" stdDeviation="4" flood-color="#0F172A" flood-opacity="0.04"/></filter>'
    + '<linearGradient id="cardSurface" x1="0%" y1="0%" x2="0%" y2="100%">'
    + '<stop offset="0%" stop-color="#FFFFFF"/>'
    + '<stop offset="100%" stop-color="#F8FAFC"/></linearGradient>'
    + '<pattern id="dotgrid" width="22" height="22" patternUnits="userSpaceOnUse">'
    + '<circle cx="1.4" cy="1.4" r="1.1" fill="#94A3B8" opacity="0.18"/></pattern>'
    + '<radialGradient id="brandWash" cx="50%" cy="28%" r="72%">'
    + '<stop offset="0%" stop-color="#3B82F6" stop-opacity="0.05"/>'
    + '<stop offset="100%" stop-color="#3B82F6" stop-opacity="0"/></radialGradient>'
    + markers;
}

function kitBackground(page) {
  const w = num(page.pageWidth);
  const h = num(page.pageHeight);
  return `<rect width="${w}" height="${h}" fill="${KIT_SURFACE}"/>`
    + `<rect width="${w}" height="${h}" fill="url(#dotgrid)"/>`
    + `<rect width="${w}" height="${h}" fill="url(#brandWash)"/>`;
}

function pageHtml(page, options) {
  const { svg, steps } = svgForPage(page, options);
  return `<!DOCTYPE html><html><head><meta charset="utf-8"/>
<style>
  @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@500;700&display=swap');
  html, body { margin: 0; padding: 0; background: ${options.bg || KIT_SURFACE}; }
  body { width: ${options.width}px; height: ${options.height}px; overflow: hidden; }
  .stage { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; }
  svg { display: block; }
  .reveal { opacity: 1; }
</style>
<script>${FRAME_SCRIPT}</script></head>
<body data-steps="${steps}"><div class="stage">${svg}</div></body></html>`;
}

const CANVAS = { width: 1200, height: 816 };

/**
 * Uniform scale for the 1250x850 pages *after* the 4% canvas safety margin:
 * 0.96 x (1200/1250) = 0.9216 on both axes. Kept for documentation and tests.
 */
const CANVAS_SCALE_1250 = 0.9216;

/** Canonical animated asset name per drawio page (kept stable for docs + tests). */
const CANONICAL_NAMES = {
  '08 Orchestrator Task Artifact Flow': 'konoha-orchestration-flow.webp',
  '09 Jonin Taste-Skill Frontend Engine': 'konoha-jonin-flow.webp',
  '11 Kage Pre-Delivery Reviewer Workflow Gate': 'konoha-kage-gate.webp',
  '13 QA Automation Workflow': 'konoha-qa-flow.webp',
  '14 Remote Access & Telegram Inbound/Outbound': 'konoha-telegram-flow.webp',
  '16 Akatsuki Security Controls & Dual-Mode Lab Lifecycle': 'konoha-akatsuki-flow.webp',
  '17 Yamanaka Image-to-3D Asset Pipeline': 'konoha-yamanaka-3d-flow.webp',
  '19 Authenticated Local Web UI & Ingress Queue': 'konoha-web-ingress-flow.webp',
  '18 LangGraph.js Orchestration Runtime': 'konoha-langgraph-flow.webp'
};

function slugForPage(name) {
  return String(name)
    .toLowerCase()
    .replace(/&/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function assetNameFor(page) {
  if (CANONICAL_NAMES[page.name]) return CANONICAL_NAMES[page.name];
  const prefix = page.name.match(/^(\d+)/);
  const nn = prefix ? prefix[1] : 'x';
  return `konoha-flow-${nn}-${slugForPage(page.name.replace(/^\d+\s*/, ''))}.webp`;
}

module.exports = {
  pageHtml,
  svgForPage,
  fitScale,
  projectionInsets,
  CANVAS_SCALE_1250,
  routeEdge,
  agentOf,
  isNumberedStep,
  assetNameFor,
  slugForPage,
  CANVAS,
  ROSTER,
  HOST_AGENTS,
  CANONICAL_NAMES
};
