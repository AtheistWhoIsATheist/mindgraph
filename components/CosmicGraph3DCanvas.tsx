'use client';

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import * as d3 from 'd3';
import type { GraphLensFilter, HighlightStyle } from '@/lib/companion/types';
import {
  CANONICAL_LAYOUT_SEED,
  resolveEdgeKindSpec,
  resolveNodeVisualSpec,
  type CanonicalCorpusModel,
  type CanonicalEdge,
  type DeterministicLayoutState,
} from '@/lib/graph/model';
import {
  type LabelDisplayMode,
  type PhysicsTelemetry,
} from '@/lib/graph/physics-engine';
import {
  CosmicPhysicsEngine3D,
  computeTrimmedBezier3D,
  evaluateBezier3D,
  solveProjectedLabels3D,
  type ProjectedLabelCandidate3D,
  type TrimmedBezier3D,
} from '@/lib/graph/physics-engine-3d';
import {
  getNodeHeatScore,
  interpolateHeatColor,
  type DialecticalPathResult,
  type EgoNeighborhoodResult,
  type GraphLayoutPreset,
  type HeatMapMetric,
  type WorkbenchNodeMetrics,
} from '@/lib/graph/analytics-workbench';
import type { CosmicGraphHandle } from './CosmicGraphCanvas';

export interface CosmicGraph3DCanvasProps {
  model: CanonicalCorpusModel;
  resolution: number;
  labelMode: LabelDisplayMode;
  autoOrbit: boolean;
  visibleNodeIds: ReadonlySet<string>;
  tempRevealedNodeIds: ReadonlySet<string>;
  collapsedDescendantCounts: ReadonlyMap<string, number>;
  visibleEdgeKinds: ReadonlySet<string>;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  focusedNodeId: string | null;
  focusNodeIds: ReadonlySet<string> | null;
  focusEdgeIds: ReadonlySet<string> | null;
  searchMatchIds: ReadonlySet<string>;
  activeSearchMatchId: string | null;
  highlightedNodeIds: ReadonlySet<string>;
  highlightedEdgeIds: ReadonlySet<string>;
  highlightStyle: HighlightStyle;
  activeLens: GraphLensFilter | null;
  reducedMotion: boolean;
  layoutPreset?: GraphLayoutPreset;
  heatMapMetric?: HeatMapMetric;
  workbenchMetrics?: ReadonlyMap<string, WorkbenchNodeMetrics>;
  selectedNodeIds?: ReadonlySet<string>;
  pathfindingMode?: boolean;
  pathSourceId?: string | null;
  pathTargetId?: string | null;
  dialecticalPath?: DialecticalPathResult | null;
  egoNeighborhood?: EgoNeighborhoodResult | null;
  onSelectNode: (nodeId: string, opts?: { shiftKey?: boolean }) => void;
  onSelectEdge: (edge: CanonicalEdge) => void;
  onDoubleClickNode: (nodeId: string) => void;
  onZoomChange?: (zoom: number) => void;
  onTelemetryChange?: (telemetry: PhysicsTelemetry) => void;
  onAutoOrbitChange?: (enabled: boolean) => void;
  onFallbackTo2D?: () => void;
}

interface HoverCard3D {
  title: string;
  subtitle: string;
  badge: string;
  detail: string;
  isLatent: boolean;
  accentHex: string;
  x: number;
  y: number;
}

interface NodeMeshEntry {
  id: string;
  sphere: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  corona: THREE.Sprite;
  orbitRing: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial> | null;
  baseColor: THREE.Color;
  accentHex: string;
  radius: number;
  isHub: boolean;
  ringTiltX: number;
  ringTiltY: number;
  ringSpeed: number;
}

interface EdgeLineEntry {
  edge: CanonicalEdge;
  sourceId: string;
  targetId: string;
  line: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial | THREE.LineDashedMaterial>;
  positions: Float32Array;
  colors: Float32Array;
  isLatent: boolean;
  isDisputed: boolean;
  parallelOffset: number;
  phaseOffset: number;
  sourceColor: THREE.Color;
  targetColor: THREE.Color;
  accentHex: string;
  lastGeom: TrimmedBezier3D | null;
  lastPathTint: 0 | 1 | 2;
}

interface FlyToAnimation {
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  startTarget: THREE.Vector3;
  endTarget: THREE.Vector3;
  elapsed: number;
  duration: number;
}

const CURVE_SEGMENTS = 18;
const CURVE_POINTS = CURVE_SEGMENTS + 1;
const UP_AXIS = new THREE.Vector3(0, 1, 0);

function getCompanionHighlightHex(style: HighlightStyle): string {
  switch (style) {
    case 'lineage':
      return '#38E8FF';
    case 'dialectical_tension':
      return '#F5B041';
    case 'apophatic_bridge':
      return '#FB7185';
    case 'synthesis':
    default:
      return '#34D399';
  }
}

function detectSoftwareWebGL(): { supported: boolean; isSoftware: boolean } {
  if (typeof document === 'undefined') return { supported: false, isSoftware: true };
  try {
    const probe = document.createElement('canvas');
    const gl =
      (probe.getContext('webgl2') as WebGL2RenderingContext | null) ||
      (probe.getContext('webgl') as WebGLRenderingContext | null);
    if (!gl) return { supported: false, isSoftware: true };
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererStr = debugInfo ? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) ?? '') : '';
    const isSoftware = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(rendererStr);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { supported: true, isSoftware };
  } catch {
    return { supported: false, isSoftware: true };
  }
}

function createSoftCoronaTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size * 0.5;
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.95)');
    grad.addColorStop(0.18, 'rgba(255, 255, 255, 0.52)');
    grad.addColorStop(0.45, 'rgba(255, 255, 255, 0.15)');
    grad.addColorStop(0.78, 'rgba(255, 255, 255, 0.03)');
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createStarTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size * 0.5;
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
    grad.addColorStop(0.32, 'rgba(226, 232, 240, 0.55)');
    grad.addColorStop(1, 'rgba(226, 232, 240, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Custom GLSL Fresnel Rim + Incandescent Core shader for cinema-grade HD node orbs.
 */
function createFresnelOrbMaterial(baseColor: THREE.Color): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: true,
    uniforms: {
      uColor: { value: baseColor.clone() },
      uCoreColor: { value: new THREE.Color('#F8FAFC') },
      uOpacity: { value: 1.0 },
      uHighlight: { value: 0.0 },
      uRimBoost: { value: 1.15 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mvPosition.xyz;
        vNormalView = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform vec3 uCoreColor;
      uniform float uOpacity;
      uniform float uHighlight;
      uniform float uRimBoost;
      varying vec3 vNormalView;
      varying vec3 vViewPos;

      void main() {
        vec3 N = normalize(vNormalView);
        vec3 V = normalize(vViewPos);
        vec3 L = normalize(vec3(0.45, 0.65, 0.62));
        vec3 H = normalize(L + V);

        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float ndotl = clamp(dot(N, L), 0.0, 1.0);
        float fresnel = pow(1.0 - ndotv, 2.35);
        float coreCenter = pow(ndotv, 2.8);
        float spec = pow(clamp(dot(N, H), 0.0, 1.0), 36.0);

        // Rich shaded sphere body + luminous incandescent center + crisp Fresnel rim
        vec3 shaded = uColor * (0.44 + 0.56 * ndotl);
        vec3 incandescent = mix(shaded, uCoreColor, coreCenter * (0.48 + uHighlight * 0.28));
        vec3 rim = mix(uColor, uCoreColor, 0.45) * fresnel * (uRimBoost + uHighlight * 0.65);
        vec3 finalRgb = incandescent + rim + uCoreColor * spec * 0.55;

        gl_FragColor = vec4(finalRgb, uOpacity);
      }
    `,
  });
}

/**
 * Smoky Midnight-Gunmetal cosmic sky dome shader (`#090C12` core -> `#121826` zenith).
 * Zero stark `#000000` black, zero purple tones.
 */
function createSkyDomeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uZenith: { value: new THREE.Color('#121826') },
      uHorizon: { value: new THREE.Color('#161F30') },
      uNadir: { value: new THREE.Color('#090C12') },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uZenith;
      uniform vec3 uHorizon;
      uniform vec3 uNadir;
      varying vec3 vDir;
      void main() {
        float h = clamp(vDir.y * 0.5 + 0.5, 0.0, 1.0);
        vec3 low = mix(uNadir, uHorizon, smoothstep(0.0, 0.52, h));
        vec3 col = mix(low, uZenith, smoothstep(0.48, 1.0, h));
        // Subtle radial slate-cyan nebula warmth near the equator
        float eq = exp(-pow(vDir.y * 3.1, 2.0));
        col += vec3(0.014, 0.024, 0.036) * eq;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(56, 232, 255, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

const CosmicGraph3DCanvas = forwardRef<CosmicGraphHandle, CosmicGraph3DCanvasProps>(
  function CosmicGraph3DCanvas(
    {
      model,
      resolution,
      labelMode,
      autoOrbit,
      visibleNodeIds,
      tempRevealedNodeIds,
      collapsedDescendantCounts,
      visibleEdgeKinds,
      selectedNodeId,
      selectedEdgeId,
      focusedNodeId,
      focusNodeIds,
      focusEdgeIds,
      searchMatchIds,
      activeSearchMatchId,
      highlightedNodeIds,
      highlightedEdgeIds,
      highlightStyle,
      activeLens,
      reducedMotion,
      layoutPreset = 'force',
      heatMapMetric = 'none',
      workbenchMetrics,
      selectedNodeIds,
      pathfindingMode = false,
      pathSourceId = null,
      pathTargetId = null,
      dialecticalPath = null,
      egoNeighborhood = null,
      onSelectNode,
      onSelectEdge,
      onDoubleClickNode,
      onZoomChange,
      onTelemetryChange,
      onAutoOrbitChange,
      onFallbackTo2D,
    },
    ref,
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const webglMountRef = useRef<HTMLDivElement | null>(null);
    const labelCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const [hoverCard, setHoverCard] = useState<HoverCard3D | null>(null);
    const [statusBadge, setStatusBadge] = useState<string>('SIMULATING');
    const [placedLabelCount, setPlacedLabelCount] = useState<number>(0);

    // Build deterministic 3D physics engine whenever canonical topology changes
    const modelSignature = useMemo(
      () => `${model.mode}:${model.rootId ?? 'none'}:${model.nodes.length}:${model.edges.length}`,
      [model.edges.length, model.mode, model.nodes.length, model.rootId],
    );

    const engineRef = useRef<CosmicPhysicsEngine3D | null>(null);
    const engineSigRef = useRef<string>('');
    if (!engineRef.current || engineSigRef.current !== modelSignature) {
      engineRef.current = new CosmicPhysicsEngine3D(model, {
        seed: CANONICAL_LAYOUT_SEED,
        resolution,
        reducedMotion,
        layoutPreset,
      });
      engineSigRef.current = modelSignature;
    }

    // Keep resolution, layoutPreset & reducedMotion synchronized on live 3D engine
    useEffect(() => {
      engineRef.current?.setResolution(resolution);
    }, [resolution]);

    useEffect(() => {
      engineRef.current?.setLayoutPreset(layoutPreset);
    }, [layoutPreset]);

    useEffect(() => {
      if (reducedMotion && engineRef.current) {
        engineRef.current.settleSynchronously(model.nodes.length > 400 ? 48 : 160);
      }
    }, [model.nodes.length, reducedMotion]);

    // Ref bag so the WebGL render loop reads fresh React props without re-mounting the GPU context
    const stateRef = useRef({
      model,
      labelMode,
      autoOrbit,
      visibleNodeIds,
      tempRevealedNodeIds,
      collapsedDescendantCounts,
      visibleEdgeKinds,
      selectedNodeId,
      selectedEdgeId,
      focusedNodeId,
      focusNodeIds,
      focusEdgeIds,
      searchMatchIds,
      activeSearchMatchId,
      highlightedNodeIds,
      highlightedEdgeIds,
      highlightStyle,
      activeLens,
      reducedMotion,
      layoutPreset,
      heatMapMetric,
      workbenchMetrics,
      selectedNodeIds,
      pathfindingMode,
      pathSourceId,
      pathTargetId,
      dialecticalPath,
      egoNeighborhood,
      onSelectNode,
      onSelectEdge,
      onDoubleClickNode,
      onZoomChange,
      onTelemetryChange,
      onAutoOrbitChange,
      onFallbackTo2D,
    });
    stateRef.current = {
      model,
      labelMode,
      autoOrbit,
      visibleNodeIds,
      tempRevealedNodeIds,
      collapsedDescendantCounts,
      visibleEdgeKinds,
      selectedNodeId,
      selectedEdgeId,
      focusedNodeId,
      focusNodeIds,
      focusEdgeIds,
      searchMatchIds,
      activeSearchMatchId,
      highlightedNodeIds,
      highlightedEdgeIds,
      highlightStyle,
      activeLens,
      reducedMotion,
      layoutPreset,
      heatMapMetric,
      workbenchMetrics,
      selectedNodeIds,
      pathfindingMode,
      pathSourceId,
      pathTargetId,
      dialecticalPath,
      egoNeighborhood,
      onSelectNode,
      onSelectEdge,
      onDoubleClickNode,
      onZoomChange,
      onTelemetryChange,
      onAutoOrbitChange,
      onFallbackTo2D,
    };

    // Imperative bridge refs shared between WebGL lifecycle and useImperativeHandle
    const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
    const controlsRef = useRef<OrbitControls | null>(null);
    const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
    const flyToRef = useRef<FlyToAnimation | null>(null);
    const renderOnceRef = useRef<(() => void) | null>(null);
    const hoveredNodeIdRef = useRef<string | null>(null);
    const hoveredEdgeIdRef = useRef<string | null>(null);

    const scheduleFlyTo = useCallback(
      (target: THREE.Vector3, camPos: THREE.Vector3, immediate = false) => {
        const cam = cameraRef.current;
        const controls = controlsRef.current;
        if (!cam || !controls) return;
        if (immediate || stateRef.current.reducedMotion) {
          flyToRef.current = null;
          cam.position.copy(camPos);
          controls.target.copy(target);
          controls.update();
          return;
        }
        flyToRef.current = {
          startPos: cam.position.clone(),
          endPos: camPos.clone(),
          startTarget: controls.target.clone(),
          endTarget: target.clone(),
          elapsed: 0,
          duration: 0.65,
        };
      },
      [],
    );

    const fitBoundingSphere = useCallback(
      (visibleOnly: ReadonlySet<string> | undefined, immediate = false) => {
        const engine = engineRef.current;
        const cam = cameraRef.current;
        const controls = controlsRef.current;
        if (!engine || !cam || !controls) return;

        const sphere = engine.getBoundingSphere(visibleOnly);
        const fovRad = THREE.MathUtils.degToRad(cam.fov);
        const aspect = Math.max(0.5, cam.aspect || 1.5);
        const hFov = 2 * Math.atan(Math.tan(fovRad * 0.5) * aspect);
        const limitingFov = Math.min(fovRad, hFov);
        const dist = Math.max(
          160,
          Math.min(1350, (sphere.radius / Math.sin(limitingFov * 0.5)) * 1.12),
        );

        // Preserve current viewing direction if valid, otherwise use cinematic orbital angle
        const dir = cam.position.clone().sub(controls.target);
        if (dir.lengthSq() < 1) {
          dir.set(0.32, 0.24, 0.92);
        }
        dir.normalize();
        const target = new THREE.Vector3(sphere.cx, sphere.cy, sphere.cz);
        const endPos = target.clone().addScaledVector(dir, dist);
        scheduleFlyTo(target, endPos, immediate);
      },
      [scheduleFlyTo],
    );

    const focusNode3D = useCallback(
      (nodeId: string, scaleHint?: number) => {
        const engine = engineRef.current;
        const cam = cameraRef.current;
        const controls = controlsRef.current;
        if (!engine || !cam || !controls) return;
        const nd = engine.nodeById.get(nodeId);
        if (!nd) return;

        const target = new THREE.Vector3(nd.x, nd.y, nd.z);
        const dir = cam.position.clone().sub(controls.target);
        if (dir.lengthSq() < 1) dir.set(0.28, 0.22, 0.94);
        dir.normalize();
        const desiredDist = Math.max(
          115,
          Math.min(340, (220 / Math.max(0.6, scaleHint ?? 1.25)) + nd.radius * 4),
        );
        const endPos = target.clone().addScaledVector(dir, desiredDist);
        scheduleFlyTo(target, endPos, false);
      },
      [scheduleFlyTo],
    );

    // Imperative handle compatible with CosmicGraphCanvas + GraphSurface
    useImperativeHandle(
      ref,
      () => ({
        focusNode: (nodeId: string, scale?: number) => {
          focusNode3D(nodeId, scale);
        },
        fitMap: () => {
          fitBoundingSphere(stateRef.current.visibleNodeIds, false);
        },
        reCenter: () => {
          const cam = cameraRef.current;
          if (!cam) return;
          const engine = engineRef.current;
          const sphere = engine?.getBoundingSphere(stateRef.current.visibleNodeIds) ?? {
            cx: 0,
            cy: 0,
            cz: 0,
            radius: 220,
          };
          const fovRad = THREE.MathUtils.degToRad(cam.fov);
          const dist = Math.max(240, Math.min(1100, (sphere.radius / Math.sin(fovRad * 0.5)) * 1.15));
          const target = new THREE.Vector3(sphere.cx, sphere.cy, sphere.cz);
          const endPos = target.clone().add(new THREE.Vector3(dist * 0.28, dist * 0.22, dist * 0.93));
          scheduleFlyTo(target, endPos, false);
        },
        fitSelection: () => {
          const s = stateRef.current;
          if (s.selectedNodeId) {
            focusNode3D(s.selectedNodeId, 1.45);
          } else {
            fitBoundingSphere(s.visibleNodeIds, false);
          }
        },
        zoomIn: () => {
          const cam = cameraRef.current;
          const controls = controlsRef.current;
          if (!cam || !controls) return;
          const offset = cam.position.clone().sub(controls.target);
          const nextLen = Math.max(75, offset.length() * 0.78);
          offset.setLength(nextLen);
          scheduleFlyTo(controls.target.clone(), controls.target.clone().add(offset), false);
        },
        zoomOut: () => {
          const cam = cameraRef.current;
          const controls = controlsRef.current;
          if (!cam || !controls) return;
          const offset = cam.position.clone().sub(controls.target);
          const nextLen = Math.min(1850, offset.length() * 1.28);
          offset.setLength(nextLen);
          scheduleFlyTo(controls.target.clone(), controls.target.clone().add(offset), false);
        },
        resetView: () => {
          fitBoundingSphere(stateRef.current.visibleNodeIds, false);
        },
        getZoom: () => {
          const cam = cameraRef.current;
          const controls = controlsRef.current;
          if (!cam || !controls) return 1;
          const dist = cam.position.distanceTo(controls.target);
          return Number(Math.max(0.2, Math.min(4.5, 420 / Math.max(60, dist))).toFixed(2));
        },
        togglePhysics: () => {
          const eng = engineRef.current;
          if (!eng) return false;
          const paused = eng.togglePlayPause();
          stateRef.current.onTelemetryChange?.(eng.getTelemetry());
          return paused;
        },
        reheatPhysics: () => {
          const eng = engineRef.current;
          if (!eng) return;
          eng.reheat(0.7);
          stateRef.current.onTelemetryChange?.(eng.getTelemetry());
        },
        togglePinNode: (nodeId: string) => {
          const eng = engineRef.current;
          if (!eng) return false;
          const pinned = eng.togglePin(nodeId);
          stateRef.current.onTelemetryChange?.(eng.getTelemetry());
          return pinned;
        },
        unpinAll: () => {
          const eng = engineRef.current;
          if (!eng) return;
          eng.unpinAll();
          stateRef.current.onTelemetryChange?.(eng.getTelemetry());
        },
        getLayoutSnapshot: (): DeterministicLayoutState => {
          return (
            engineRef.current?.toLayoutSnapshot() ?? {
              seed: CANONICAL_LAYOUT_SEED,
              positions: new Map(),
              bounds: { minX: -200, maxX: 200, minY: -150, maxY: 150 },
              quadtree: d3.quadtree(),
              computeMs: 0,
              quadtreeMs: 0,
            }
          );
        },
        getNodeScreenPoint: (nodeId: string) => {
          const eng = engineRef.current;
          const cam = cameraRef.current;
          const host = containerRef.current;
          if (!eng || !cam || !host) return null;
          const nd = eng.nodeById.get(nodeId);
          if (!nd) return null;
          const v = new THREE.Vector3(nd.x, nd.y, nd.z).project(cam);
          if (v.z < -1 || v.z > 1) return null;
          const rect = host.getBoundingClientRect();
          return {
            x: (v.x * 0.5 + 0.5) * rect.width,
            y: (-v.y * 0.5 + 0.5) * rect.height,
          };
        },
        exportPng: (background: 'cosmic' | 'transparent') => {
          const renderer = rendererRef.current;
          const labelCanvas = labelCanvasRef.current;
          if (!renderer) return null;
          try {
            renderOnceRef.current?.();
            const glCanvas = renderer.domElement;
            const out = document.createElement('canvas');
            out.width = glCanvas.width;
            out.height = glCanvas.height;
            const ctx = out.getContext('2d');
            if (!ctx) return null;
            if (background === 'cosmic') {
              ctx.fillStyle = '#090C12';
              ctx.fillRect(0, 0, out.width, out.height);
            }
            ctx.drawImage(glCanvas, 0, 0, out.width, out.height);
            if (labelCanvas && labelCanvas.width > 0 && labelCanvas.height > 0) {
              ctx.drawImage(labelCanvas, 0, 0, out.width, out.height);
            }
            return out.toDataURL('image/png');
          } catch {
            return null;
          }
        },
      }),
      [fitBoundingSphere, focusNode3D, scheduleFlyTo],
    );

    // Sync OrbitControls autoRotate flag reactively
    useEffect(() => {
      if (controlsRef.current) {
        controlsRef.current.autoRotate = autoOrbit && !reducedMotion;
      }
    }, [autoOrbit, reducedMotion]);

    // Primary Three.js WebGL2 Scene + Render Loop Lifecycle
    useEffect(() => {
      const mount = webglMountRef.current;
      const container = containerRef.current;
      const labelCanvas = labelCanvasRef.current;
      const engine = engineRef.current;
      if (!mount || !container || !labelCanvas || !engine) return;

      const probe = detectSoftwareWebGL();
      if (!probe.supported) {
        stateRef.current.onFallbackTo2D?.();
        return;
      }
      const isSoftwareGl = probe.isSoftware;

      let renderer: THREE.WebGLRenderer;
      try {
        renderer = new THREE.WebGLRenderer({
          antialias: !isSoftwareGl,
          alpha: false,
          powerPreference: 'high-performance',
          preserveDrawingBuffer: true,
        });
      } catch {
        stateRef.current.onFallbackTo2D?.();
        return;
      }

      const initWidth = Math.max(320, container.clientWidth || 1080);
      const initHeight = Math.max(280, container.clientHeight || 680);
      const dpr = isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2.5);

      renderer.setPixelRatio(dpr);
      renderer.setSize(initWidth, initHeight, false);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.12;
      renderer.setClearColor(0x090c12, 1);

      const glCanvas = renderer.domElement;
      glCanvas.dataset.testid = 'cosmic-3d-webgl';
      glCanvas.style.width = '100%';
      glCanvas.style.height = '100%';
      glCanvas.style.display = 'block';
      glCanvas.style.outline = 'none';
      glCanvas.style.touchAction = 'none';

      mount.innerHTML = '';
      mount.appendChild(glCanvas);
      rendererRef.current = renderer;

      // Sync label canvas dimensions
      const labelDpr = isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2.5);
      labelCanvas.width = Math.round(initWidth * labelDpr);
      labelCanvas.height = Math.round(initHeight * labelDpr);
      labelCanvas.style.width = `${initWidth}px`;
      labelCanvas.style.height = `${initHeight}px`;

      // Scene + Fog + Perspective Camera
      const scene = new THREE.Scene();
      scene.fog = new THREE.FogExp2(0x0c111b, 0.00058);

      const camera = new THREE.PerspectiveCamera(48, initWidth / initHeight, 1, 5500);
      cameraRef.current = camera;

      // OrbitControls
      const controls = new OrbitControls(camera, glCanvas);
      controls.enableDamping = !isSoftwareGl;
      controls.dampingFactor = 0.065;
      controls.rotateSpeed = 0.72;
      controls.zoomSpeed = 0.95;
      controls.panSpeed = 0.85;
      controls.minDistance = 65;
      controls.maxDistance = 2100;
      controls.autoRotate = stateRef.current.autoOrbit && !stateRef.current.reducedMotion && !isSoftwareGl;
      controls.autoRotateSpeed = 0.55;
      controlsRef.current = controls;

      // Initial cinematic framing of the 3D bounding sphere
      const initSphere = engine.getBoundingSphere();
      const fovRad = THREE.MathUtils.degToRad(camera.fov);
      const initDist = Math.max(
        260,
        Math.min(1050, (initSphere.radius / Math.sin(fovRad * 0.5)) * 1.14),
      );
      controls.target.set(initSphere.cx, initSphere.cy, initSphere.cz);
      camera.position.set(
        initSphere.cx + initDist * 0.28,
        initSphere.cy + initDist * 0.2,
        initSphere.cz + initDist * 0.94,
      );
      controls.update();

      // Cancel active fly-to & auto-orbit immediately upon user pointer interaction
      const onControlsStart = () => {
        flyToRef.current = null;
        if (stateRef.current.autoOrbit) {
          controls.autoRotate = false;
          stateRef.current.onAutoOrbitChange?.(false);
        }
      };
      controls.addEventListener('start', onControlsStart);

      // Post-processing composer (real GPU only when not reducedMotion)
      let composer: EffectComposer | null = null;
      let bloomPass: UnrealBloomPass | null = null;
      if (!isSoftwareGl) {
        composer = new EffectComposer(renderer);
        composer.setPixelRatio(dpr);
        composer.setSize(initWidth, initHeight);
        composer.addPass(new RenderPass(scene, camera));
        bloomPass = new UnrealBloomPass(
          new THREE.Vector2(initWidth, initHeight),
          0.42,
          0.45,
          0.74,
        );
        composer.addPass(bloomPass);
      }

      // ---- 1. Smoky Midnight-Gunmetal Sky Dome ----
      const skyGeo = new THREE.SphereGeometry(2600, 32, 24);
      const skyMat = createSkyDomeMaterial();
      const skyDome = new THREE.Mesh(skyGeo, skyMat);
      scene.add(skyDome);

      // ---- 2. 3D Volumetric Starfield ----
      const starRng = d3.randomLcg(0.61803398875);
      const starCount = isSoftwareGl ? 700 : 1600;
      const starPos = new Float32Array(starCount * 3);
      const starCol = new Float32Array(starCount * 3);
      const starPalette = [
        new THREE.Color('#E2E8F0'),
        new THREE.Color('#BAE6FD'),
        new THREE.Color('#94A3B8'),
        new THREE.Color('#FDE68A'),
      ];
      for (let i = 0; i < starCount; i++) {
        const u = starRng();
        const v = starRng();
        const theta = u * Math.PI * 2;
        const phi = Math.acos(2 * v - 1);
        const r = 560 + starRng() * 1450;
        starPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
        starPos[i * 3 + 1] = r * Math.cos(phi);
        starPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
        const c = starPalette[Math.floor(starRng() * starPalette.length)];
        const intensity = 0.45 + starRng() * 0.55;
        starCol[i * 3] = c.r * intensity;
        starCol[i * 3 + 1] = c.g * intensity;
        starCol[i * 3 + 2] = c.b * intensity;
      }
      const starGeo = new THREE.BufferGeometry();
      starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
      starGeo.setAttribute('color', new THREE.BufferAttribute(starCol, 3));
      const starTex = createStarTexture();
      const starMat = new THREE.PointsMaterial({
        size: 3.6,
        map: starTex,
        vertexColors: true,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: true,
      });
      const starPoints = new THREE.Points(starGeo, starMat);
      scene.add(starPoints);

      // ---- 3. Subtle Spherical Astrolabe Meridian Rings (0.06 opacity) ----
      const astrolabeGroup = new THREE.Group();
      const meridianRadius = Math.max(210, initSphere.radius * 1.18);
      const meridianGeo = new THREE.TorusGeometry(meridianRadius, 0.55, 8, 128);
      const meridianMat = new THREE.MeshBasicMaterial({
        color: 0x64748b,
        transparent: true,
        opacity: 0.065,
        depthWrite: false,
      });
      const ringXY = new THREE.Mesh(meridianGeo, meridianMat);
      const ringXZ = new THREE.Mesh(meridianGeo, meridianMat);
      ringXZ.rotation.x = Math.PI * 0.5;
      const ringYZ = new THREE.Mesh(meridianGeo, meridianMat);
      ringYZ.rotation.y = Math.PI * 0.5;
      ringYZ.rotation.x = 0.25;
      astrolabeGroup.add(ringXY, ringXZ, ringYZ);
      scene.add(astrolabeGroup);

      // ---- 4. Shared Node Geometries & Textures ----
      const sharedSphereGeo = new THREE.SphereGeometry(1, 32, 32);
      const sharedHubRingGeo = new THREE.TorusGeometry(1.52, 0.045, 8, 64);
      const coronaTex = createSoftCoronaTexture();

      // Active selection rotating Ice-Cyan reticle (razor-sharp proportions at close zoom)
      const reticleGroup = new THREE.Group();
      const reticleOuterGeo = new THREE.TorusGeometry(1.56, 0.034, 12, 64);
      const reticleOuterMat = new THREE.MeshBasicMaterial({
        color: 0x38e8ff,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const reticleInnerGeo = new THREE.TorusGeometry(1.32, 0.02, 10, 48);
      const reticleInnerMat = new THREE.MeshBasicMaterial({
        color: 0xe2e8f0,
        transparent: true,
        opacity: 0.56,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const reticleOuter = new THREE.Mesh(reticleOuterGeo, reticleOuterMat);
      const reticleInner = new THREE.Mesh(reticleInnerGeo, reticleInnerMat);
      reticleInner.rotation.x = Math.PI * 0.38;
      reticleGroup.add(reticleOuter, reticleInner);
      reticleGroup.visible = false;
      scene.add(reticleGroup);

      // ---- 5. Build Luminous Node Orbs ----
      const nodeGroup = new THREE.Group();
      scene.add(nodeGroup);
      const nodeEntries: NodeMeshEntry[] = [];
      const nodeEntryById = new Map<string, NodeMeshEntry>();
      const pickableMeshes: THREE.Mesh[] = [];

      const canonNodes = stateRef.current.model.byId;
      engine.nodes.forEach((simNode, idx) => {
        const canon = canonNodes.get(simNode.id);
        const spec = resolveNodeVisualSpec(canon?.nodeType ?? 'concept');
        const baseColor = new THREE.Color(spec.bloomHex);

        const mat = createFresnelOrbMaterial(baseColor);
        const sphere = new THREE.Mesh(sharedSphereGeo, mat);
        sphere.scale.setScalar(simNode.radius);
        sphere.position.set(simNode.x, simNode.y, simNode.z);
        sphere.userData = { nodeId: simNode.id };
        nodeGroup.add(sphere);
        pickableMeshes.push(sphere);

        // Supersampled radial corona sprite
        const coronaMat = new THREE.SpriteMaterial({
          map: coronaTex,
          color: baseColor.clone(),
          transparent: true,
          opacity: simNode.isHub ? 0.62 : 0.44,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        const corona = new THREE.Sprite(coronaMat);
        const coronaScale = simNode.radius * (simNode.isHub ? 4.4 : 3.4);
        corona.scale.set(coronaScale, coronaScale, 1);
        corona.position.set(simNode.x, simNode.y, simNode.z);
        nodeGroup.add(corona);

        // Tilted thin orbital ring on major Hubs / Thinkers
        let orbitRing: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial> | null = null;
        if (simNode.isHub) {
          const ringMat = new THREE.MeshBasicMaterial({
            color: baseColor.clone(),
            transparent: true,
            opacity: 0.38,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          });
          orbitRing = new THREE.Mesh(sharedHubRingGeo, ringMat);
          orbitRing.scale.setScalar(simNode.radius);
          orbitRing.position.set(simNode.x, simNode.y, simNode.z);
          orbitRing.rotation.x = 0.65 + (idx % 5) * 0.22;
          orbitRing.rotation.y = (idx % 7) * 0.41;
          nodeGroup.add(orbitRing);
        }

        const entry: NodeMeshEntry = {
          id: simNode.id,
          sphere,
          corona,
          orbitRing,
          baseColor,
          accentHex: spec.bloomHex,
          radius: simNode.radius,
          isHub: simNode.isHub,
          ringTiltX: 0.65 + (idx % 5) * 0.22,
          ringTiltY: (idx % 7) * 0.41,
          ringSpeed: 0.22 + (idx % 3) * 0.08,
        };
        nodeEntries.push(entry);
        nodeEntryById.set(simNode.id, entry);
      });

      // ---- 6. Build 3D Curved Quadratic Bezier Conduits ----
      const edgeGroup = new THREE.Group();
      scene.add(edgeGroup);
      const edgeEntries: EdgeLineEntry[] = [];
      const edgeEntryById = new Map<string, EdgeLineEntry>();

      const explicitEdgeList = stateRef.current.model.edges;
      for (const edge of explicitEdgeList) {
        const sNode = nodeEntryById.get(edge.source);
        const tNode = nodeEntryById.get(edge.target);
        if (!sNode || !tNode) continue;

        const isLatent = edge.origin === 'inferred';
        const isDisputed = edge.status === 'disputed';
        const edgeSpec = resolveEdgeKindSpec(edge.kind);
        const meta = engine.linkMetaById.get(edge.id) ?? {
          parallelIndex: 0,
          parallelCount: 1,
          parallelOffset: isLatent ? -20 : 18,
          phaseOffset: 0.25,
        };

        const positions = new Float32Array(CURVE_POINTS * 3);
        const colors = new Float32Array(CURVE_POINTS * 3);
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

        const srcColor = isDisputed
          ? new THREE.Color('#F5B041')
          : isLatent
            ? new THREE.Color('#64748B')
            : sNode.baseColor.clone();
        const tgtColor = isDisputed
          ? new THREE.Color('#FB7185')
          : isLatent
            ? new THREE.Color('#60A5FA')
            : tNode.baseColor.clone();

        for (let k = 0; k < CURVE_POINTS; k++) {
          const frac = k / CURVE_SEGMENTS;
          colors[k * 3] = srcColor.r + (tgtColor.r - srcColor.r) * frac;
          colors[k * 3 + 1] = srcColor.g + (tgtColor.g - srcColor.g) * frac;
          colors[k * 3 + 2] = srcColor.b + (tgtColor.b - srcColor.b) * frac;
        }

        const mat = isLatent
          ? new THREE.LineDashedMaterial({
              vertexColors: true,
              transparent: true,
              opacity: 0.42,
              dashSize: 5.5,
              gapSize: 4.5,
              depthWrite: false,
            })
          : new THREE.LineBasicMaterial({
              vertexColors: true,
              transparent: true,
              opacity: isDisputed ? 0.72 : 0.55,
              depthWrite: false,
            });

        const line = new THREE.Line(geo, mat);
        line.frustumCulled = false;
        edgeGroup.add(line);

        const entry: EdgeLineEntry = {
          edge,
          sourceId: edge.source,
          targetId: edge.target,
          line,
          positions,
          colors,
          isLatent,
          isDisputed,
          parallelOffset: meta.parallelOffset,
          phaseOffset: meta.phaseOffset,
          sourceColor: srcColor,
          targetColor: tgtColor,
          accentHex: isDisputed ? '#FB7185' : edgeSpec.startHex,
          lastGeom: null,
          lastPathTint: 0,
        };
        edgeEntries.push(entry);
        edgeEntryById.set(edge.id, entry);
      }

      // ---- 7. GPU-Instanced 3D Arrowheads (Explicit Links) ----
      const maxArrows = Math.max(1, edgeEntries.length);
      const arrowGeo = new THREE.ConeGeometry(2.1, 6.2, 8);
      const arrowMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.86,
        depthWrite: false,
      });
      const arrowInstanced = new THREE.InstancedMesh(arrowGeo, arrowMat, maxArrows);
      arrowInstanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      arrowInstanced.frustumCulled = false;
      arrowInstanced.count = 0;
      scene.add(arrowInstanced);

      // ---- 8. GPU-Instanced Directional Traveling Energy Pulses ----
      const maxPulses = Math.max(1, Math.min(240, edgeEntries.length * 2));
      const pulseGeo = new THREE.SphereGeometry(1.45, 10, 10);
      const pulseMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const pulseInstanced = new THREE.InstancedMesh(pulseGeo, pulseMat, maxPulses);
      pulseInstanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      pulseInstanced.frustumCulled = false;
      pulseInstanced.count = 0;
      scene.add(pulseInstanced);

      // ---- Pre-allocated Zero-GC Scratch Math Objects ----
      const tmpVec = new THREE.Vector3();
      const tmpTan = new THREE.Vector3();
      const tmpQuat = new THREE.Quaternion();
      const tmpScale = new THREE.Vector3(1, 1, 1);
      const tmpMat4 = new THREE.Matrix4();
      const tmpColor = new THREE.Color();
      const tmpHeatColor = new THREE.Color();
      const shortestPathColor = new THREE.Color('#F5B041');
      const parallelChainColor = new THREE.Color('#34D399');
      const tmpCurvePt = { x: 0, y: 0, z: 0 };
      const raycaster = new THREE.Raycaster();
      const pointerNdc = new THREE.Vector2();
      const dragPlane = new THREE.Plane();
      const dragIntersect = new THREE.Vector3();
      const camDir = new THREE.Vector3();

      // ---- Interaction State (3D Raycast Hover, Click, Double-Click & True 3D Drag) ----
      let draggingNodeId: string | null = null;
      let dragActive = false;
      let pointerDownX = 0;
      let pointerDownY = 0;
      let pointerDownShift = false;
      let lastPointerHoverCheck = 0;

      const updateNdc = (clientX: number, clientY: number): { lx: number; ly: number } => {
        const rect = glCanvas.getBoundingClientRect();
        const lx = clientX - rect.left;
        const ly = clientY - rect.top;
        pointerNdc.x = (lx / Math.max(1, rect.width)) * 2 - 1;
        pointerNdc.y = -(ly / Math.max(1, rect.height)) * 2 + 1;
        return { lx, ly };
      };

      const raycastNodeId = (): string | null => {
        raycaster.setFromCamera(pointerNdc, camera);
        const hits = raycaster.intersectObjects(pickableMeshes, false);
        for (const hit of hits) {
          if (!hit.object.visible) continue;
          const nid = hit.object.userData?.nodeId as string | undefined;
          if (nid && stateRef.current.visibleNodeIds.has(nid)) {
            return nid;
          }
        }
        return null;
      };

      const findHoveredEdge = (lx: number, ly: number, width: number, height: number): EdgeLineEntry | null => {
        let best: EdgeLineEntry | null = null;
        let bestDistSq = 18 * 18;
        const visNodes = stateRef.current.visibleNodeIds;
        const visKinds = stateRef.current.visibleEdgeKinds;

        for (let i = 0; i < edgeEntries.length; i++) {
          const e = edgeEntries[i];
          if (!e.lastGeom || !e.line.visible) continue;
          if (!visNodes.has(e.sourceId) || !visNodes.has(e.targetId)) continue;
          if (!visKinds.has(e.edge.kind)) continue;

          tmpVec.set(e.lastGeom.midX, e.lastGeom.midY, e.lastGeom.midZ).project(camera);
          if (tmpVec.z < -1 || tmpVec.z > 1) continue;
          const sx = (tmpVec.x * 0.5 + 0.5) * width;
          const sy = (-tmpVec.y * 0.5 + 0.5) * height;
          const d2 = (sx - lx) * (sx - lx) + (sy - ly) * (sy - ly);
          if (d2 < bestDistSq) {
            bestDistSq = d2;
            best = e;
          }
        }
        return best;
      };

      const onPointerDown = (ev: PointerEvent) => {
        if (ev.button !== 0) return;
        updateNdc(ev.clientX, ev.clientY);
        const hitId = raycastNodeId();
        pointerDownX = ev.clientX;
        pointerDownY = ev.clientY;
        pointerDownShift = ev.shiftKey;

        if (hitId) {
          const simNd = engine.nodeById.get(hitId);
          if (simNd) {
            draggingNodeId = hitId;
            dragActive = false;
            controls.enabled = false;
            flyToRef.current = null;
            // Construct 3D drag plane perpendicular to camera view direction passing through node
            camera.getWorldDirection(camDir);
            dragPlane.setFromNormalAndCoplanarPoint(
              camDir.clone().negate(),
              tmpVec.set(simNd.x, simNd.y, simNd.z),
            );
            glCanvas.style.cursor = 'grabbing';
            glCanvas.setPointerCapture?.(ev.pointerId);
          }
        }
      };

      const onPointerMove = (ev: PointerEvent) => {
        const { lx, ly } = updateNdc(ev.clientX, ev.clientY);

        if (draggingNodeId) {
          const moved = Math.hypot(ev.clientX - pointerDownX, ev.clientY - pointerDownY);
          if (moved > 4) {
            raycaster.setFromCamera(pointerNdc, camera);
            if (raycaster.ray.intersectPlane(dragPlane, dragIntersect)) {
              if (!dragActive) {
                dragActive = true;
                engine.startDrag(draggingNodeId, dragIntersect.x, dragIntersect.y, dragIntersect.z);
              } else {
                engine.moveDrag(draggingNodeId, dragIntersect.x, dragIntersect.y, dragIntersect.z);
              }
              hoveredNodeIdRef.current = draggingNodeId;
              setHoverCard(null);
            }
          }
          return;
        }

        // Throttle hover raycast slightly for smooth 60fps cursor tracking
        const now = performance.now();
        if (now - lastPointerHoverCheck < 24) return;
        lastPointerHoverCheck = now;

        const hitId = raycastNodeId();
        if (hitId) {
          hoveredNodeIdRef.current = hitId;
          hoveredEdgeIdRef.current = null;
          glCanvas.style.cursor = 'pointer';
          const canon = stateRef.current.model.byId.get(hitId);
          if (canon) {
            const spec = resolveNodeVisualSpec(canon.nodeType);
            setHoverCard({
              title: canon.label,
              subtitle: spec.displayName,
              badge: `${canon.degree} links${canon.isOrphan ? ' · Isolated' : ''}`,
              detail:
                canon.gloss ||
                (canon.quotes[0]?.text
                  ? `“${canon.quotes[0].text.slice(0, 120)}”`
                  : 'Click to focus in 3D space · Drag to reposition'),
              isLatent: false,
              accentHex: spec.bloomHex,
              x: lx,
              y: ly,
            });
          }
          return;
        }

        hoveredNodeIdRef.current = null;
        const rect = glCanvas.getBoundingClientRect();
        const hitEdge = findHoveredEdge(lx, ly, rect.width, rect.height);
        if (hitEdge) {
          hoveredEdgeIdRef.current = hitEdge.edge.id;
          glCanvas.style.cursor = 'pointer';
          const sLabel = stateRef.current.model.byId.get(hitEdge.sourceId)?.label ?? hitEdge.sourceId;
          const tLabel = stateRef.current.model.byId.get(hitEdge.targetId)?.label ?? hitEdge.targetId;
          setHoverCard({
            title: `${sLabel} → ${tLabel}`,
            subtitle: hitEdge.edge.relationLabel.replace(/_/g, ' '),
            badge: hitEdge.isLatent
              ? `Latent · ${(hitEdge.edge.confidence * 100).toFixed(0)}%`
              : `${hitEdge.edge.status} · ${(hitEdge.edge.confidence * 100).toFixed(0)}%`,
            detail: hitEdge.edge.rationale ?? 'Click to inspect provenance and source span.',
            isLatent: hitEdge.isLatent,
            accentHex: hitEdge.accentHex,
            x: lx,
            y: ly,
          });
        } else {
          hoveredEdgeIdRef.current = null;
          glCanvas.style.cursor = 'grab';
          setHoverCard(null);
        }
      };

      const onPointerUp = (ev: PointerEvent) => {
        if (draggingNodeId) {
          const nid = draggingNodeId;
          const wasDrag = dragActive;
          draggingNodeId = null;
          dragActive = false;
          controls.enabled = true;
          glCanvas.style.cursor = 'grab';
          try {
            glCanvas.releasePointerCapture?.(ev.pointerId);
          } catch {
            // ignore if capture was already released
          }

          if (wasDrag) {
            engine.endDrag(nid, ev.shiftKey || pointerDownShift);
            stateRef.current.onTelemetryChange?.(engine.getTelemetry());
          } else {
            const isShift = Boolean(ev.shiftKey || pointerDownShift);
            stateRef.current.onSelectNode(nid, { shiftKey: isShift });
            if (!isShift && !stateRef.current.pathfindingMode) {
              focusNode3D(nid, 1.32);
            }
          }
          return;
        }

        // Check if user clicked an edge midpoint without dragging orbit camera
        const moved = Math.hypot(ev.clientX - pointerDownX, ev.clientY - pointerDownY);
        if (moved <= 4 && hoveredEdgeIdRef.current) {
          const entry = edgeEntryById.get(hoveredEdgeIdRef.current);
          if (entry) {
            stateRef.current.onSelectEdge(entry.edge);
          }
        }
      };

      const onDoubleClick = (ev: MouseEvent) => {
        updateNdc(ev.clientX, ev.clientY);
        const hitId = raycastNodeId();
        if (hitId) {
          stateRef.current.onDoubleClickNode(hitId);
        }
      };

      const onPointerLeave = () => {
        if (!draggingNodeId) {
          hoveredNodeIdRef.current = null;
          hoveredEdgeIdRef.current = null;
          setHoverCard(null);
        }
      };

      const onContextLost = (ev: Event) => {
        ev.preventDefault();
        stateRef.current.onFallbackTo2D?.();
      };

      glCanvas.addEventListener('pointerdown', onPointerDown);
      glCanvas.addEventListener('pointermove', onPointerMove);
      glCanvas.addEventListener('pointerup', onPointerUp);
      glCanvas.addEventListener('pointercancel', onPointerUp);
      glCanvas.addEventListener('pointerleave', onPointerLeave);
      glCanvas.addEventListener('dblclick', onDoubleClick);
      glCanvas.addEventListener('webglcontextlost', onContextLost);

      // ---- ResizeObserver ----
      let cssWidth = initWidth;
      let cssHeight = initHeight;
      let prevAspect = initWidth / initHeight;
      const resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        const w = Math.max(240, Math.round(entry.contentRect.width));
        const h = Math.max(220, Math.round(entry.contentRect.height));
        if (w === cssWidth && h === cssHeight) return;
        cssWidth = w;
        cssHeight = h;
        const nextAspect = w / h;
        camera.aspect = nextAspect;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h, false);
        composer?.setSize(w, h);
        bloomPass?.setSize(w, h);
        labelCanvas.width = Math.round(w * labelDpr);
        labelCanvas.height = Math.round(h * labelDpr);
        labelCanvas.style.width = `${w}px`;
        labelCanvas.style.height = `${h}px`;

        // If aspect flips dramatically (e.g. desktop landscape <-> mobile portrait), re-frame constellation cleanly
        if ((prevAspect >= 1 && nextAspect < 0.85) || (prevAspect < 0.85 && nextAspect >= 1)) {
          fitBoundingSphere(stateRef.current.visibleNodeIds, true);
        }
        prevAspect = nextAspect;
        // Immediate synchronous paint prevents blank buffer flash after WebGL resize
        renderOnceRef.current?.();
      });
      resizeObserver.observe(container);

      // ---- Core Frame Renderer (Zero-GC Hot Path) ----
      let disposed = false;
      let rafId = 0;
      let timerId = 0;
      let lastFrameTime = performance.now();
      let fpsAccum = 0;
      let fpsFrames = 0;
      let measuredFps = 60;
      let lastTelemetryPush = 0;
      let lastZoomPush = 0;
      let pulseClock = 0;

      const labelCtx = labelCanvas.getContext('2d');

      const renderFrame = (dtSec: number) => {
        const st = stateRef.current;
        const {
          visibleNodeIds: visNodes,
          visibleEdgeKinds: visKinds,
          selectedNodeId: selNodeId,
          selectedEdgeId: selEdgeId,
          focusNodeIds: fNodes,
          focusEdgeIds: fEdges,
          searchMatchIds: sMatches,
          activeSearchMatchId: activeMatchId,
          highlightedNodeIds: hiNodes,
          highlightedEdgeIds: hiEdges,
          collapsedDescendantCounts: collapsedCounts,
          reducedMotion: isReduced,
        } = st;

        // 1. Advance 3D Physics Engine
        engine.tick(1, measuredFps);

        // 2. Advance Smooth 3D Camera Fly-To (if active)
        const fly = flyToRef.current;
        if (fly) {
          fly.elapsed += dtSec;
          const rawT = Math.min(1, fly.elapsed / fly.duration);
          // Smooth cubic ease-out
          const eased = 1 - Math.pow(1 - rawT, 3);
          camera.position.lerpVectors(fly.startPos, fly.endPos, eased);
          controls.target.lerpVectors(fly.startTarget, fly.endTarget, eased);
          if (rawT >= 1) {
            flyToRef.current = null;
          }
        }
        controls.update();

        if (!isReduced) {
          pulseClock += dtSec;
          astrolabeGroup.rotation.y += dtSec * 0.018;
          starPoints.rotation.y += dtSec * 0.004;
        }

        // 3. Determine Active Neighborhood, Ego Focus & Dialectical Pathfinding Isolation
        const hoverId = hoveredNodeIdRef.current;
        const hoverEdgeId = hoveredEdgeIdRef.current;
        const multiSel = st.selectedNodeIds;
        const dPath = st.dialecticalPath;
        const hasDialecticalPath = Boolean(dPath && dPath.reachable);
        const ego = st.egoNeighborhood;
        const heatMetric = st.heatMapMetric;
        const wbMetrics = st.workbenchMetrics;

        const primaryActiveId = hoverId ?? selNodeId;
        const neighborIds = new Set<string>();
        if (primaryActiveId && !hasDialecticalPath && !ego) {
          neighborIds.add(primaryActiveId);
          for (let i = 0; i < edgeEntries.length; i++) {
            const e = edgeEntries[i];
            if (!visKinds.has(e.edge.kind)) continue;
            if (e.sourceId === primaryActiveId) neighborIds.add(e.targetId);
            else if (e.targetId === primaryActiveId) neighborIds.add(e.sourceId);
          }
        }
        const isolationActive = Boolean(
          hasDialecticalPath || ego || primaryActiveId || fNodes || hiNodes.size > 0,
        );
        const companionHex = getCompanionHighlightHex(st.highlightStyle);
        const companionColor = tmpColor.set(companionHex);

        // 4. Sync 3D Node Orbs, Coronas, Hub Rings & Selection Reticle
        reticleGroup.visible = false;
        for (let i = 0; i < nodeEntries.length; i++) {
          const entry = nodeEntries[i];
          const simNd = engine.nodeById.get(entry.id);
          if (!simNd) continue;
          const visible = visNodes.has(entry.id);
          entry.sphere.visible = visible;
          entry.corona.visible = visible;
          if (entry.orbitRing) entry.orbitRing.visible = visible;
          if (!visible) continue;

          entry.sphere.position.set(simNd.x, simNd.y, simNd.z);
          entry.corona.position.set(simNd.x, simNd.y, simNd.z);
          if (entry.orbitRing) {
            entry.orbitRing.position.set(simNd.x, simNd.y, simNd.z);
            if (!isReduced) {
              entry.orbitRing.rotation.z += dtSec * entry.ringSpeed;
            }
          }

          const isSelected = entry.id === selNodeId || Boolean(multiSel?.has(entry.id));
          const isPrimarySelected = entry.id === selNodeId;
          const isHovered = entry.id === hoverId;
          const isSearchMatch = sMatches.has(entry.id);
          const isActiveMatch = entry.id === activeMatchId;
          const isCompanionHi = hiNodes.has(entry.id);
          const isShortestNode = Boolean(hasDialecticalPath && dPath!.shortestNodeIds.has(entry.id));
          const isParallelNode = Boolean(
            hasDialecticalPath && !isShortestNode && dPath!.allChainNodeIds.has(entry.id),
          );
          const isPathEndpoint =
            entry.id === st.pathSourceId || entry.id === st.pathTargetId;

          let isInNeighborhood = true;
          if (hasDialecticalPath) {
            isInNeighborhood = isShortestNode || isParallelNode || isPathEndpoint || isHovered;
          } else if (ego) {
            isInNeighborhood = ego.nodeIds.has(entry.id) || isSelected || isHovered;
          } else if (isolationActive) {
            isInNeighborhood =
              neighborIds.has(entry.id) ||
              (fNodes ? fNodes.has(entry.id) : false) ||
              isCompanionHi ||
              isSearchMatch ||
              isSelected ||
              isPathEndpoint;
          }

          const opacity =
            isSelected || isHovered || isActiveMatch || isShortestNode || isPathEndpoint
              ? 1.0
              : isInNeighborhood
                ? 0.96
                : 0.14;
          const highlight =
            isSelected || isHovered || isActiveMatch || isShortestNode || isPathEndpoint
              ? 1.0
              : isParallelNode || isCompanionHi || isSearchMatch
                ? 0.72
                : 0.0;

          const heatScore = heatMetric !== 'none' ? getNodeHeatScore(wbMetrics, entry.id, heatMetric) : 0;
          const uniforms = entry.sphere.material.uniforms;
          uniforms.uOpacity.value = opacity;
          uniforms.uHighlight.value = highlight;

          const coronaMat = entry.corona.material as THREE.SpriteMaterial;
          if (isShortestNode || isPathEndpoint) {
            uniforms.uColor.value.copy(shortestPathColor);
            coronaMat.color.copy(shortestPathColor);
          } else if (isParallelNode) {
            uniforms.uColor.value.copy(parallelChainColor);
            coronaMat.color.copy(parallelChainColor);
          } else if (heatMetric !== 'none') {
            tmpHeatColor.set(interpolateHeatColor(heatScore));
            uniforms.uColor.value.copy(tmpHeatColor);
            coronaMat.color.copy(tmpHeatColor);
          } else if (isCompanionHi && !isSelected) {
            uniforms.uColor.value.copy(companionColor);
            coronaMat.color.copy(companionColor);
          } else {
            uniforms.uColor.value.copy(entry.baseColor);
            coronaMat.color.copy(entry.baseColor);
          }

          const heatScale = heatMetric !== 'none' ? 0.84 + heatScore * 0.64 : 1.0;
          const scaleMult =
            (isSelected || isShortestNode || isPathEndpoint ? 1.18 : isHovered ? 1.12 : 1.0) *
            heatScale;
          entry.sphere.scale.setScalar(entry.radius * scaleMult);

          coronaMat.opacity = isInNeighborhood
            ? (entry.isHub ? 0.64 : 0.44) *
              (isSelected || isHovered || isShortestNode ? 1.38 : 1.0)
            : 0.06;
          const coronaScale = entry.radius * (entry.isHub ? 4.4 : 3.4) * scaleMult;
          entry.corona.scale.set(coronaScale, coronaScale, 1);

          if (entry.orbitRing) {
            entry.orbitRing.material.opacity = isInNeighborhood ? 0.42 : 0.05;
          }

          if (isPrimarySelected) {
            reticleGroup.visible = true;
            reticleGroup.position.set(simNd.x, simNd.y, simNd.z);
            reticleGroup.scale.setScalar(entry.radius * scaleMult * 1.08);
            if (!isReduced) {
              reticleOuter.rotation.z += dtSec * 0.9;
              reticleOuter.rotation.x += dtSec * 0.35;
              reticleInner.rotation.y -= dtSec * 1.15;
            }
          }
        }

        // 5. Sync 3D Curved Quadratic Bezier Conduits, Instanced Arrowheads & Traveling Pulses
        let arrowCount = 0;
        let pulseCount = 0;

        for (let i = 0; i < edgeEntries.length; i++) {
          const entry = edgeEntries[i];
          const sNd = engine.nodeById.get(entry.sourceId);
          const tNd = engine.nodeById.get(entry.targetId);
          const visible =
            Boolean(sNd && tNd) &&
            visNodes.has(entry.sourceId) &&
            visNodes.has(entry.targetId) &&
            visKinds.has(entry.edge.kind);
          entry.line.visible = visible;
          if (!visible || !sNd || !tNd) {
            entry.lastGeom = null;
            continue;
          }

          const geom = computeTrimmedBezier3D(
            sNd.x,
            sNd.y,
            sNd.z,
            sNd.radius,
            tNd.x,
            tNd.y,
            tNd.z,
            tNd.radius,
            entry.parallelOffset,
          );
          entry.lastGeom = geom;

          // Update Bezier curve vertices in-place
          const posAttr = entry.line.geometry.getAttribute('position') as THREE.BufferAttribute;
          const arr = entry.positions;
          for (let k = 0; k <= CURVE_SEGMENTS; k++) {
            const t = k / CURVE_SEGMENTS;
            evaluateBezier3D(geom, t, tmpCurvePt);
            arr[k * 3] = tmpCurvePt.x;
            arr[k * 3 + 1] = tmpCurvePt.y;
            arr[k * 3 + 2] = tmpCurvePt.z;
          }
          posAttr.needsUpdate = true;
          if (entry.isLatent) {
            entry.line.computeLineDistances();
          }

          const isShortestEdge = Boolean(hasDialecticalPath && dPath!.shortestEdgeIds.has(entry.edge.id));
          const isParallelEdge = Boolean(
            hasDialecticalPath && !isShortestEdge && dPath!.allChainEdgeIds.has(entry.edge.id),
          );
          const desiredTint: 0 | 1 | 2 = isShortestEdge ? 1 : isParallelEdge ? 2 : 0;
          if (entry.lastPathTint !== desiredTint) {
            entry.lastPathTint = desiredTint;
            const colAttr = entry.line.geometry.getAttribute('color') as THREE.BufferAttribute;
            const colArr = entry.colors;
            if (desiredTint === 1) {
              for (let k = 0; k < CURVE_POINTS; k++) {
                colArr[k * 3] = shortestPathColor.r;
                colArr[k * 3 + 1] = shortestPathColor.g;
                colArr[k * 3 + 2] = shortestPathColor.b;
              }
            } else if (desiredTint === 2) {
              for (let k = 0; k < CURVE_POINTS; k++) {
                colArr[k * 3] = parallelChainColor.r;
                colArr[k * 3 + 1] = parallelChainColor.g;
                colArr[k * 3 + 2] = parallelChainColor.b;
              }
            } else {
              for (let k = 0; k < CURVE_POINTS; k++) {
                const frac = k / CURVE_SEGMENTS;
                colArr[k * 3] = entry.sourceColor.r + (entry.targetColor.r - entry.sourceColor.r) * frac;
                colArr[k * 3 + 1] = entry.sourceColor.g + (entry.targetColor.g - entry.sourceColor.g) * frac;
                colArr[k * 3 + 2] = entry.sourceColor.b + (entry.targetColor.b - entry.sourceColor.b) * frac;
              }
            }
            colAttr.needsUpdate = true;
          }

          const isSelectedEdge = entry.edge.id === selEdgeId || entry.edge.id === hoverEdgeId;
          const touchesActiveNode =
            !hasDialecticalPath &&
            !ego &&
            primaryActiveId !== null &&
            (entry.sourceId === primaryActiveId || entry.targetId === primaryActiveId);
          const isFocusedEdge = fEdges ? fEdges.has(entry.edge.id) : false;
          const isEgoEdge = ego ? ego.edgeIds.has(entry.edge.id) : false;
          const isCompanionEdge = hiEdges.has(entry.edge.id);
          const edgeActive =
            isShortestEdge ||
            isParallelEdge ||
            isSelectedEdge ||
            touchesActiveNode ||
            isFocusedEdge ||
            isEgoEdge ||
            isCompanionEdge;

          const baseOp = entry.isDisputed ? 0.78 : entry.isLatent ? 0.46 : 0.68;
          entry.line.material.opacity = isShortestEdge
            ? 1.0
            : isParallelEdge
              ? 0.88
              : edgeActive
                ? 0.96
                : isolationActive
                  ? 0.14
                  : baseOp;

          // Place directional 3D arrowhead on explicit links or active dialectical paths
          if (
            (!entry.isLatent || isShortestEdge || isParallelEdge) &&
            arrowCount < maxArrows &&
            geom.dist > sNd.radius + tNd.radius + 14
          ) {
            tmpTan.set(geom.endTanX, geom.endTanY, geom.endTanZ).normalize();
            tmpQuat.setFromUnitVectors(UP_AXIS, tmpTan);
            const aScale = isShortestEdge
              ? 1.32
              : edgeActive
                ? 1.15
                : isolationActive
                  ? 0.6
                  : 0.9;
            tmpScale.set(aScale, aScale, aScale);
            tmpVec.set(
              geom.x1 - geom.endTanX * 2.4,
              geom.y1 - geom.endTanY * 2.4,
              geom.z1 - geom.endTanZ * 2.4,
            );
            tmpMat4.compose(tmpVec, tmpQuat, tmpScale);
            arrowInstanced.setMatrixAt(arrowCount, tmpMat4);
            arrowInstanced.setColorAt(
              arrowCount,
              isShortestEdge
                ? shortestPathColor
                : isParallelEdge
                  ? parallelChainColor
                  : isCompanionEdge
                    ? companionColor
                    : entry.targetColor,
            );
            arrowCount++;
          }

          // Place GPU-instanced glowing energy pulses on active / path / high-confidence explicit links
          if (
            !isReduced &&
            (!entry.isLatent || isShortestEdge || isParallelEdge) &&
            pulseCount < maxPulses &&
            (isShortestEdge || isParallelEdge || edgeActive || (!isolationActive && entry.edge.confidence >= 0.75))
          ) {
            const speed = isShortestEdge ? 0.64 : isParallelEdge ? 0.42 : edgeActive ? 0.36 : 0.22;
            const t = (pulseClock * speed + entry.phaseOffset) % 1;
            evaluateBezier3D(geom, t, tmpCurvePt);
            tmpVec.set(tmpCurvePt.x, tmpCurvePt.y, tmpCurvePt.z);
            tmpQuat.identity();
            const pScale = isShortestEdge ? 1.55 : isParallelEdge ? 1.25 : edgeActive ? 1.2 : 0.85;
            tmpScale.set(pScale, pScale, pScale);
            tmpMat4.compose(tmpVec, tmpQuat, tmpScale);
            pulseInstanced.setMatrixAt(pulseCount, tmpMat4);
            pulseInstanced.setColorAt(
              pulseCount,
              isShortestEdge
                ? shortestPathColor
                : isParallelEdge
                  ? parallelChainColor
                  : isCompanionEdge
                    ? companionColor
                    : entry.sourceColor,
            );
            pulseCount++;
          }
        }

        arrowInstanced.count = arrowCount;
        arrowInstanced.instanceMatrix.needsUpdate = true;
        if (arrowInstanced.instanceColor) arrowInstanced.instanceColor.needsUpdate = true;

        pulseInstanced.count = pulseCount;
        pulseInstanced.instanceMatrix.needsUpdate = true;
        if (pulseInstanced.instanceColor) pulseInstanced.instanceColor.needsUpdate = true;

        // 6. Execute WebGL Render Pass (Selective Bloom on real GPUs; direct on Software GL / Reduced FX)
        if (composer && !isReduced) {
          composer.render();
        } else {
          renderer.render(scene, camera);
        }

        // 7. Synchronized Zero-Blur DPR-Snapped 2D Screen-Space Label Overlay
        if (labelCtx) {
          labelCtx.setTransform(labelDpr, 0, 0, labelDpr, 0, 0);
          labelCtx.clearRect(0, 0, cssWidth, cssHeight);
          labelCtx.textBaseline = 'middle';
          labelCtx.textAlign = 'center';

          const candidates: ProjectedLabelCandidate3D[] = [];
          const camPos = camera.position;

          for (let i = 0; i < nodeEntries.length; i++) {
            const entry = nodeEntries[i];
            if (!entry.sphere.visible) continue;
            const simNd = engine.nodeById.get(entry.id);
            const canon = st.model.byId.get(entry.id);
            if (!simNd || !canon) continue;

            // Project world position to NDC
            tmpVec.set(simNd.x, simNd.y + simNd.radius + 3.2, simNd.z).project(camera);
            if (tmpVec.z < -1 || tmpVec.z > 1) continue;
            const sx = (tmpVec.x * 0.5 + 0.5) * cssWidth;
            const sy = (-tmpVec.y * 0.5 + 0.5) * cssHeight;
            if (sx < -80 || sx > cssWidth + 80 || sy < -30 || sy > cssHeight + 30) continue;

            const isMultiSel = Boolean(multiSel && multiSel.size > 1 && multiSel.has(entry.id));
            const isPathEp = entry.id === st.pathSourceId || entry.id === st.pathTargetId;
            if (isMultiSel || isPathEp) {
              tmpVec.set(simNd.x, simNd.y, simNd.z).project(camera);
              if (tmpVec.z >= -1 && tmpVec.z <= 1) {
                const cx = Math.round((tmpVec.x * 0.5 + 0.5) * cssWidth);
                const cy = Math.round((-tmpVec.y * 0.5 + 0.5) * cssHeight);
                labelCtx.save();
                labelCtx.strokeStyle = isPathEp
                  ? entry.id === st.pathSourceId
                    ? '#F5B041'
                    : '#34D399'
                  : '#38E8FF';
                labelCtx.lineWidth = 1.6;
                labelCtx.setLineDash(isPathEp ? [] : [4, 3]);
                labelCtx.beginPath();
                labelCtx.arc(cx, cy, 17, 0, Math.PI * 2);
                labelCtx.stroke();
                labelCtx.restore();
              }
            }

            const isSelected = entry.id === selNodeId || isMultiSel;
            const isHovered = entry.id === hoverId;
            const isActiveMatch = entry.id === activeMatchId;
            const isSearchMatch = sMatches.has(entry.id);
            const isNeighbor = primaryActiveId !== null && neighborIds.has(entry.id);
            const isCompanionHi = hiNodes.has(entry.id);
            const isPathNode = Boolean(hasDialecticalPath && dPath!.allChainNodeIds.has(entry.id));
            const collapsedCount = collapsedCounts.get(entry.id) ?? 0;

            const isActive = isSelected || isHovered || isActiveMatch || isPathEp;
            const forceShow = isActive || isSearchMatch || isPathNode || collapsedCount > 0;

            const distToCam = Math.hypot(
              simNd.x - camPos.x,
              simNd.y - camPos.y,
              simNd.z - camPos.z,
            );
            const distBonus = Math.max(0, 14 - distToCam * 0.015);
            const priority =
              (isSelected ? 1000 : 0) +
              (isHovered ? 950 : 0) +
              (isPathEp ? 920 : 0) +
              (isActiveMatch ? 900 : 0) +
              (isPathNode ? 780 : 0) +
              (isSearchMatch ? 720 : 0) +
              (isCompanionHi ? 660 : 0) +
              (isNeighbor ? 520 : 0) +
              (collapsedCount > 0 ? 480 : 0) +
              (entry.isHub ? 240 : 60) +
              Math.min(60, simNd.degree * 6) +
              distBonus;

            const displayLabel =
              collapsedCount > 0
                ? `${canon.label} (+${collapsedCount})`
                : canon.label.length > 26
                  ? `${canon.label.slice(0, 24)}…`
                  : canon.label;
            const fontSize = isActive ? 12 : entry.isHub ? 11.5 : 10.5;
            labelCtx.font = `${isActive || entry.isHub ? 600 : 500} ${fontSize}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
            const textW = labelCtx.measureText(displayLabel).width;

            candidates.push({
              id: entry.id,
              text: displayLabel,
              sx,
              sy: sy - 10,
              ndcZ: tmpVec.z,
              width: textW + 16,
              height: isActive ? 22 : 19,
              priority,
              isActive,
              isCollapsedPill: collapsedCount > 0,
              isHub: entry.isHub,
              forceShow,
              accentHex: isPathEp
                ? '#F5B041'
                : isPathNode
                  ? '#34D399'
                  : heatMetric !== 'none'
                    ? interpolateHeatColor(getNodeHeatScore(wbMetrics, entry.id, heatMetric))
                    : entry.accentHex,
            });
          }

          const placed = solveProjectedLabels3D(candidates, {
            mode: st.labelMode,
            maxLabels: st.labelMode === 'all' ? 280 : st.labelMode === 'minimal' ? 28 : 95,
          });

          for (let i = 0; i < placed.length; i++) {
            const lbl = placed[i];
            const px = Math.round(lbl.sx);
            const py = Math.round(lbl.sy);
            const w = Math.round(lbl.box.x1 - lbl.box.x0);
            const h = Math.round(lbl.box.y1 - lbl.box.y0);
            const rx = Math.round(px - w * 0.5);
            const ry = Math.round(py - h * 0.5);

            const dimmed = hasDialecticalPath
              ? !dPath!.allChainNodeIds.has(lbl.id) &&
                lbl.id !== st.pathSourceId &&
                lbl.id !== st.pathTargetId
              : ego
                ? !ego.nodeIds.has(lbl.id) && !lbl.isActive
                : isolationActive &&
                  !lbl.isActive &&
                  !neighborIds.has(lbl.id) &&
                  !sMatches.has(lbl.id) &&
                  !hiNodes.has(lbl.id);

            labelCtx.save();
            labelCtx.globalAlpha = dimmed ? 0.24 : 1.0;

            // Smoky gunmetal micro-pill (crisp 0.75px border, zero blur)
            labelCtx.fillStyle = lbl.isActive
              ? 'rgba(14, 20, 32, 0.94)'
              : 'rgba(11, 15, 24, 0.84)';
            labelCtx.strokeStyle = lbl.isActive
              ? lbl.accentHex
              : lbl.isHub
                ? hexToRgba(lbl.accentHex, 0.5)
                : 'rgba(148, 163, 184, 0.24)';
            labelCtx.lineWidth = lbl.isActive ? 1.15 : 0.75;

            const r = 6;
            labelCtx.beginPath();
            labelCtx.roundRect(rx + 0.5, ry + 0.5, w, h, r);
            labelCtx.fill();
            labelCtx.stroke();

            // Subtle luminous typology dot on left edge of hub / active pills
            if (lbl.isActive || lbl.isHub) {
              labelCtx.fillStyle = lbl.accentHex;
              labelCtx.beginPath();
              labelCtx.arc(rx + 7, py, 2.2, 0, Math.PI * 2);
              labelCtx.fill();
            }

            const fontSize = lbl.isActive ? 12 : lbl.isHub ? 11.5 : 10.5;
            labelCtx.font = `${lbl.isActive || lbl.isHub ? 600 : 500} ${fontSize}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
            labelCtx.fillStyle = lbl.isActive ? '#F8FAFC' : '#E2E8F0';
            labelCtx.fillText(lbl.text, lbl.isActive || lbl.isHub ? px + 3 : px, py + 0.5);
            labelCtx.restore();
          }

          // Render crisp relation pill on hovered or selected 3D edge
          const activeEdgeId = hoverEdgeId ?? selEdgeId;
          if (activeEdgeId) {
            const ae = edgeEntryById.get(activeEdgeId);
            if (ae?.lastGeom && ae.line.visible) {
              tmpVec.set(ae.lastGeom.midX, ae.lastGeom.midY, ae.lastGeom.midZ).project(camera);
              if (tmpVec.z >= -1 && tmpVec.z <= 1) {
                const ex = Math.round((tmpVec.x * 0.5 + 0.5) * cssWidth);
                const ey = Math.round((-tmpVec.y * 0.5 + 0.5) * cssHeight);
                const relText = ae.edge.relationLabel.replace(/_/g, ' ');
                labelCtx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
                const rw = Math.round(labelCtx.measureText(relText).width + 14);
                const rh = 18;
                labelCtx.fillStyle = 'rgba(13, 18, 28, 0.92)';
                labelCtx.strokeStyle = hexToRgba(ae.accentHex, 0.72);
                labelCtx.lineWidth = 1;
                labelCtx.beginPath();
                labelCtx.roundRect(Math.round(ex - rw * 0.5) + 0.5, Math.round(ey - rh * 0.5) + 0.5, rw, rh, 5);
                labelCtx.fill();
                labelCtx.stroke();
                labelCtx.fillStyle = '#F8FAFC';
                labelCtx.fillText(relText, ex, ey + 0.5);
              }
            }
          }

          // Periodically sync telemetry & zoom readout without causing React churn
          const now = performance.now();
          if (now - lastTelemetryPush > 400) {
            lastTelemetryPush = now;
            const tel = engine.getTelemetry();
            setStatusBadge(tel.status);
            setPlacedLabelCount(placed.length);
            st.onTelemetryChange?.(tel);
          }
          if (now - lastZoomPush > 280) {
            lastZoomPush = now;
            const dist = camera.position.distanceTo(controls.target);
            const approxZoom = Number(Math.max(0.2, Math.min(4.5, 420 / Math.max(60, dist))).toFixed(2));
            st.onZoomChange?.(approxZoom);
          }
        }
      };

      renderOnceRef.current = () => renderFrame(0.016);

      // Software-WebGL fence-sync pacing keeps headless Chromium responsive for screenshots
      const scheduleNextFrame = (fn: () => void) => {
        if (disposed) return;
        if (!isSoftwareGl) {
          rafId = window.requestAnimationFrame(fn);
          return;
        }
        const gl = renderer.getContext();
        const isWebGL2 =
          typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
        const fence = isWebGL2 ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
        if (!fence || !isWebGL2) {
          timerId = window.setTimeout(() => {
            if (!disposed) rafId = window.requestAnimationFrame(fn);
          }, 80);
          return;
        }
        gl.flush();
        const poll = () => {
          if (disposed) {
            gl.deleteSync(fence);
            return;
          }
          if (gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) {
            timerId = window.setTimeout(poll, 16);
          } else {
            gl.deleteSync(fence);
            timerId = window.setTimeout(() => {
              if (!disposed) rafId = window.requestAnimationFrame(fn);
            }, 80);
          }
        };
        timerId = window.setTimeout(poll, 16);
      };

      const loop = () => {
        if (disposed) return;
        const now = performance.now();
        const dtMs = Math.max(1, now - lastFrameTime);
        lastFrameTime = now;
        fpsAccum += dtMs;
        fpsFrames++;
        if (fpsAccum >= 450) {
          measuredFps = Math.min(120, Math.round((fpsFrames * 1000) / fpsAccum));
          fpsAccum = 0;
          fpsFrames = 0;
        }
        renderFrame(Math.min(0.05, dtMs / 1000));
        scheduleNextFrame(loop);
      };

      // Render initial frame synchronously so first paint is populated immediately
      renderFrame(0.016);
      scheduleNextFrame(loop);

      return () => {
        disposed = true;
        window.cancelAnimationFrame(rafId);
        window.clearTimeout(timerId);
        resizeObserver.disconnect();
        controls.removeEventListener('start', onControlsStart);
        controls.dispose();

        glCanvas.removeEventListener('pointerdown', onPointerDown);
        glCanvas.removeEventListener('pointermove', onPointerMove);
        glCanvas.removeEventListener('pointerup', onPointerUp);
        glCanvas.removeEventListener('pointercancel', onPointerUp);
        glCanvas.removeEventListener('pointerleave', onPointerLeave);
        glCanvas.removeEventListener('dblclick', onDoubleClick);
        glCanvas.removeEventListener('webglcontextlost', onContextLost);

        // Full GPU resource disposal
        skyGeo.dispose();
        skyMat.dispose();
        starGeo.dispose();
        starMat.dispose();
        starTex.dispose();
        meridianGeo.dispose();
        meridianMat.dispose();
        sharedSphereGeo.dispose();
        sharedHubRingGeo.dispose();
        coronaTex.dispose();
        reticleOuterGeo.dispose();
        reticleOuterMat.dispose();
        reticleInnerGeo.dispose();
        reticleInnerMat.dispose();
        arrowGeo.dispose();
        arrowMat.dispose();
        pulseGeo.dispose();
        pulseMat.dispose();

        for (const ne of nodeEntries) {
          ne.sphere.material.dispose();
          (ne.corona.material as THREE.SpriteMaterial).dispose();
          if (ne.orbitRing) ne.orbitRing.material.dispose();
        }
        for (const ee of edgeEntries) {
          ee.line.geometry.dispose();
          ee.line.material.dispose();
        }

        composer?.dispose();
        renderer.dispose();
        rendererRef.current = null;
        cameraRef.current = null;
        controlsRef.current = null;
        renderOnceRef.current = null;
      };
    }, [fitBoundingSphere, focusNode3D, modelSignature]);

    return (
      <div
        ref={containerRef}
        data-testid="cosmic-graph-canvas"
        data-render-mode="3d"
        data-layout-preset={layoutPreset}
        data-heatmap={heatMapMetric}
        data-pathfinding={pathfindingMode ? 'active' : 'off'}
        data-label-mode={labelMode}
        data-physics-status={statusBadge}
        data-placed-labels={placedLabelCount}
        className="relative h-full w-full overflow-hidden select-none bg-[#090C12]"
      >
        <div ref={webglMountRef} className="absolute inset-0" />
        <canvas
          ref={labelCanvasRef}
          data-testid="cosmic-3d-labels"
          className="pointer-events-none absolute inset-0"
        />

        {hoverCard && (
          <div
            className="pointer-events-none absolute z-30 w-72 rounded-xl border border-slate-500/30 bg-[#0E131E]/95 p-3 shadow-2xl"
            style={{
              left: Math.min(
                Math.max(12, hoverCard.x + 16),
                Math.max(12, (containerRef.current?.clientWidth ?? 800) - 304),
              ),
              top: Math.min(
                Math.max(12, hoverCard.y + 16),
                Math.max(12, (containerRef.current?.clientHeight ?? 600) - 135),
              ),
            }}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate text-[13px] font-semibold text-slate-100">
                  {hoverCard.title}
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-400">
                  <span
                    className="inline-block h-2 w-2 rounded-full"
                    style={{ backgroundColor: hoverCard.accentHex }}
                  />
                  <span>{hoverCard.subtitle}</span>
                </div>
              </div>
              <span
                className="shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-medium"
                style={{
                  borderColor: hexToRgba(hoverCard.accentHex, 0.45),
                  color: hoverCard.accentHex,
                  backgroundColor: hexToRgba(hoverCard.accentHex, 0.12),
                }}
              >
                {hoverCard.badge}
              </span>
            </div>
            <p className="mt-2 line-clamp-3 text-[11.5px] leading-relaxed text-slate-300">
              {hoverCard.detail}
            </p>
          </div>
        )}
      </div>
    );
  },
);

export default CosmicGraph3DCanvas;
