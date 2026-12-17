/**
 * Publication-Grade Graph Exporters (SVG, Markdown, JSON) stripped of transient UI chrome.
 * Mirrors the Ultra-HD Cosmic renderer: ZENITH abyssal backdrop, trimmed quadratic Bezier
 * endpoint-gradient filaments, parallel edge separation, precision arrowheads, and luminous orbs.
 */

import {
  resolveEdgeKindSpec,
  resolveNodeVisualSpec,
  type CanonicalCorpusModel,
  type DeterministicLayoutState,
} from './model';
import {
  computeParallelEdgeOffsets,
  computeTrimmedBezierGeometry,
} from './physics-engine';
import { escapeXml, sanitizeMetric, sanitizeText } from './sanitize';

export interface SvgExportOptions {
  background: 'cosmic' | 'transparent';
  visibleNodeIds?: ReadonlySet<string>;
  visibleEdgeKinds?: ReadonlySet<string>;
  includeLabels?: boolean;
  padding?: number;
}

export function computeBezierControlPoint(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  curvature = 0.16,
): { cx: number; cy: number } {
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const dx = x2 - x1;
  const dy = y2 - y1;
  return {
    cx: Number((mx - dy * curvature).toFixed(2)),
    cy: Number((my + dx * curvature).toFixed(2)),
  };
}

export function exportGraphToSvg(
  model: CanonicalCorpusModel,
  layout: DeterministicLayoutState,
  options: SvgExportOptions = { background: 'cosmic' },
): string {
  const pad = sanitizeMetric(options.padding, 96, 24, 300);
  const includeLabels = options.includeLabels ?? model.nodes.length <= 450;

  const activeNodes = model.nodes.filter(
    (n) => (!options.visibleNodeIds || options.visibleNodeIds.has(n.id)) && layout.positions.has(n.id),
  );
  const activeNodeSet = new Set(activeNodes.map((n) => n.id));
  const activeEdges = model.edges.filter(
    (e) =>
      activeNodeSet.has(e.source) &&
      activeNodeSet.has(e.target) &&
      (!options.visibleEdgeKinds || options.visibleEdgeKinds.has(e.kind)),
  );
  const parallelMeta = computeParallelEdgeOffsets(activeEdges);

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const n of activeNodes) {
    const p = layout.positions.get(n.id)!;
    if (p.x - p.radius < minX) minX = p.x - p.radius;
    if (p.x + p.radius > maxX) maxX = p.x + p.radius;
    if (p.y - p.radius < minY) minY = p.y - p.radius;
    if (p.y + p.radius > maxY) maxY = p.y + p.radius;
  }

  if (!Number.isFinite(minX)) {
    minX = -400;
    maxX = 400;
    minY = -250;
    maxY = 250;
  }

  const vx = Math.floor(minX - pad);
  const vy = Math.floor(minY - pad);
  const vw = Math.max(400, Math.ceil(maxX - minX + pad * 2));
  const vh = Math.max(300, Math.ceil(maxY - minY + pad * 2));
  const cx = vx + vw / 2;
  const cy = vy + vh / 2;

  const lines: string[] = [];
  lines.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="${vw}" height="${vh}" role="img" aria-label="Nihiltheos Cosmic Knowledge Graph">`,
  );
  lines.push('  <defs>');
  lines.push('    <radialGradient id="nt-cosmic-void" cx="50%" cy="48%" r="72%">');
  lines.push('      <stop offset="0%" stop-color="#070D21" />');
  lines.push('      <stop offset="56%" stop-color="#040610" />');
  lines.push('      <stop offset="100%" stop-color="#030305" />');
  lines.push('    </radialGradient>');

  const seenColors = new Set<string>();
  for (const n of activeNodes) {
    const spec = resolveNodeVisualSpec(n.nodeType);
    const gid = `orb-${spec.key.replace(/[^a-z0-9_-]/gi, '')}`;
    if (seenColors.has(gid)) continue;
    seenColors.add(gid);
    lines.push(`    <radialGradient id="${gid}" cx="50%" cy="50%" r="50%">`);
    lines.push(`      <stop offset="0%" stop-color="${spec.coreHex}" stop-opacity="1" />`);
    lines.push(`      <stop offset="35%" stop-color="${spec.bloomHex}" stop-opacity="0.88" />`);
    lines.push(`      <stop offset="68%" stop-color="${spec.bloomHex}" stop-opacity="0.22" />`);
    lines.push(`      <stop offset="100%" stop-color="${spec.bloomHex}" stop-opacity="0" />`);
    lines.push('    </radialGradient>');
  }

  // Per-edge linear gradients matching source-to-target typological hues
  activeEdges.forEach((e, idx) => {
    const a = layout.positions.get(e.source)!;
    const b = layout.positions.get(e.target)!;
    const srcNode = model.byId.get(e.source);
    const tgtNode = model.byId.get(e.target);
    const srcHex = e.status === 'disputed' ? '#FFA020' : resolveNodeVisualSpec(srcNode?.nodeType ?? 'concept').bloomHex;
    const tgtHex = e.status === 'disputed' ? '#FF2060' : resolveNodeVisualSpec(tgtNode?.nodeType ?? 'concept').bloomHex;
    lines.push(
      `    <linearGradient id="eg-${idx}" gradientUnits="userSpaceOnUse" x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}">`,
    );
    lines.push(`      <stop offset="0%" stop-color="${srcHex}" stop-opacity="0.85" />`);
    lines.push(`      <stop offset="100%" stop-color="${tgtHex}" stop-opacity="0.85" />`);
    lines.push('    </linearGradient>');
  });

  lines.push('  </defs>');

  if (options.background === 'cosmic') {
    lines.push(`  <rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="url(#nt-cosmic-void)" />`);
    const ringBase = Math.min(vw, vh) * 0.14;
    for (let i = 1; i <= 4; i++) {
      lines.push(
        `  <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(ringBase * i).toFixed(1)}" fill="none" stroke="rgba(0,243,255,0.055)" stroke-width="1" />`,
      );
    }
  }

  // Trimmed quadratic Bezier optical filaments + precision arrowheads
  lines.push('  <g id="filaments" fill="none" stroke-linecap="round">');
  activeEdges.forEach((e, idx) => {
    const a = layout.positions.get(e.source)!;
    const b = layout.positions.get(e.target)!;
    const edgeSpec = resolveEdgeKindSpec(e.kind);
    const meta = parallelMeta.get(e.id);
    const geom = computeTrimmedBezierGeometry(
      a.x,
      a.y,
      a.radius,
      b.x,
      b.y,
      b.radius,
      meta?.parallelOffset ?? (edgeSpec.isLatent ? -20 : 18),
    );
    const dashAttr = edgeSpec.dashed ? ' stroke-dasharray="4 5"' : '';
    const stroke = edgeSpec.isLatent ? '#BD00FF' : `url(#eg-${idx})`;
    const opacity = edgeSpec.isLatent ? '0.45' : '0.78';
    const coreWidth = edgeSpec.isLatent ? 1.05 : 1.15 + e.confidence * 0.85;

    // Soft chromatic outer conduit glow for explicit links
    if (!edgeSpec.isLatent) {
      lines.push(
        `    <path d="M ${geom.x0.toFixed(2)} ${geom.y0.toFixed(2)} Q ${geom.cx.toFixed(2)} ${geom.cy.toFixed(2)} ${geom.x1.toFixed(2)} ${geom.y1.toFixed(2)}" stroke="${stroke}" stroke-width="${(coreWidth * 2.6).toFixed(2)}" stroke-opacity="0.16" />`,
      );
    }
    lines.push(
      `    <path d="M ${geom.x0.toFixed(2)} ${geom.y0.toFixed(2)} Q ${geom.cx.toFixed(2)} ${geom.cy.toFixed(2)} ${geom.x1.toFixed(2)} ${geom.y1.toFixed(2)}" stroke="${stroke}" stroke-width="${coreWidth.toFixed(2)}" stroke-opacity="${opacity}"${dashAttr} />`,
    );

    // Precision arrowhead at trimmed target perimeter for explicit edges
    if (!edgeSpec.isLatent) {
      const headLen = 7.5;
      const spread = 0.42;
      const ax = geom.x1 - Math.cos(geom.endAngle - spread) * headLen;
      const ay = geom.y1 - Math.sin(geom.endAngle - spread) * headLen;
      const bx = geom.x1 - Math.cos(geom.endAngle + spread) * headLen;
      const by = geom.y1 - Math.sin(geom.endAngle + spread) * headLen;
      const tgtHex =
        e.status === 'disputed'
          ? '#FF2060'
          : resolveNodeVisualSpec(model.byId.get(e.target)?.nodeType ?? 'concept').bloomHex;
      lines.push(
        `    <polygon points="${geom.x1.toFixed(2)},${geom.y1.toFixed(2)} ${ax.toFixed(2)},${ay.toFixed(2)} ${bx.toFixed(2)},${by.toFixed(2)}" fill="${tgtHex}" fill-opacity="0.86" />`,
      );
    }
  });
  lines.push('  </g>');

  // Multi-layer luminous orbs + crisp typography
  lines.push('  <g id="orbs">');
  for (const n of activeNodes) {
    const p = layout.positions.get(n.id)!;
    const spec = resolveNodeVisualSpec(n.nodeType);
    const gid = `orb-${spec.key.replace(/[^a-z0-9_-]/gi, '')}`;
    const haloR = Number((p.radius * (p.isHub ? 3.1 : 2.4)).toFixed(1));
    lines.push(
      `    <circle cx="${p.x}" cy="${p.y}" r="${haloR}" fill="url(#${gid})" opacity="${p.isHub ? '0.78' : '0.56'}" />`,
    );
    lines.push(
      `    <circle cx="${p.x}" cy="${p.y}" r="${p.radius.toFixed(1)}" fill="${spec.bloomHex}" stroke="${spec.coreHex}" stroke-width="1.25" />`,
    );
    lines.push(
      `    <circle cx="${(p.x - p.radius * 0.16).toFixed(1)}" cy="${(p.y - p.radius * 0.16).toFixed(1)}" r="${Math.max(2, p.radius * 0.36).toFixed(1)}" fill="#F4FEFF" />`,
    );
    if (n.isParadox) {
      lines.push(
        `    <circle cx="${p.x}" cy="${p.y}" r="${(p.radius + 5).toFixed(1)}" fill="none" stroke="#FF2060" stroke-width="1.4" stroke-dasharray="4 3" />`,
      );
    }
    if (includeLabels) {
      const labelColor = options.background === 'cosmic' ? '#F1F5F9' : '#181B20';
      const labelHalo = options.background === 'cosmic' ? '#030305' : '#FDFCF9';
      const text = escapeXml(n.label.length > 34 ? `${n.label.slice(0, 32)}…` : n.label);
      lines.push(
        `    <text x="${p.x}" y="${(p.y + p.radius + 14).toFixed(1)}" text-anchor="middle" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="${p.isHub ? '11.5' : '10'}" font-weight="${p.isHub ? '600' : '500'}" fill="${labelColor}" stroke="${labelHalo}" stroke-width="3.2" paint-order="stroke">${text}</text>`,
      );
    }
  }
  lines.push('  </g>');
  lines.push('</svg>');

  return lines.join('\n');
}

export function exportGraphToMarkdown(
  model: CanonicalCorpusModel,
  options: { title?: string; visibleNodeIds?: ReadonlySet<string> } = {},
): string {
  const title = sanitizeText(options.title, 'Nihiltheos Ω — Knowledge Graph Outline');
  const lines: string[] = [
    `# ${title}`,
    '',
    `- **Mode**: \`${model.mode}\``,
    `- **Nodes**: ${model.stats.totalNodes} (Orphans preserved: ${model.stats.orphanCount})`,
    `- **Explicit Citations / Hierarchy**: ${model.stats.explicitEdgeCount}`,
    `- **Inferred / Latent Links**: ${model.stats.latentEdgeCount}`,
    '',
  ];

  const allowed = (id: string) => !options.visibleNodeIds || options.visibleNodeIds.has(id);
  const visited = new Set<string>();

  const renderSubtree = (nodeId: string, depth: number) => {
    if (visited.has(nodeId) || !allowed(nodeId)) return;
    visited.add(nodeId);
    const node = model.byId.get(nodeId);
    if (!node) return;

    const headingLevel = Math.min(6, depth + 2);
    const prefix = depth < 4 ? `${'#'.repeat(headingLevel)} ` : `${'  '.repeat(depth - 4)}- `;
    lines.push(`${prefix}${node.label} _(${node.nodeType}, deg ${node.degree})_`);

    if (node.gloss && node.gloss !== `${node.nodeType} node`) {
      lines.push(`  ${node.gloss}`);
    }
    for (const q of node.quotes.slice(0, 3)) {
      const attr = q.attribution ? ` — ${q.attribution}` : '';
      const span = q.sourcePath ? ` \`[${q.sourcePath} ${q.start}..${q.end}]\`` : '';
      lines.push(`  > "${q.text}"${attr}${span}`);
    }

    const outgoing = model.edges.filter((e) => e.source === nodeId && allowed(e.target));
    for (const e of outgoing.slice(0, 8)) {
      const tgt = model.byId.get(e.target);
      if (!tgt) continue;
      const badge = e.origin === 'inferred' ? '[Latent / Inferred]' : '[Explicit]';
      lines.push(`  - ${badge} \`${e.relationLabel}\` → **${tgt.label}**`);
    }
    lines.push('');

    for (const childId of node.childrenIds) {
      renderSubtree(childId, depth + 1);
    }
  };

  const roots = model.nodes.filter((n) => n.parentId === null && allowed(n.id));
  for (const r of roots) {
    renderSubtree(r.id, 0);
  }
  for (const n of model.nodes) {
    if (!visited.has(n.id) && allowed(n.id)) {
      renderSubtree(n.id, 0);
    }
  }

  return lines.join('\n').trim() + '\n';
}

export function exportGraphToJson(
  model: CanonicalCorpusModel,
  layout: DeterministicLayoutState,
): string {
  const payload = {
    schema: 'nihiltheos-cosmic-graph/2.0.0',
    mode: model.mode,
    seed: layout.seed,
    stats: model.stats,
    nodes: model.nodes.map((n) => {
      const p = layout.positions.get(n.id);
      return {
        id: n.id,
        slug: n.slug,
        label: n.label,
        nodeType: n.nodeType,
        parentId: n.parentId,
        degree: n.degree,
        betweenness: n.betweenness,
        isParadox: n.isParadox,
        isOrphan: n.isOrphan,
        provisional: n.provisional,
        gloss: n.gloss,
        quotes: n.quotes,
        position: p ? { x: p.x, y: p.y, radius: p.radius, isHub: p.isHub } : null,
      };
    }),
    edges: model.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      kind: e.kind,
      relationLabel: e.relationLabel,
      status: e.status,
      origin: e.origin,
      confidence: e.confidence,
      rationale: e.rationale,
    })),
  };
  return JSON.stringify(payload, null, 2);
}
