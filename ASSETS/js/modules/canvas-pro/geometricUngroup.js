import { isMockupOrMask, isContainmentWrapper, getPublicOwner, getPublicOwners, getOwnerLocalGeometry, toWorldGeometry, worldPointToOwner, getPublicWorldBounds } from "./designGeometry.js";
import { getCanonicalDesignLayer, realGeometryIntersects, isAboveInRenderOrder, getStackingUnit, VECTOR_KIND } from "./vectorSemantics.js";


/*
 * Diagnostic-only CSG trace.  This module deliberately does not enable the
 * trace, create geometry, or read Paper.js geometry unless the caller opts in
 * with ?runtimeDiag=1&csgTrace=1 or window.EKKO_CSG_TRACE = true/{enabled:true}.
 * The trace is observational: no owner, fill, z-order, boolean operand, or
 * result is changed by these helpers.
 */
let activeCSGTracePass = null;
const CSG_TRACE_SCHEMA = 'ekko-csg-trace/1';

function csgTraceRequested() {
    try {
        const search = typeof window !== 'undefined' ? String(window.location?.search || '') : '';
        const configured = typeof window !== 'undefined' ? window.EKKO_CSG_TRACE : null;
        return /(?:^|[?&])csgTrace=1(?:&|$)/.test(search) ||
            configured === true || configured?.enabled === true;
    } catch (_) { return false; }
}

function csgTraceSafe(value) {
    try {
        return JSON.parse(JSON.stringify(value, (_key, item) => {
            if (typeof item === 'number' && !Number.isFinite(item)) return String(item);
            if (typeof item === 'function') return `[Function:${item.name || 'anonymous'}]`;
            return item;
        }));
    } catch (_) { return null; }
}

function csgColorSnapshot(color) {
    if (!color) return null;
    try {
        return {
            css: typeof color.toCSS === 'function' ? color.toCSS(true) : null,
            string: typeof color.toString === 'function' ? color.toString() : String(color),
            red: Number.isFinite(color.red) ? color.red : null,
            green: Number.isFinite(color.green) ? color.green : null,
            blue: Number.isFinite(color.blue) ? color.blue : null,
            alpha: Number.isFinite(color.alpha) ? color.alpha : null
        };
    } catch (_) { return '[UnreadableColor]'; }
}

function csgBoundsSnapshot(bounds) {
    if (!bounds) return null;
    try {
        return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
            left: bounds.left, top: bounds.top, right: bounds.right, bottom: bounds.bottom };
    } catch (_) { return null; }
}

function csgGeometrySnapshot(geometry) {
    if (!geometry) return { present: false, valid: false };
    try {
        const bounds = csgBoundsSnapshot(geometry.bounds);
        const area = Number(geometry.area);
        let segments = 0;
        const seen = new Set();
        const count = item => {
            if (!item || seen.has(item)) return;
            seen.add(item);
            if (item.segments) segments += item.segments.length;
            item.children?.forEach(count);
        };
        count(geometry);
        const validBounds = !!bounds && [bounds.x, bounds.y, bounds.width, bounds.height]
            .every(Number.isFinite) && bounds.width >= 0 && bounds.height >= 0;
        return { present: true, className: geometry.className || null,
            area: Number.isFinite(area) ? area : null, segments,
            bounds, valid: validBounds && Number.isFinite(area) && Math.abs(area) >= 0 };
    } catch (error) {
        return { present: true, valid: false, error: String(error?.message || error) };
    }
}

function csgParentChain(item) {
    const chain = [];
    const seen = new Set();
    let current = item;
    while (current && !seen.has(current)) {
        seen.add(current);
        let data = {};
        try { data = current.data || {}; } catch (_) {}
        chain.push({ className: current.className || current.constructor?.name || null,
            id: current.id ?? null, semanticId: data.semanticId ?? data.ownerId ?? data.fusionId ?? null,
            index: typeof current.index === 'number' ? current.index : null,
            name: current.name || null });
        current = current.parent;
    }
    return chain;
}

function csgItemSnapshot(item, depth = 0, seen = new Set()) {
    if (!item || seen.has(item) || depth > 16) return depth > 16 ? '[MaxDepth]' : null;
    seen.add(item);
    try {
        const data = item.data || {};
        const snapshot = {
            className: item.className || item.constructor?.name || null,
            id: item.id ?? null,
            name: item.name || null,
            semanticId: data.semanticId ?? data.ownerId ?? data.fusionId ?? null,
            role: data.role ?? null,
            isHole: data.isHole ?? null,
            originalIsHole: data.originalIsHole ?? null,
            isMask: data.isMask ?? null,
            mockup: data.mockup ?? null,
            isSmartFusion: data.isSmartFusion ?? null,
            fillColor: csgColorSnapshot(item.fillColor),
            strokeColor: csgColorSnapshot(item.strokeColor),
            opacity: Number.isFinite(item.opacity) ? item.opacity : null,
            visible: item.visible !== false,
            index: typeof item.index === 'number' ? item.index : null,
            fillRule: item.fillRule || data.originalFillRule || null,
            geomBase: csgGeometrySnapshot(data.geomBase),
            liveGeometry: csgGeometrySnapshot(item),
            bounds: csgBoundsSnapshot(item.bounds),
            parentChain: csgParentChain(item),
            children: []
        };
        if (item.children) Array.from(item.children).forEach(child => {
            const childSnapshot = csgItemSnapshot(child, depth + 1, seen);
            if (childSnapshot) snapshot.children.push(childSnapshot);
        });
        return snapshot;
    } catch (error) {
        return { className: null, id: null, error: String(error?.message || error) };
    }
}

function csgItemRef(item) {
    if (!item) return null;
    try {
        const data = item.data || {};
        return { className: item.className || item.constructor?.name || null,
            id: item.id ?? null, semanticId: data.semanticId ?? data.ownerId ?? data.fusionId ?? null,
            isHole: data.isHole ?? null, originalIsHole: data.originalIsHole ?? null,
            isMask: data.isMask ?? null, mockup: data.mockup ?? null,
            fillColor: csgColorSnapshot(item.fillColor), strokeColor: csgColorSnapshot(item.strokeColor),
            opacity: Number.isFinite(item.opacity) ? item.opacity : null,
            bounds: csgBoundsSnapshot(item.bounds), index: typeof item.index === 'number' ? item.index : null,
            parentChain: csgParentChain(item) };
    } catch (error) { return { error: String(error?.message || error) }; }
}

function csgVisibleTree(layer) {
    try {
        return layer ? csgItemSnapshot(layer) : null;
    } catch (_) { return null; }
}

function csgOwnersSnapshot(items) {
    try {
        return getPublicOwners(items || []).map(owner => csgItemSnapshot(owner)).filter(Boolean);
    } catch (error) { return [{ error: String(error?.message || error) }]; }
}

function csgTraceEvent(pass, type, details = {}) {
    if (!pass) return;
    try { pass.events.push({ at: new Date().toISOString(), type, ...csgTraceSafe(details) }); }
    catch (_) {}
}

function csgTraceForCurrentPass() {
    if (!csgTraceRequested()) return null;
    try {
        const global = window;
        const existing = global.EKKO_CSG_TRACE;
        if (existing?.__ekkoCsgTraceApi) return existing;
        const api = {
            __ekkoCsgTraceApi: true,
            schema: CSG_TRACE_SCHEMA,
            enabled: true,
            startedAt: new Date().toISOString(),
            _stateSequence: 0,
            _passes: [],
            clear() { this._passes.length = 0; this._stateSequence = 0; return { ok: true }; },
            getPasses() { return this._passes.slice(); },
            report() { return csgTraceSafe({ schema: this.schema, enabled: this.enabled, startedAt: this.startedAt, passes: this._passes }); },
            setEnabled(value) { this.enabled = !!value; return { enabled: this.enabled }; }
        };
        global.EKKO_CSG_TRACE = api;
        return api;
    } catch (_) { return null; }
}

function csgTraceBegin(layer, items) {
    const api = csgTraceForCurrentPass();
    if (!api || !api.enabled) return null;
    try {
        const pass = { id: `CSG-${String(++api._stateSequence).padStart(5, '0')}`, startedAt: new Date().toISOString(),
            targetLayer: csgItemSnapshot(layer, 0, new Set()), items: csgOwnersSnapshot(items), subItems: [], candidatePairs: [], operations: [], events: [], finalVisibleTree: null };
        // Retain the complete pass; the caller explicitly enabled this trace.
        api._passes.push(pass);
        return pass;
    } catch (_) { return null; }
}

function csgTraceFinish(pass, layer, items, reason = null) {
    if (!pass) return;
    try {
        pass.finishedAt = new Date().toISOString();
        pass.reason = reason;
        pass.finalVisibleTree = csgVisibleTree(layer);
        pass.finalOwners = csgOwnersSnapshot(items);
    } catch (_) {}
}

function csgTraceOperation(pass, operation, details = {}) {
    if (!pass) return;
    try { pass.operations.push({ at: new Date().toISOString(), operation, ...csgTraceSafe(details) }); }
    catch (_) {}
}
/* ========================================================================
RUTA DESTINO EN STUDIO: ekko-studio/ASSETS/js/modules/canvas-pro/geometricUngroup.js
ACCIÓN: REEMPLAZAR COMPLETAMENTE
ESTADO: PENDIENTE DE VALIDACIÓN CONTRA CONTRATO
DEPENDENCIAS DIRECTAS: ASSETS/js/modules/canvas-pro/selection.js
======================================================================== */

/* =========================================================================
Módulo: ASSETS/js/modules/canvas-pro/geometricUngroup.js (PRO Architecture v36.3 - Deep Recursive Extraction & Wrapper Group Sanitization) - Deep Recursive Extraction & Containment Hierarchy Engine)
Descripción:
    Motor geométrico de Descomposición por Jerarquía de Contención y Capas SVG para EKKO Studio.
    Optimizado para corte y grabado láser.
========================================================================= */

function isPath(item) {
    return item && (item.className === 'Path' || (typeof paper !== 'undefined' && paper.Path && item instanceof paper.Path));
}

function isCompoundPath(item) {
    return item && (item.className === 'CompoundPath' || (typeof paper !== 'undefined' && paper.CompoundPath && item instanceof paper.CompoundPath));
}

function isGroup(item) {
    return item && (item.className === 'Group' || (typeof paper !== 'undefined' && paper.Group && item instanceof paper.Group));
}

function isPlacedSymbol(item) {
    return item && (item.className === 'PlacedSymbol' || item.className === 'SymbolItem' ||
        (typeof paper !== 'undefined' && ((paper.PlacedSymbol && item instanceof paper.PlacedSymbol) || (paper.SymbolItem && item instanceof paper.SymbolItem))));
}

/**
 * Obtiene la matriz acumulada global de un elemento recorriendo sus ancestros
 */
function getMatrixRelativeTo(item, root) {
    let mat = item.matrix ? item.matrix.clone() : new paper.Matrix();
    let curr = item.parent;
    const visited = new Set();
    while (curr && curr !== root && curr !== paper.project && !visited.has(curr)) {
        visited.add(curr);
        if (curr.matrix && !curr.matrix.isIdentity()) {
            mat = curr.matrix.chain(mat);
        }
        curr = curr.parent;
    }
    return mat;
}

/**
 * Aplica y hornea la matriz de transformación en los segmentos y curvas de un trazado
 */
function bakeMatrixIntoPath(path, matrix, visited = new Set()) {
    if (!path || !matrix || matrix.isIdentity() || visited.has(path)) return;
    visited.add(path);
    if (path.segments) {
        path.segments.forEach(seg => {
            const originalPoint = seg.point.clone();
            const originalHandleIn = seg.handleIn ? seg.handleIn.clone() : null;
            const originalHandleOut = seg.handleOut ? seg.handleOut.clone() : null;
            seg.point = matrix.transform(originalPoint);
            if (originalHandleIn) {
                const absoluteHandle = originalPoint.add(originalHandleIn);
                seg.handleIn = matrix.transform(absoluteHandle).subtract(seg.point);
            }
            if (originalHandleOut) {
                const absoluteHandle = originalPoint.add(originalHandleOut);
                seg.handleOut = matrix.transform(absoluteHandle).subtract(seg.point);
            }
        });
    }
    if (path.children && Array.isArray(path.children)) {
        path.children.forEach(child => bakeMatrixIntoPath(child, matrix, visited));
    }
}

/**
 * Descompone cualquier estructura en trazados atómicos cerrados simples (paper.Path)
 */
let docOrderCounter = 0;
let decompositionScopeCounter = 0;
function flattenToAtomicPaths(item, accumulatedMatrix = null, parentMeta = {}, visited = new Set()) {
    if (!item || visited.has(item)) return [];
    visited.add(item);
    const currentMatrix = accumulatedMatrix ? accumulatedMatrix.chain(item.matrix || new paper.Matrix()) : (item.matrix ? item.matrix.clone() : new paper.Matrix());
    const atomicPaths = [];
    const isFromCompound = parentMeta.isFromCompound || isCompoundPath(item);

    if (isPath(item)) {
        // One coordinate contract: the clone keeps its geometry in the
        // decomposition root's local space.  No segment baking is performed;
        // the returned public owner carries the root world matrix.
        const cloned = item.clone({ insert: false });
        cloned.applyMatrix = false;
        cloned.matrix = currentMatrix.clone();
        const sourceData = item.data || {};
        // Do not manufacture a closed area for an SVG line. Paper uses an
        // open Path for a path without Z; closing it would turn a cut line
        // into a filled engraving shape and would also make the CSG engine
        // subtract an object that is not a cutter.
        const isClosedSource = item.closed === true;
        const isStrokeOnly = sourceData.sourcePaintMode === 'stroke-only' ||
            sourceData.sourceFillNone === true;
        const minimumSegments = isClosedSource ? 3 : 2;
        if (cloned.segments && cloned.segments.length >= minimumSegments) {
            cloned.closed = isClosedSource;
            const isCutLine = !isClosedSource || isStrokeOnly;
            cloned.data = {
                // Preserve the canonical source contract on every atomic
                // contour.  Do not reduce an imported CompoundPath to a
                // depth-only classification: source fill rule, explicit
                // contour metadata and source index must survive ungroup.
                ...parentMeta,
                ...sourceData,
                docOrder: docOrderCounter++,
                originalFillColor: item.fillColor ? item.fillColor.clone() :
                    (sourceData.originalFillColor?.clone?.() || null),
                originalStrokeColor: item.strokeColor ? item.strokeColor.clone() :
                    (sourceData.originalStrokeColor?.clone?.() || null),
                originalStrokeWidth: item.strokeWidth || sourceData.originalStrokeWidth || 0,
                // La metadata explícita del SVG tiene prioridad sobre la
                // clasificación geométrica de fallback.
                originalIsHole: !isCutLine && (typeof sourceData.originalIsHole === 'boolean' ? sourceData.originalIsHole :
                    (typeof parentMeta.originalIsHole === 'boolean' ? parentMeta.originalIsHole : undefined)),
                sourceContourIndex: sourceData.sourceContourIndex ?? parentMeta.sourceContourIndex ?? null,
                isFromCompound: isFromCompound,
                isCutLine,
                originalClockwise: cloned.clockwise,
                sourceWinding: typeof sourceData.sourceWinding === 'boolean'
                    ? sourceData.sourceWinding : cloned.clockwise
            };
            atomicPaths.push(cloned);
        } else {
            cloned.remove();
        }
    } else if (item.className === 'Shape') {
        /* Un Shape es un primitivo de SVG importado (circle/rect/ellipse):
           paper lo trae como clase aparte. Sin este caso, Descomponer un
           grupo importado LO DESCARTABA y la pieza se perdia en silencio
           (probado: import con <circle> + <path>, Descomponer dejaba solo el
           <path>). toPath(false) hornea la matriz propia del Shape en los
           segmentos — queda en el espacio del PADRE, con matriz identidad —
           y deja el Shape original intacto. Por eso la matriz acumulada que
           se asigna es la del llamador, SIN volver a encadenar item.matrix
           (ya esta horneada en los segmentos). */
        const converted = typeof item.toPath === 'function' ? item.toPath(false) : null;
        if (converted) {
            try { converted.remove(); } catch (_) {}
            converted.applyMatrix = false;
            converted.matrix = (accumulatedMatrix ? accumulatedMatrix.clone() : new paper.Matrix());
            const sourceData = item.data || {};
            // Un Shape siempre es una figura cerrada (rect, circle, ellipse).
            if (converted.segments && converted.segments.length >= 3) {
                converted.closed = true;
                converted.data = {
                    ...parentMeta,
                    ...sourceData,
                    docOrder: docOrderCounter++,
                    originalFillColor: item.fillColor ? item.fillColor.clone() :
                        (sourceData.originalFillColor?.clone?.() || null),
                    originalStrokeColor: item.strokeColor ? item.strokeColor.clone() :
                        (sourceData.originalStrokeColor?.clone?.() || null),
                    originalStrokeWidth: item.strokeWidth || sourceData.originalStrokeWidth || 0,
                    originalIsHole: typeof sourceData.originalIsHole === 'boolean' ? sourceData.originalIsHole :
                        (typeof parentMeta.originalIsHole === 'boolean' ? parentMeta.originalIsHole : false),
                    sourceContourIndex: sourceData.sourceContourIndex ?? parentMeta.sourceContourIndex ?? null,
                    isFromCompound: isFromCompound,
                    isCutLine: sourceData.sourcePaintMode === 'stroke-only' || sourceData.sourceFillNone === true,
                    originalClockwise: converted.clockwise,
                    sourceWinding: typeof sourceData.sourceWinding === 'boolean'
                        ? sourceData.sourceWinding : converted.clockwise
                };
                atomicPaths.push(converted);
            } else {
                converted.remove();
            }
        }
    } else if (isCompoundPath(item)) {
        if (item.children && item.children.length > 0) {
            item.children.forEach(child => {
                atomicPaths.push(...flattenToAtomicPaths(child, currentMatrix, {
                    isFromCompound: true,
                    compoundFill: item.fillColor,
                    source: item.data?.source,
                    userImported: item.data?.userImported,
                    originalFillRule: item.data?.originalFillRule,
                    sourceFillRuleExplicit: item.data?.sourceFillRuleExplicit,
                    sourcePaintMode: item.data?.sourcePaintMode,
                    sourceFillNone: item.data?.sourceFillNone,
                    sourceStrokeNone: item.data?.sourceStrokeNone,
                    originalIsHole: typeof item.data?.originalIsHole === 'boolean' ? item.data.originalIsHole : undefined,
                    contourRole: item.data?.contourRole,
                    sourceContourIndex: item.data?.sourceContourIndex
                }, visited));
            });
        }
  } else if (isGroup(item)) {
  if (item.children && item.children.length > 0) {
    const childrenCopy = [...item.children];
    // A group's flag is not inherited blindly: descendants keep their own
    // source metadata and are classified by explicit child metadata first.
    childrenCopy.forEach(child => {
      if (child.clipMask) return;
      atomicPaths.push(...flattenToAtomicPaths(child, currentMatrix, {
        isFromCompound: false,
        sourcePaintMode: item.data?.sourcePaintMode,
        sourceFillNone: item.data?.sourceFillNone,
        sourceStrokeNone: item.data?.sourceStrokeNone
      }, visited));
    });
  }
} else if (isPlacedSymbol(item)) {
        const def = (item.symbol && item.symbol.item) || item.definition || (item.symbol && item.symbol.definition);
        if (def) {
            const defClone = def.clone({ insert: false });
            atomicPaths.push(...flattenToAtomicPaths(defClone, currentMatrix, { isFromCompound: false }, visited));
            defClone.remove();
        }
    }
    return atomicPaths;
}

/**
 * Obtiene un punto interior estricto y garantizado de un paper.Path.
 */
function getInteriorTestPoint(path) {
    if (!path || !path.bounds) return null;
    const center = path.bounds.center;
    if (path.contains(center)) return center;
    if (path.curves && path.curves.length > 0) {
        for (let c = 0; c < path.curves.length; c++) {
            const curve = path.curves[c];
            const pt = curve.getPointAtTime(0.5);
            const normal = curve.getNormalAtTime(0.5).normalize(2);
            const inward1 = pt.add(normal);
            if (path.contains(inward1)) return inward1;
            const inward2 = pt.subtract(normal);
            if (path.contains(inward2)) return inward2;
        }
    }
    return center;
}

function isContainedIn(child, parent) {
    if (!child || !parent || child === parent) return false;
    if (!parent.bounds.contains(child.bounds) && !parent.bounds.intersects(child.bounds)) {
        return false;
    }
    const testPoints = [];
    const interior = getInteriorTestPoint(child);
    if (interior) testPoints.push(interior);
    if (child.segments && child.segments.length > 0) {
        const step = Math.max(1, Math.floor(child.segments.length / 6));
        for (let i = 0; i < child.segments.length; i += step) {
            testPoints.push(child.segments[i].point);
        }
    }
    if (testPoints.length === 0) return false;
    let containedCount = 0;
    for (let i = 0; i < testPoints.length; i++) {
        if (parent.contains(testPoints[i])) {
            containedCount++;
        }
    }
    return containedCount >= Math.ceil(testPoints.length * 0.5);
}

/**
 * Construye el árbol topológico de contención geométrica y calcula profundidades relativas.
 */
function buildContainmentTree(atomicPaths) {
  // ✅ NO reordenar por área: el árbol de contención se construye sobre
  // el orden original del documento. El área solo se usa como criterio
  // para validar contención (un hijo debe ser más chico que su padre).
  atomicPaths.sort((a, b) => (a.data?.docOrder || 0) - (b.data?.docOrder || 0));
    const nodes = atomicPaths.map((path, idx) => ({
        id: idx,
        path: path,
        area: Math.abs(path.area),
        parent: null,
        children: [],
        depth: 0,
        isHole: false,
        docOrder: path.data?.docOrder || idx
    }));

    for (let i = 0; i < nodes.length; i++) {
        const candidate = nodes[i];
        let bestParent = null;
        for (let j = 0; j < nodes.length; j++) {
            if (i === j) continue;
            const potentialParent = nodes[j];
            if (potentialParent.area > candidate.area && isContainedIn(candidate.path, potentialParent.path)) {
                if (!bestParent || potentialParent.area < bestParent.area) {
                    bestParent = potentialParent;
                }
            }
        }
        if (bestParent) {
            candidate.parent = bestParent;
            bestParent.children.push(candidate);
        }
    }

    function computeDepth(node, currentDepth) {
        node.depth = currentDepth;
        node.children.forEach(child => computeDepth(child, currentDepth + 1));
    }

    nodes.filter(n => n.parent === null).forEach(root => computeDepth(root, 0));
    return { nodes };
}

function isCutLinePath(path) {
    const data = path?.data || {};
    return data.isCutLine === true || path?.closed !== true ||
        data.sourcePaintMode === 'stroke-only' || data.sourceFillNone === true;
}

function createCutLineOwner(path, ownerMatrix, rootTarget, containmentScope) {
    if (!path) return null;
    const line = new paper.CompoundPath({ insert: false });
    const child = path.clone({ insert: false });
    child.applyMatrix = false;
    line.addChild(child);
    line.applyMatrix = false;
    line.matrix = ownerMatrix?.clone?.() || new paper.Matrix();

    const sourceData = path.data || {};
    const rootData = rootTarget?.data || {};
    const geomBase = new paper.CompoundPath({ insert: false });
    geomBase.applyMatrix = false;
    const baseChild = path.clone({ insert: false });
    baseChild.applyMatrix = false;
    geomBase.addChild(baseChild);
    geomBase.applyMatrix = false;
    geomBase.matrix = new paper.Matrix();
    geomBase.fillRule = sourceData.originalFillRule || rootData.originalFillRule || 'nonzero';

    line.fillRule = sourceData.originalFillRule || rootData.originalFillRule || 'nonzero';
    line.fillColor = null;
    line.strokeColor = sourceData.originalStrokeColor?.clone?.() ||
        path.strokeColor?.clone?.() || new paper.Color('#111827');
    line.strokeWidth = Number(sourceData.originalStrokeWidth || path.strokeWidth || 1);
    line.strokeScaling = false;
    line.data = {
        ...rootData,
        ...sourceData,
        locked: false,
        label: sourceData.label || rootData.label || 'Línea de corte',
        isCutLine: true,
        isFusionReceptor: false,
        isSolidShape: false,
        isHole: false,
        // A cut line is intentionally not a semantic solid/hole. It remains a
        // real selectable vector and is exported as a stroke/path for el programa de grabado/láser.
        semanticKind: undefined,
        fillRule: line.fillRule,
        originalFillRule: line.fillRule,
        userImported: sourceData.userImported ?? rootData.userImported ?? true,
        source: sourceData.source || rootData.source || 'client-svg',
        sourceContourIndex: sourceData.sourceContourIndex ?? null,
        containmentScope,
        containmentKey: `${containmentScope}:line:${sourceData.sourceContourIndex ?? sourceData.docOrder ?? 'unknown'}`,
        ownerContainmentKey: null,
        geomBase,
        decomposedLayer: true
    };
    return line;
}

function resolveItemSemantics(node, rootTarget) {
    const path = node?.path;
    const meta = path?.data || {};
    // Explicit source metadata is authoritative.  It is intentionally tested
    // before any topology fallback so an original real hole cannot be turned
    // into a solid or a cosmetic transparent path during ungroup.
    if (isCutLinePath(path)) return false;
    // Un contorno marcado explicitamente como hueco es autoritativo y tiene
    // precedencia sobre un originalIsHole heredado. En un texto a vector el
    // contador llega con contourRole "hole", pero el compuesto padre arrastra
    // originalIsHole=false; al mirar ese flag primero el hueco se degradaba a
    // solido y el texto perdiа sus huecos reales al descomponerlo.
    if (meta.contourRole === "hole" || meta.explicitHole === true) return true;
    if (meta.contourRole === "outer") return false;
    if (typeof meta.originalIsHole === "boolean") return meta.originalIsHole;
    if (typeof meta.isHole === "boolean" &&
        (meta.source === "svg" || meta.source === "client-svg")) return meta.isHole;

    const sourceRule = String(meta.originalFillRule || rootTarget?.data?.originalFillRule || "").toLowerCase();
    const isClientSource = meta.source === "client-svg" || meta.userImported === true ||
        rootTarget?.data?.source === "client-svg";
    if (isClientSource && (sourceRule === "nonzero" || sourceRule === "non-zero")) {
        // For nonzero SVG, a contour toggles filled/unfilled only when its
        // winding opposes the immediately containing contour.  Same-winding
        // depth-1 islands therefore remain solids (008.svg: 3 islands),
        // unlike depth parity.
        if (!node.parent) return false;
        const windingSign = contour => {
            const data = contour?.path?.data || {};
            const clockwise = typeof data.sourceWinding === "boolean"
                ? data.sourceWinding : !!data.originalClockwise;
            return clockwise ? 1 : -1;
        };
        // Nonzero fill is the signed sum of every enclosing contour.  A
        // contour is a hole only when crossing it takes a nonzero winding
        // sum to zero.  This keeps same-winding islands solid (and also
        // handles a hole nested inside such an island) instead of merely
        // comparing the immediate parent's direction.
        const ancestors = [];
        let parent = node.parent;
        while (parent) {
            ancestors.unshift(parent);
            parent = parent.parent;
        }
        const before = ancestors.reduce((sum, ancestor) => sum + windingSign(ancestor), 0);
        return before !== 0 && before + windingSign(node) === 0;
    }

    // Explicit evenodd, or a non-source object without reliable source
    // semantics, is the controlled topology fallback.
    return (Number(node?.depth) || 0) % 2 === 1;
}

export function getGlobalUnsubtractedPath(item) {
    // Sole world-geometry producer: geomBase is owner-local and the complete
    // owner global matrix is applied exactly once by the canonical layer.

    const world = toWorldGeometry(item);
    if (world) {
        // Paper.js boolean operations (subtract/unite/intersect) read raw
        // segment coordinates and ignore an item's .matrix while applyMatrix is
        // false. toWorldGeometry leaves the owner world transform in .matrix, so
        // without baking it here a moved hole is still cut at its pristine
        // owner-local position and its subtraction never follows the move.
        try { world.applyMatrix = true; } catch (_) {}
    }
    return world;
}

function bakeGeometryClone(geometry) {
    const clone = geometry?.clone?.({ insert: false });
    if (!clone) return null;
    const matrix = clone.matrix?.clone?.();
    clone.applyMatrix = false;
    clone.matrix = new paper.Matrix();
    if (matrix && !matrix.isIdentity()) clone.transform(matrix);
    clone.applyMatrix = true;
    return clone;
}

function geometryClockwise(geometry) {
    const first = geometry instanceof paper.CompoundPath
        ? (geometry.children?.[0] || null)
        : geometry;
    if (!first) return true;
    try {
        if (typeof first.isClockwise === 'function') return first.isClockwise();
        if (typeof first.clockwise === 'boolean') return first.clockwise;
    } catch (_) {}
    return true;
}

/**
 * Normalize a CSG operand to a consistent winding before subtraction.
 * CompoundPaths with one contour are reduced to a Path; multi-contour
 * operands are rebuilt with the reference winding.
 */
export function normalizeSubtractiveOperand(geometry, reference = null, preserveCompoundTopology = false) {
    if (!geometry) return geometry;
    const targetClockwise = reference ? geometryClockwise(reference) : true;
    if (geometry instanceof paper.CompoundPath) {
        const sourceChildren = Array.from(geometry.children || []);
        if (sourceChildren.length === 1 && sourceChildren[0] instanceof paper.Path) {
            const path = bakeGeometryClone(sourceChildren[0]);
            if (path) {
                try { path.setClockwise(targetClockwise); } catch (_) {}
                geometry.remove();
                return path;
            }
        }
        if (sourceChildren.length > 1 && preserveCompoundTopology) {
            const preserved = bakeGeometryClone(geometry);
            if (preserved) {
                geometry.remove();
                return preserved;
            }
        }
        if (sourceChildren.length > 1) {
            const compound = new paper.CompoundPath({ insert: false });
            compound.applyMatrix = false;
            compound.matrix = new paper.Matrix();
            sourceChildren.forEach(child => {
                const normalized = bakeGeometryClone(child);
                if (!normalized) return;
                try { normalized.setClockwise?.(targetClockwise); } catch (_) {}
                compound.addChild(normalized);
            });
            geometry.remove();
            return compound;
        }
    }
    const path = bakeGeometryClone(geometry);
    if (path) {
        try { path.setClockwise?.(targetClockwise); } catch (_) {}
        geometry.remove();
        return path;
    }
    return geometry;
}

export function interiorPointOf(geometry) {
    try {
        const leaf = geometry instanceof paper.CompoundPath
            ? (geometry.children?.[0] || null)
            : geometry;
        const point = leaf?.getInteriorPoint?.();
        if (point) return point;
        return geometry.bounds?.center || null;
    } catch (_) {
        return geometry?.bounds?.center || null;
    }
}

export function evenOddContains(baseGeometry, point) {
    if (!baseGeometry || !point) return false;
    try {
        const leaves = baseGeometry instanceof paper.CompoundPath
            ? Array.from(baseGeometry.children || [])
            : [baseGeometry];
        let hits = 0;
        leaves.forEach(leaf => {
            try { if (leaf?.contains?.(point)) hits += 1; } catch (_) {}
        });
        return hits % 2 === 1;
    } catch (_) {
        return false;
    }
}

/**
 * Rebuild an accepted boolean result as an even-odd compound. Boolean
 * outputs are disjoint contours, so even-odd renders exactly the intended
 * material while being immune to per-contour winding quirks.
 */
function evenOddResult(geometry) {
    if (!geometry) return geometry;
    if (geometry instanceof paper.CompoundPath) {
        geometry.fillRule = 'evenodd';
        return geometry;
    }
    return geometry;
}

/** Even-odd containment used as a second opinion about a boolean candidate. */
function evenOddProbeContains(baseGeometry, point) {
    return evenOddContains(baseGeometry, point);
}

/**
 * True when a hole cutter actually overlaps a solid's material. Bounds
 * overlap alone is not enough (grazing contours), and Paper booleans can
 * miss tiny overlaps, so several sample points of the cutter vote inside
 * the base under even-odd semantics.
 */
function contourSamplePoints(geometry, count = 8) {
    const points = [];
    try {
        const leaf = geometry instanceof paper.CompoundPath
            ? (geometry.children?.[0] || null)
            : geometry;
        const length = leaf?.length || 0;
        if (length > 0) {
            for (let k = 0; k < count; k++) {
                const point = leaf.getPointAt((length * k) / count);
                if (point) points.push(point);
            }
        }
    } catch (_) {}
    return points;
}

function holeOverlapsSolid(holeGeom, baseGeom) {
    if (!holeGeom || !baseGeom) return false;
    // Either direction counts: a hole grazing a solid, or a small solid
    // island sitting entirely inside a hole region, both need the cut.
    const holeProbes = [];
    const holeInterior = interiorPointOf(holeGeom);
    if (holeInterior) holeProbes.push(holeInterior);
    holeProbes.push(...contourSamplePoints(holeGeom));
    if (!holeProbes.length && holeGeom.bounds?.center) holeProbes.push(holeGeom.bounds.center);
    if (holeProbes.some(point => evenOddProbeContains(baseGeom, point))) return true;
    const solidProbes = [];
    const solidInterior = interiorPointOf(baseGeom);
    if (solidInterior) solidProbes.push(solidInterior);
    solidProbes.push(...contourSamplePoints(baseGeom));
    if (!solidProbes.length && baseGeom.bounds?.center) solidProbes.push(baseGeom.bounds.center);
    return solidProbes.some(point => evenOddProbeContains(holeGeom, point));
}

/**
 * Last-resort CSG reconstruction: compose the solid and its accepted cutters
 * as one even-odd compound instead of trusting a Paper subtract that returned
 * a degenerate or empty result. Cutter geometry is clipped to the solid first
 * so no stray fill escapes the material.
 */
function buildEvenOddComposite(baseGeometry, holeGeometries) {
    const holes = (Array.isArray(holeGeometries) ? holeGeometries : [])
        .map(entry => (entry && entry.geom ? entry.geom : entry))
        .filter(Boolean);
    if (!baseGeometry || !holes.length) return null;
    const composite = new paper.CompoundPath({ insert: false });
    composite.applyMatrix = false;
    composite.matrix = new paper.Matrix();
    composite.fillRule = 'evenodd';
    const append = geometry => {
        if (!geometry) return;
        if (geometry instanceof paper.CompoundPath) {
            const children = geometry.removeChildren();
            children.forEach(append);
            return;
        }
        if (geometry instanceof paper.Path) {
            const clone = bakeGeometryClone(geometry);
            if (clone) composite.addChild(clone);
        }
    };
    append(baseGeometry.clone?.({ insert: false }) || baseGeometry);
    holes.forEach(source => {
        const hole = source.clone?.({ insert: false }) || source;
        if (!hole) return;
        let clipped = null, clipFailed = false;
        try {
            const clipBase = baseGeometry.clone?.({ insert: false });
            if (clipBase) {
                clipped = clipBase.intersect(hole, { insert: false });
                clipBase.remove();
            }
        } catch (_) { clipFailed = true; clipped = null; }
        if (clipped && Math.abs(clipped.area || 0) > 1e-12) {
            append(clipped);
            try { hole.remove(); } catch (_) {}
            return;
        }
        if (clipped) { try { clipped.remove(); } catch (_) {} }
        if (!clipFailed) {
            // Empty clip with a working boolean: the cutter is genuinely
            // outside this solid. Skipping it avoids a stray filled speck.
            const interior = interiorPointOf(hole);
            if (interior && !evenOddProbeContains(baseGeometry, interior)) {
                try { hole.remove(); } catch (_) {}
                return;
            }
        }
        append(hole);
    });
    if (composite.children.length <= 1) {
        try { composite.remove(); } catch (_) {}
        return null;
    }
    return composite;
}

/**
 * Validate a subtraction result against the area it started from. A legitimate
 * perforation can leave less than 5% of the original solid (A/F/A, thin
 * bands), so only an empty, impossible or non-decreasing result is rejected.
 * @param {number} originalArea area before this specific subtraction step
 */
function subtractionMetrics(originalArea, result, operandArea) {
    const resultArea = Math.abs(Number(result?.area) || 0);
    const operand = Math.abs(Number(operandArea) || 0);
    const scale = Math.max(originalArea, resultArea, operand, 1);
    const tolerance = Math.max(1e-12, scale * 1e-12);
    const areaDelta = originalArea - resultArea;
    const validArea = Number.isFinite(resultArea) && resultArea > 1e-12 &&
        resultArea <= originalArea + tolerance && areaDelta > tolerance;
    const validBounds = !!result?.bounds &&
        Number.isFinite(result.bounds.width) && Number.isFinite(result.bounds.height) &&
        result.bounds.width > 1e-9 && result.bounds.height > 1e-9;
    return { resultArea, operandArea: operand, areaDelta, tolerance, validArea, validBounds };
}

/**
 * A text-to-vector CompoundPath keeps its counters as internal contours until
 * the user explicitly decomposes it. Those contours are still real geometry,
 * not a visual transparency: expose them to CSG as virtual cutters so every
 * solid below the compound is perforated immediately.
 */
function collectInternalVirtualHoles(items) {
    const result = [];
    const visited = new Set();
    const visit = item => {
        if (!item || visited.has(item)) return;
        const owner = getPublicOwner(item, new Set());
        if (!owner) {
            item.children?.forEach(visit);
            return;
        }
        if (visited.has(owner)) return;
        visited.add(owner);

        if (!owner.data?.isSmartFusion && owner.data?.geomBase) {
            const base = owner.data.geomBase;
            const children = Array.isArray(base?.children) ? base.children : [];
            children.forEach((child, index) => {
                const data = child?.data || {};
                const isHoleContour = data.semanticKind === VECTOR_KIND.HOLE ||
                    data.isHole === true || data.originalIsHole === true;
                if (!isHoleContour) return;
                const geometry = child.clone({ insert: false });
                geometry.applyMatrix = false;
                geometry.matrix = new paper.Matrix();
                try {
                    const matrix = owner.globalMatrix?.clone?.() || owner.matrix?.clone?.();
                    if (matrix && !matrix.isIdentity()) geometry.transform(matrix);
                } catch (_) {}
                geometry.applyMatrix = true;
                result.push({
                    geom: geometry,
                    fusionId: `internal:${owner.id}:${index}`,
                    group: owner,
                    ownerContainmentKey: owner.data?.containmentKey || null,
                    internal: true
                });
            });
        }

        // Semantic owners own their internal contours. Plain structural groups
        // must still be traversed so nested user vectors are discovered.
        if (!owner.data?.semanticKind && !owner.data?.isSmartFusion) {
            owner.children?.forEach(visit);
        }
    };
    (Array.isArray(items) ? items : [items]).forEach(visit);
    return result;
}

// CSG operands are calculated in project/global coordinates. Before adding
// the result back under a transformed Path/CompoundPath, convert it to the
// owner's local coordinate system. Otherwise a moved fusion mask is rebuilt
// with identity coordinates and drifts from its Raster after mouse-up.
function attachGlobalGeometryToOwnerLocal(geometry, owner) {
    if (!geometry || !owner) return geometry;
    try {
        const ownerGlobal = owner.globalMatrix;
        const inverse = ownerGlobal?.inverted?.();
        if (inverse && typeof geometry.transform === "function") {
            geometry.transform(inverse);
        }
    } catch (e) {}
    return geometry;
}

function isCompoundGeometry(geometry) {
    return !!(geometry && (geometry.className === 'CompoundPath' ||
        (typeof paper !== 'undefined' && paper.CompoundPath && geometry instanceof paper.CompoundPath)));
}

function isPathGeometry(geometry) {
    return !!(geometry && (geometry.className === 'Path' ||
        (typeof paper !== 'undefined' && paper.Path && geometry instanceof paper.Path)));
}

function updateSelectionReference(oldOwner, replacement) {
    if (!oldOwner || !replacement) return;
    if (window.selectedItem === oldOwner) window.selectedItem = replacement;
    if (Array.isArray(window.selectedItems)) {
        window.selectedItems = window.selectedItems.map(item => item === oldOwner ? replacement : item);
    }
    if (window.nodeEditTarget === oldOwner) window.nodeEditTarget = replacement;
}

function updateContainmentOwnerReference(oldOwner, replacement) {
    let parent = oldOwner?.parent;
    const visited = new Set();
    while (parent && !visited.has(parent)) {
        visited.add(parent);
        const data = parent.data || {};
        if (data.clipGroup === true && (data.publicOwner === oldOwner || data.publicOwnerId === oldOwner.id)) {
            parent.data = {
                ...data,
                publicOwner: replacement,
                publicOwnerId: replacement.id,
                transformOwnerId: replacement.id
            };
        }
        parent = parent.parent;
    }
}

/*
 * Owner replacement infrastructure.
 *
 * Paper.Path is a single-contour item and has no addChild/removeChildren
 * contract. A subtraction can legitimately return a CompoundPath (for
 * example a rectangle with an interior hole), so the original owner has to be
 * replaced by a CompoundPath. Every public reference to the old owner
 * (selection, node-edit target, containment wrappers, fusion registry) must
 * follow the replacement, otherwise the studio keeps operating on a detached
 * object after a perfectly valid boolean.
 */
function copyOwnerState(source, target) {
    if (!source || !target) return target;
    target.data = { ...(source.data || {}) };
    target.name = source.name;
    target.visible = source.visible !== false;
    target.opacity = source.opacity;
    target.blendMode = source.blendMode;
    target.locked = source.locked === true;
    target.clipped = source.clipped === true;
    target.clipMask = source.clipMask === true;
    target.applyMatrix = false;
    if (source.matrix?.clone) target.matrix = source.matrix.clone();
    if (source.fillColor?.clone) target.fillColor = source.fillColor.clone();
    else target.fillColor = source.fillColor || null;
    if (source.strokeColor?.clone) target.strokeColor = source.strokeColor.clone();
    else target.strokeColor = source.strokeColor || null;
    target.strokeWidth = source.strokeWidth;
    target.strokeScaling = source.strokeScaling;
    target.fillRule = source.fillRule;
    target.dashArray = source.dashArray?.slice?.() || source.dashArray || null;
    return target;
}

function remapOwnerReferences(oldOwner, replacement, parentBeforeRemove = null) {
    if (!oldOwner || !replacement || oldOwner === replacement) return replacement;
    const oldId = oldOwner.id;
    const replace = item => item === oldOwner ? replacement : item;

    if (Array.isArray(window.selectedItems)) {
        window.selectedItems = window.selectedItems.map(replace);
    }
    if (window.selectedItem === oldOwner) window.selectedItem = replacement;
    if (Array.isArray(window._ekkoHistorySelection)) {
        window._ekkoHistorySelection = window._ekkoHistorySelection.map(replace);
    }
    if (window.nodeEditTarget === oldOwner) window.nodeEditTarget = replacement;

    // A public owner can live inside a product containment wrapper or a
    // fusion group. Keep those explicit references valid after a Path has to
    // become a CompoundPath because a boolean produced multiple contours.
    let ancestor = parentBeforeRemove || oldOwner.parent;
    const visited = new Set();
    while (ancestor && !visited.has(ancestor)) {
        visited.add(ancestor);
        const data = ancestor.data || {};
        for (const key of ["publicOwner", "owner", "maskGroup", "originalVector", "group"]) {
            if (data[key] === oldOwner) data[key] = replacement;
        }
        if (data.publicOwnerId === oldId) data.publicOwnerId = replacement.id;
        if (data.transformOwnerId === oldId) data.transformOwnerId = replacement.id;
        ancestor = ancestor.parent;
    }
    return replacement;
}

/**
 * Mueve un hijo desde una geometria ya convertida al espacio local del owner
 * hacia su nuevo padre, conservando su posicion. La matriz compuesta es
 * obligatoria: la geometria de trabajo ya fue convertida al espacio local
 * del owner (attachGlobalGeometryToOwnerLocal) y su matriz forma parte de
 * esa conversion. Mover al hijo con su matriz original descartaba la
 * conversion y la pieza volvia a transformarse con la matriz del owner.
 */
function adoptConvertedChild(newParent, working, child) {
    if (!child) return null;
    try {
        const workingMatrix = working?.matrix?.clone?.() || new paper.Matrix();
        const childMatrix = child?.matrix?.clone?.() || new paper.Matrix();
        child.matrix = workingMatrix.concatenate(childMatrix);
    } catch (_) {}
    newParent.addChild(child);
    return child;
}

/**
 * Firma geometrica de un contorno. Dos contornos con la misma caja y la misma
 * area son el mismo contorno: instalarlos dos veces rompe la paridad evenodd
 * (un hueco con profundidad 2 se rellena) y el solido se ve macizo.
 */
function contourSignature(geometry) {
    try {
        const b = geometry?.bounds;
        if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.width)) return null;
        return [b.x.toFixed(2), b.y.toFixed(2), b.width.toFixed(2), b.height.toFixed(2),
            Math.abs(Number(geometry.area) || 0).toFixed(2)].join('|');
    } catch (_) { return null; }
}

/**
 * Instala los hijos de un resultado de CSG descartando duplicados exactos.
 * Devuelve cuantos se instalaron y cuantos se descartaron.
 */
function installUniqueContours(target, children, working) {
    const seen = new Set();
    let installed = 0, dropped = 0;
    (Array.isArray(children) ? children : []).forEach(child => {
        if (!child) return;
        const signature = contourSignature(child);
        if (signature) {
            if (seen.has(signature)) {
                dropped += 1;
                try { child.remove?.(); } catch (_) {}
                return;
            }
            seen.add(signature);
        }
        adoptConvertedChild(target, working, child);
        installed += 1;
    });
    return { installed, dropped };
}

function replacePublicOwner(owner, replacement) {
    if (!owner || !replacement || owner === replacement) return owner;
    const parent = owner.parent;
    const index = typeof owner.index === "number"
        ? owner.index
        : (parent?.children?.indexOf?.(owner) ?? 0);
    copyOwnerState(owner, replacement);
    if (replacement.data) {
        if (replacement.data.ownerId === owner.id) replacement.data.ownerId = replacement.id;
        if (replacement.data.publicOwnerId === owner.id) replacement.data.publicOwnerId = replacement.id;
        if (replacement.data.transformOwnerId === owner.id) replacement.data.transformOwnerId = replacement.id;
        replacement.data.publicOwner = true;
    }
    if (parent?.insertChild) parent.insertChild(index, replacement);
    else parent?.addChild?.(replacement);
    // Containment metadata must be fixed while the old owner still has its
    // parent chain; Paper clears item.parent as soon as remove() is called.
    remapOwnerReferences(owner, replacement, parent);
    updateSelectionReference(owner, replacement);
    updateContainmentOwnerReference(owner, replacement);
    owner.remove();
    try { window.EKKO_FUSION_CONTROLLER?.rebuildFusionRegistry?.(); } catch (_) {}
    return replacement;
}

/*
 * Promote a Path owner to a CompoundPath when a boolean produced more than
 * one contour. Kept as a named seam because the decomposition route reports
 * through it; it now delegates to the shared owner-replacement contract.
 */
function promotePathOwner(owner, geometry) {
    if (!owner || !owner.parent || !geometry) return null;
    const replacement = new paper.CompoundPath({ insert: false });
    if (isCompoundGeometry(geometry)) {
        const children = geometry.removeChildren ? geometry.removeChildren() : [];
        installUniqueContours(replacement, children, geometry);
    } else if (isPathGeometry(geometry)) {
        replacement.addChild(geometry.clone({ insert: false }));
    } else {
        replacement.remove?.();
        return null;
    }
    replacement.applyMatrix = false;
    const installed = replacePublicOwner(owner, replacement);
    // Un resultado de CSG son contornos disjuntos y DEBE renderizarse par-impar.
    // Paper.jsgive por defecto fillRule 'nonzero' al resultado booleano: con
    // 'nonzero' y todos los contornos del mismo sentido el solido se rellena
    // macizo y los huecos desaparecen aunque el corte este instalado.
    installed.fillRule = (replacement.children?.length || 0) > 1
        ? 'evenodd'
        : (geometry.fillRule || owner.data?.originalFillRule || 'evenodd');
    installed.data = { ...(installed.data || {}), fillRule: installed.fillRule, csgMaterialized: true };
    geometry.remove?.();
    return installed;
}

/**
 * Install a detached boolean result into its public owner.
 *
 * Paper.js Path and CompoundPath do not share a child API. A subtraction can
 * legitimately turn one closed Path into a CompoundPath with several
 * contours, so calling addChildren() on the original Path used to abort CSG
 * for perfectly valid small holes and imported vector bases.
 *
 * @param {boolean} geometryIsLocal true when `geometry` is already expressed in
 *   the owner's local space (the outline route works that way); false means the
 *   geometry arrives in project coordinates and must be converted first.
 */
export function installOwnerGeometry(owner, geometry, geometryIsLocal = false) {
    if (!owner || !geometry) return owner;
    const working = geometry?.clone?.({ insert: false }) || geometry;
    const geometryFillRule = working.fillRule;
    if (!geometryIsLocal) attachGlobalGeometryToOwnerLocal(working, owner);

    if (isCompoundGeometry(owner)) {
        try {
            // Purga defensiva: removeChildren() puede no vaciar si el owner ya
            // fue materializado antes en este mismo paso, y un hijo colgante
            // duplica un contorno. Sin esto la paridad evenodd se invierte.
            let purged = [];
            try { purged = owner.removeChildren() || []; } catch (_) { purged = []; }
            if (owner.children && owner.children.length) {
                let rest = [];
                try { rest = owner.removeChildren() || []; } catch (_) { rest = []; }
                purged = purged.concat(rest);
            }
            purged.forEach(stale => { try { stale?.remove?.(); } catch (_) {} });
            if (isCompoundGeometry(working)) {
                const moved = working.removeChildren();
                installUniqueContours(owner, moved, working);
            } else if (isPathGeometry(working)) owner.addChild(working);
            // Mismo contrato par-impar que promotePathOwner: si el owner queda
            // con multi-contorno, 'nonzero' rellenaria macizo y esconderia los
            // huecos ya perforados.
            const installedRule = (owner.children?.length || 0) > 1
                ? 'evenodd'
                : geometryFillRule;
            if (installedRule) {
                owner.fillRule = installedRule;
                owner.data = { ...(owner.data || {}), fillRule: installedRule };
            }
        } catch (_) {}
        // Solo se elimina el contenedor de trabajo si NO fue adoptado: en la
        // rama Path, working es ahora hijo del owner y removerlo vaciaria el
        // solido (el CSG posterior lo tapaba dentro del producto, pero fuera
        // del mockup quedaba destruido).
        if (working.parent !== owner) working.remove?.();
        return owner;
    }

    if (isPathGeometry(owner)) {
        const singleContour = isPathGeometry(working)
            ? working
            : (isCompoundGeometry(working) && (working.children?.length === 1) ? working.children[0] : null);
        if (singleContour && isPathGeometry(singleContour)) {
            try {
                const baked = singleContour.clone({ insert: false });
                baked.applyMatrix = true;
                baked.transform(working.matrix?.clone?.().concatenate(singleContour.matrix || new paper.Matrix()) || new paper.Matrix());
                baked.applyMatrix = false;
                baked.matrix = new paper.Matrix();
                owner.removeSegments();
                owner.addSegments(baked.segments.map(segment => segment.clone()));
                baked.remove?.();
                owner.closed = singleContour.closed === true;
                working.remove?.();
                return owner;
            } catch (_) {}
        }
        if (isCompoundGeometry(working)) {
            const promoted = promotePathOwner(owner, working);
            if (promoted) {
                if (geometryFillRule) {
                    promoted.fillRule = geometryFillRule;
                    promoted.data = { ...(promoted.data || {}), fillRule: geometryFillRule };
                }
                working.remove?.();
                return promoted;
            }
        }
        return owner;
    }

    // A future owner type may be a Group. Keep the operation defensive rather
    // than mutating an object with an incompatible Paper.js child API.
    try {
        if (typeof owner.removeChildren === 'function') owner.removeChildren();
        if (typeof owner.addChild === 'function') owner.addChild(working);
    } catch (_) {
        working.remove?.();
    }
    return owner;
}

// Backward-compatible name used by the calado route and older outline callers.
export function installGeometryInOwner(owner, geometry) {
    return installOwnerGeometry(owner, geometry, false);
}

// CSG geometry is kept in project coordinates, but a detached SVG hole must
// never subtract or render outside the active product boundary. The original
// hole item is not modified; only the temporary boolean operand is confined.
function confineSubtractiveGeometry(geometry, holeOwner = null) {
    if (!geometry || !window.clipMask || window.infiniteCanvasMode) return geometry;
    let boundary = null;
    try {
        boundary = getGlobalUnsubtractedPath(window.clipMask);
        if (!boundary) {
            // clipMask no tiene geomBase: su geometria ya esta en coordenadas
            // de proyecto. Hornearla a applyMatrix=false es obligatorio; con
            // applyMatrix=true el intersect contra el hueco escalado devuelve
            // vacio y todos los huecos quedan descartados (acc:0).
            try {
                const c = window.clipMask.clone({ insert: false });
                c.applyMatrix = true;
                c.transform(c.matrix || new paper.Matrix());
                c.applyMatrix = false;
                c.matrix = new paper.Matrix();
                boundary = c;
            } catch (_) {
                try { boundary = window.clipMask.clone({ insert: false }); } catch (e) {}
            }
        }
        const before = csgGeometrySnapshot(geometry);
        // Hornear el hueco a coordenadas de proyecto es obligatorio antes del
        // intersect: con applyMatrix=true Paper.js lee segmentos crudos e
        // ignora la matriz, de modo que dos operandos escalados nunca se
        // intersecan y el confine devuelve vacio (acc:0, huecos que parecen
        // transparencias tras agrandar con tiradores).
        let bakedHole = null;
        try {
            if (geometry.applyMatrix !== false) {
                bakedHole = geometry.clone({ insert: false });
                bakedHole.applyMatrix = true;
                bakedHole.transform(bakedHole.matrix || new paper.Matrix());
                bakedHole.applyMatrix = false;
                bakedHole.matrix = new paper.Matrix();
            }
        } catch (_) { bakedHole = null; }
        const operand = bakedHole || geometry;
        const confined = operand.intersect(boundary, { insert: false });
        csgTraceOperation(activeCSGTracePass, 'confine.intersect', {
            success: !!confined, input: before, boundary: csgGeometrySnapshot(boundary), output: csgGeometrySnapshot(confined),
            accepted: !!confined && Math.abs(confined.area || 0) > 0.001
        });
        if (confined && Math.abs(confined.area || 0) > 0.001) {
            geometry.remove();
            try { bakedHole?.remove?.(); } catch (_) {}
            return confined;
        }
        if (confined) { try { confined.remove(); } catch (_) {} }
        try { bakedHole?.remove?.(); } catch (_) {}
        // Un resultado vacio NO prueba que el cortador este fuera del
        // producto: el booleano de Paper.js tambien se vacia con geometria
        // compleja a caballo del borde curvo, y el intersect entre dos
        // operandos horneados puede seguir vacio por precision numerica.
        // Solo se descarta con prueba positiva de exterioridad; si solapa,
        // se conserva sin confinar para que la porcion contenida siga
        // cortando de forma dinamica, igual que los solidos recortados por
        // el borde del mockup.
        // Los huecos REALES se conservan SIEMPRE: el laser graba todo lo que
        // esta por debajo de su capa, por lo que jamas pueden degradarse a
        // transparencia ni descartarse. Solo se descartan cut-lines reales.
        // `geometry` es un clon temporal SIN data: la semantica del hueco vive
        // en su owner. Por eso se lee desde holeOwner y no desde geometry.data.
        const isRealHole = holeOwner?.data?.isHole === true ||
            holeOwner?.data?.originalIsHole === true ||
            holeOwner?.data?.semanticKind === VECTOR_KIND.HOLE;
        const isCutLine = holeOwner?.data?.isCutLine === true ||
            holeOwner?.data?.isCutState === true ||
            holeOwner?.data?.sourceCutLine === true;
        if (isRealHole && !isCutLine) {
            // Retornar el hueco HORNEADO a coordenadas de mundo. Paper.js lee
            // segmentos crudos e ignora .matrix mientras applyMatrix=true, por
            // lo que devolver la geometria sin hornear hacia al CSG a probar
            // la posicion local vieja: el par se rechaza como 'no-intersection'
            // y el solido queda macizo aunque el hueco siga ahi.
            const baked = bakeGeometryClone(geometry);
            if (baked) {
                csgTraceOperation(activeCSGTracePass, 'confine.intersect', {
                    success: true, input: before, boundary: csgGeometrySnapshot(boundary),
                    output: csgGeometrySnapshot(baked), accepted: true,
                    fallback: 'retain-real-hole-baked'
                });
                return baked;
            }
            csgTraceOperation(activeCSGTracePass, 'confine.intersect', {
                success: true, input: before, boundary: csgGeometrySnapshot(boundary),
                output: null, accepted: true, fallback: 'retain-real-hole-always'
            });
            return geometry;
        }
        // Los cut-lines si pueden descartarse si no solapan el boundary
        if (boundary && !subtractiveOverlapsBoundary(geometry, boundary)) {
            geometry.remove();
            return null;
        }
        csgTraceOperation(activeCSGTracePass, 'confine.intersect', {
            success: true, input: before, boundary: csgGeometrySnapshot(boundary),
            output: null, accepted: true, fallback: 'retain-overlapping-operand'
        });
    } catch (e) {
        csgTraceOperation(activeCSGTracePass, 'confine.intersect', {
            success: false, error: String(e?.stack || e), input: csgGeometrySnapshot(geometry),
            boundary: csgGeometrySnapshot(boundary), accepted: true, fallback: 'retain-unconfined-operand'
        });
        // If Paper.js cannot boolean-intersect this boundary, clipItem still
        // provides the final visual containment; never destroy the operand.
    } finally {
        try { boundary?.remove?.(); } catch (e) {}
    }
    return geometry;
}

/*
 * Prueba positiva de exterioridad: true solo cuando el cortador esta
 * totalmente fuera del producto (cajas disjuntas o ningun punto de muestra
 * contenido en ninguna direccion). Un hueco a caballo del borde solapa y
 * debe conservarse.
 */
function subtractiveOverlapsBoundary(geometry, boundary) {
    try {
        if (!geometry || !boundary) return true;
        const gb = geometry.bounds, bb = boundary.bounds;
        if (!gb || !bb || !Number.isFinite(gb.width) || !Number.isFinite(bb.width)) return true;
        if (!gb.intersects(bb)) return false;
        const probes = [];
        try {
            const interior = interiorPointOf(geometry);
            if (interior) probes.push(interior);
        } catch (_) {}
        try { probes.push(...contourSamplePoints(geometry, 8)); } catch (_) {}
        if (!probes.length && geometry.bounds?.center) probes.push(geometry.bounds.center);
        if (probes.some(point => { try { return evenOddContains(boundary, point); } catch (_) { return false; } })) return true;
        const bProbes = [];
        try {
            const bInterior = interiorPointOf(boundary);
            if (bInterior) bProbes.push(bInterior);
        } catch (_) {}
        try { bProbes.push(...contourSamplePoints(boundary, 8)); } catch (_) {}
        if (bProbes.some(point => { try { return evenOddContains(geometry, point); } catch (_) { return false; } })) return true;
        return false;
    } catch (_) {
        return true;
    }
}



/* El color con el que se ve el lienzo de verdad.
   Se lee del DOM en el momento en que hace falta, no como un valor fijo: si
   el fondo del lienzo cambia, el perforado tiene que cambiar con el o se
   veria un rectangulo del color viejo tapando el dibujo.

   Se prueba primero el elemento del lienzo y, si no esta, la variable de
   estilo; el ultimo recurso es el gris que usa la app. */
function colorDelLienzo() {
    const respaldo = new paper.Color('#cbd5e1');
    try {
        const fondo = typeof paper !== 'undefined' && paper.view && paper.view.element
            ? paper.view.element
            : (typeof document !== 'undefined' ? document.getElementById('editorCanvas') : null);
        if (fondo) {
            const css = typeof getComputedStyle === 'function' ? getComputedStyle(fondo) : null;
            const color = css && css.backgroundColor;
            if (color && color !== 'transparent' && color !== 'rgba(0, 0, 0, 0)') {
                // paper.Color no tiene isValid: se prueba dejando que toCSS
                // devuelva algo. Si el color se lee mal y el perforado se
                // queda con el respaldo, se ve un parche del color viejo
                // tapando el dibujo.
                const c = new paper.Color(color);
                const cssDelColor = c.toCSS();
                if (cssDelColor && cssDelColor !== 'rgba(0, 0, 0, 0)') return c;
            }
        }
    } catch (_) { /* se usa el respaldo */ }
    return respaldo;
}

function applyHoleVisualStyle(item) {
    if (!item) return;
    /*
     * A real hole is a semantic cutter, never a painted contour.
     *
     * The former implementation used the source stroke (or a dark fallback)
     * to draw every hole. That made the editor's visual guide look like the
     * mechanism that produced the hole and allowed source styles from
     * templates such as 007.svg to leak into the cutter contract. It also
     * made opacity/transparency appear to be part of the boolean operation.
     *
     * The owner remains a real, closed, selectable Paper.js geometry with
     * opacity 1. Its only visual effect is the CSG subtraction applied to
     * solids below it. Selection and node-edit overlays are responsible for
     * showing an active hole while it is selected.
     */
    const before = {
        fillColor: csgColorSnapshot(item.fillColor),
        strokeColor: csgColorSnapshot(item.strokeColor),
        opacity: item.opacity
    };
    item.data = {
        ...(item.data || {}),
        semanticKind: VECTOR_KIND.HOLE,
        isHole: true,
        isSolidShape: false,
        holeRenderMode: 'semantic-cutter-no-paint'
    };

    const clearPaint = node => {
        if (!node || node.clipMask || node.data?.isMask || node.data?.mockup) return;
        node.visible = true;
        node.opacity = 1;
        if (node instanceof paper.Path || node instanceof paper.CompoundPath) {
            node.fillColor = null;
            node.strokeColor = null;
            node.strokeWidth = 0;
        }
        node.children?.forEach(clearPaint);
    };
    clearPaint(item);

    /* Una pieza DESCOMPUESTA es un hueco que ya no le resta a nadie: queda
       sola en la capa y su CSG no corre. Un hueco real es una PERFORACION,
       asi que tiene que dejar ver el lienzo a traves de el, perforando lo que
       este por debajo segun el orden de apilamiento.

       Sin esto, el cliente ve el cuerpo negro de la letra a traves del hueco
       y cree que esta relleno: eso pasaba con las aperturas de la B.

       No se le dibuja contorno porque un hueco real no tiene borde: se
       rellena con el color del lienzo, que es lo que hace que se vea el
       fondo y no el material de abajo.

       Los huecos que siguen DENTRO de un solido conservan el modo sin
       pintura: alla el relleno par-impar del compuesto ya hace el trabajo. */
    if (item.data?.decomposedLayer === true) {
        item.fillColor = colorDelLienzo();
        item.strokeColor = null;
        item.strokeWidth = 0;
    }

    csgTraceEvent(activeCSGTracePass, 'hole-visual-style', {
        owner: csgItemSnapshot(item), before,
        after: {
            fillColor: csgColorSnapshot(item.fillColor),
            strokeColor: csgColorSnapshot(item.strokeColor),
            opacity: item.opacity
        },
        visualMode: 'semantic-cutter-no-paint',
        physicalCSGRequired: true,
        colorIsNotSemantic: true
    });
}

// Render-order authority lives in vectorSemantics.js. CSG must use the same
// stacking-unit comparator as selection, ordering and audit code.

function extractSubtractiveItems(topList) {
    const result = [];
    const visited = new Set();
    function collectRecursive(item, ancestors = new Set()) {
        if (!item || visited.has(item)) return;
        visited.add(item);

        // Resolve each item with its own guarded owner path. `ancestors` is
        // kept separately so an owner that resolves back to an ancestor is
        // rejected without preventing valid children from being visited.
        const content = getPublicOwner(item, new Set());
        if (!content) return;
        const resolvedToAncestor = ancestors.has(content) && content !== item;
        if (resolvedToAncestor) {
            item.children?.forEach(child => {
                if (!child.clipMask && !(child.data && (child.data.wasClipMask || child.data.isMask))) {
                    collectRecursive(child, new Set(ancestors));
                }
            });
            return;
        }
        if (!visited.has(content)) visited.add(content);

        // Una fusión sólida participa del CSG mediante su máscara, no como
        // un grupo completo que también contiene la imagen. Una fusión que
        // reemplazó un hueco se representa mediante su hueco virtual.
        if (content.data?.isSmartFusion) {
            const fusionMask = content.children?.find(child =>
                child.clipMask || child.data?.isFusionMask
            );
            if (fusionMask && !fusionMask.data?.isHole && fusionMask.data?.geomBase) {
                result.push(fusionMask);
            }
            return;
        }

        const nextAncestors = new Set(ancestors);
        nextAncestors.add(item);
        nextAncestors.add(content);
        if (isGroup(content) && content.children && content.children.length > 0) {
            content.children.forEach(c => {
                if (!c.clipMask && !(c.data && (c.data.wasClipMask || c.data.isMask))) {
                    collectRecursive(c, nextAncestors);
                }
            });
        } else if (content.data && (content.data.geomBase || csgSolidWithoutBase(content)) && content.data.isCutLine !== true) {
            result.push(content);
        }
    }
    topList.forEach(topItem => {
        collectRecursive(topItem);
    });
    return result;
}

/* P2.6: "letra" para el guard de pares CSG. Una hoja de texto convertido
   lleva role "letter" (stampDesignItem de weldTextRun) o source "text-vector"
   (los clones/derivados heredan la fuente aunque el role se haya perdido). */
function esLetraCsg(item) {
    const d = item?.data || {};
    return d.role === 'letter' || d.source === 'text-vector';
}

function csgSolidWithoutBase(item) {
    try {
        const d = item?.data || {};
        if (d.isCutLine === true || d.isHole === true || d.isFusionMask === true ||
            d.isSmartFusion === true || d.mockup === true || d.isMask === true) return false;
        if (d.semanticKind === VECTOR_KIND.HOLE) return false;
        if (!(item instanceof paper.PathItem)) return false;
        if (!(Math.abs(item.area || 0) > 1e-6)) return false;
        return true;
    } catch (_) { return false; }
}

export function recalculateDynamicSubtractions(targetLayer = null, virtualHoleEntries = null) {
    const layer = targetLayer || getCanonicalDesignLayer() || null;
    const report = {
        schema: 'ekko-csg-report/1',
        targetLayer: layer?.name || null,
        filteredItemCount: 0,
        subtractiveItemCount: 0,
        candidatePairs: 0,
        acceptedPairs: 0,
        rejectedPairs: 0,
        failedBooleans: [],
        status: 'started',
        completed: false,
        holeOwnerCount: 0,
        acceptedHoleCount: 0,
        unresolvedHoles: 0,
        acceptedHoleKeys: [],
        evaluatedHoleKeys: []
    };
    const traceSeedItems = layer?.children ? [...layer.children] : [];
    const tracePass = csgTraceBegin(layer, traceSeedItems);
    const previousTracePass = activeCSGTracePass;
    activeCSGTracePass = tracePass;
    let tracedItems = [];
    let traceReason = null;
    const evaluatedHoleKeys = new Set();
    const acceptedHoleKeys = new Set();
    try {
    // Virtual holes come from three sources: explicit fusion records, internal
    // counters of a text-to-vector CompoundPath that has not been decomposed,
    // and any caller-supplied cutter list. All of them are real geometry.
    const providedVirtualHoles = Array.isArray(virtualHoleEntries)
        ? virtualHoleEntries
        : (Array.isArray(window._fusionVirtualHoles) ? window._fusionVirtualHoles : []);
    if (!layer || !layer.children) { traceReason = 'no-layer-or-children'; report.status = traceReason; return report; }
    const items = [...layer.children].filter(item =>
        item && !item.data?.mockup && !item.data?.isMask && !item.data?.isSelectionBox &&
        !item.data?.isHandle && !item.data?.isSmartGuide && !item.data?.isMeasurement &&
        !item.data?.isTracePreview && !item.data?.isNodeEditOverlay
    );
    const internalVirtualHoles = collectInternalVirtualHoles(items);
    const scopedVirtualHoles = [...providedVirtualHoles, ...internalVirtualHoles];
    tracedItems = items;
    report.filteredItemCount = items.length;
    if (tracePass) tracePass.filteredItems = csgOwnersSnapshot(items);
    if (items.length === 0) { traceReason = 'no-eligible-layer-items'; report.status = traceReason; return report; }
    const subItems = extractSubtractiveItems(items);
    report.subtractiveItemCount = subItems.length;
    report.holeOwnerCount = subItems.filter(item => item?.data?.isHole === true).length;
    if (tracePass) tracePass.subItems = subItems.map(item => csgItemSnapshot(item)).filter(Boolean);
    if (subItems.length === 0) { traceReason = 'no-subtractive-items'; report.status = traceReason; return report; }

    function countSegments(item, visited = new Set()) {
        if (!item || visited.has(item)) return 0;
        visited.add(item);
        if (item.segments) return item.segments.length;
        if (item.children) {
            let total = 0;
            item.children.forEach(c => { total += countSegments(c, visited); });
            return total;
        }
        return 0;
    }

    for (let index = 0; index < subItems.length; index += 1) {
        let item = subItems[index];
        if (item && item.data && item.data.geomBase && !item.data.isHole && item.data.isCutLine !== true) {
            // The rendered children may contain previous CSG cuts. They are
            // never the canonical editable source; geomBase is restored first.
            item.data.csgMaterialized = false;
            const pristine = getGlobalUnsubtractedPath(item);
            if (pristine) {
                const restored = installOwnerGeometry(item, pristine, false);
                if (restored !== item) {
                    item = restored;
                    subItems[index] = restored;
                }
                pristine.remove();
            }
            item.visible = true;
        } else if (item && item.data && item.data.isHole) {
            item.visible = true;
            // El CSG usa isHole como semántica; el objeto sigue siendo visible,
            // seleccionable y con contorno dentro del editor.
            applyHoleVisualStyle(item);
        }
    }

    for (let j = 0; j < subItems.length; j++) {
        let solid = subItems[j];
        // El requisito de geomBase salió: un sólido fresco participa igual
        // (su geometría en vivo es su prístino). Solo se saltan los huecos,
        // las líneas de corte y las máscaras.
        if (!solid || !solid.data || solid.data.isHole || solid.data.isCutLine === true ||
            isMockupOrMask(solid)) continue;
        const pristineBase = getGlobalUnsubtractedPath(solid);
        if (!pristineBase) continue;
        const pristineArea = Math.abs(pristineBase.area || 0);
        const pristineBounds = pristineBase.bounds;

        const intersectingHoles = [];
        for (let i = 0; i < subItems.length; i++) {
            if (i === j) continue;
            const holeItem = subItems[i];
            const holeData = holeItem?.data || {};
            const pair = { solid: csgItemRef(solid), hole: csgItemRef(holeItem),
                containmentKey: { solid: solid?.data?.containmentKey ?? null, hole: holeData.containmentKey ?? null },
                containmentKeyDecision: 'not-used-as-csg-rejection', status: 'rejected', reasons: [] };
            if (!holeItem || !holeItem.data || !holeItem.data.isHole) {
                pair.reasons.push('not-hole');
                if (tracePass) tracePass.candidatePairs.push(pair);
                continue;
            }
            report.candidatePairs += 1;
            pair.ownerMaskWrapper = { isMaskOrMockup: !!isMockupOrMask(holeItem), isContainmentWrapper: !!isContainmentWrapper(holeItem) };
            if (pair.ownerMaskWrapper.isMaskOrMockup) {
                pair.reasons.push('owner-mask-wrapper');
                if (tracePass) tracePass.candidatePairs.push(pair);
                continue;
            }
            // A nested contour owns an explicit containing solid. This is
            // positive topology evidence for that one solid only; it does not
            // replace Z-order for unrelated objects.
            const containmentOwnerMatch = !!(
                holeData.ownerContainmentKey &&
                holeData.ownerContainmentKey === solid.data?.containmentKey
            );
            /* P2.6 (logica LightBurn, pedido del dueno): un hueco pertenece a
               los loops internos de SU forma padre. Cuando hueco y solido son
               AMBAS letras (role letter / source text-vector) y NO hay
               pertenencia, el hueco de una letra NO debe cortar a la letra
               hermana: era el corte cruzado O->H medido en diag-r25m (zAllowed
               dejaba pasar el par por orden Z global). La excepcion
               containmentOwnerMatch conserva el par legitimo de un lote
               descompuesto (contador vs su propia letra). */
            const ambosSonLetras = esLetraCsg(holeItem) && esLetraCsg(solid);
            if (ambosSonLetras && !containmentOwnerMatch) {
                pair.reasons.push('letter-vs-letter');
                if (tracePass) tracePass.candidatePairs.push(pair);
                continue;
            }
            const zAllowed = isAboveInRenderOrder(holeItem, solid) || containmentOwnerMatch;
            const holeStackingUnit = getStackingUnit(holeItem);
            const solidStackingUnit = getStackingUnit(solid);
            pair.zOrder = {
                holeAboveSolid: zAllowed,
                containmentOwnerMatch,
                holeIndex: holeStackingUnit?.index ?? holeItem.index ?? null,
                solidIndex: solidStackingUnit?.index ?? solid.index ?? null,
                holeOwnerIndex: holeItem.index ?? null,
                solidOwnerIndex: solid.index ?? null
            };
            if (!zAllowed) {
                pair.reasons.push('z-order');
                if (tracePass) tracePass.candidatePairs.push(pair);
                continue;
            }
            // Hueco con blanco vectorial real debajo: si la resta falla, queda sin resolver.
            evaluatedHoleKeys.add(holeData.containmentKey || holeItem.id);
            let holeBase = getGlobalUnsubtractedPath(holeItem);
            pair.holeWorldGeometry = csgGeometrySnapshot(holeBase);
            if (!holeBase) {
                pair.reasons.push('owner-geometry-invalid');
                if (tracePass) tracePass.candidatePairs.push(pair);
                continue;
            }
            holeBase = confineSubtractiveGeometry(holeBase, holeItem);
            pair.confinedGeometry = csgGeometrySnapshot(holeBase);
            if (!holeBase) {
                pair.reasons.push('geometry-confine');
                if (tracePass) tracePass.candidatePairs.push(pair);
                continue;
            }
            // For a nested contour the ownerContainmentKey is definitive
            // topology evidence that this is the hole of this solid. Avoid a
            // second expensive pre-boolean on large SVG/text paths; the real
            // subtract below remains the final authority and must reduce area.
            // holeOverlapsSolid() is the second opinion: it counts sample
            // points under even-odd semantics, so a real but tiny overlap is
            // not discarded while a merely grazing contour is.
            const geometryCandidate = containmentOwnerMatch ||
                realGeometryIntersects(pristineBase, holeBase) ||
                holeOverlapsSolid(holeBase, pristineBase);
            if (geometryCandidate) {
                pair.status = 'accepted';
                report.acceptedPairs += 1;
                acceptedHoleKeys.add(holeData.containmentKey || holeItem.id);
                pair.reasons.push(containmentOwnerMatch ? 'accepted-containing-solid' : 'accepted');
                if (tracePass) tracePass.candidatePairs.push(pair);
                intersectingHoles.push(holeBase);
            } else {
                pair.reasons.push('no-intersection');
                if (tracePass) tracePass.candidatePairs.push(pair);
                holeBase.remove();
            }
        }

        // === EKKO SMART FUSION v46: Huecos virtuales (imagen fusionada dentro de hueco) también restan del sólido ===
        if (Array.isArray(scopedVirtualHoles)) {
            scopedVirtualHoles.forEach(function(vh) {
                if (!vh || !vh.geom) return;
                if (isMockupOrMask(solid)) return;
                // Virtual holes carry their live fusion group. Apply the same
                // Z-order contract as physical hole owners when available.
                if (vh.group && !isAboveInRenderOrder(vh.group, solid)) return;
                let vhClone = vh.geom.clone({ insert: false });
                vhClone = confineSubtractiveGeometry(vhClone);
                if (!vhClone) return;
                if (pristineBounds.intersects(vhClone.bounds)) {
                    intersectingHoles.push(vhClone);
                } else {
                    vhClone.remove();
                }
            });
        }

        if (intersectingHoles.length === 0) {
            csgTraceOperation(tracePass, 'solid-pass', { solid: csgItemSnapshot(solid), pristine: csgGeometrySnapshot(pristineBase),
                holeCount: 0, accepted: false, rejection: 'no-intersecting-holes' });
            pristineBase.remove();
            continue;
        }

        let mergedHole = null;
        try {
            for (let k = 0; k < intersectingHoles.length; k++) {
                const curHole = intersectingHoles[k];
                if (!mergedHole) {
                    mergedHole = curHole.clone({ insert: false });
                } else {
                    if (mergedHole.bounds.intersects(curHole.bounds)) {
                        try {
                            const leftBefore = csgGeometrySnapshot(mergedHole);
                            const rightBefore = csgGeometrySnapshot(curHole);
                            const united = mergedHole.unite(curHole, { insert: false });
                            const accepted = !!united && Math.abs(united.area || 0) > 0.01;
                            csgTraceOperation(tracePass, 'unite', { success: !!united, accepted,
                                leftBefore, rightBefore, result: csgGeometrySnapshot(united),
                                rejection: united && !accepted ? 'empty-or-degenerate-result' : null });
                            if (accepted) {
                                mergedHole.remove();
                                mergedHole = united;
                                continue;
                            }
                        } catch (e) {
                            csgTraceOperation(tracePass, 'unite', { success: false, accepted: false,
                                error: String(e?.stack || e), leftBefore: csgGeometrySnapshot(mergedHole), rightBefore: csgGeometrySnapshot(curHole),
                                rejection: 'caught-error' });
                            report.failedBooleans.push({ operation: 'unite', error: String(e?.message || e) });
                        }
                    }
                    const cp = new paper.CompoundPath({ insert: false });
                    if (mergedHole instanceof paper.CompoundPath) {
                        cp.addChildren(mergedHole.removeChildren());
                        mergedHole.remove();
                    } else {
                        cp.addChild(mergedHole);
                    }
                    if (curHole instanceof paper.CompoundPath) {
                        cp.addChildren(curHole.removeChildren());
                    } else {
                        cp.addChild(curHole.clone({ insert: false }));
                    }
                    mergedHole = cp;
                }
            }
        } catch (err) {
            csgTraceOperation(tracePass, 'merge-hole', { success: false, accepted: false,
                error: String(err?.stack || err), rejection: 'caught-error' });
            report.failedBooleans.push({ operation: 'merge-hole', error: String(err?.message || err) });
            mergedHole = null;
        }
        csgTraceOperation(tracePass, 'merge-hole', { success: !!mergedHole, accepted: !!mergedHole,
            result: csgGeometrySnapshot(mergedHole), holeCount: intersectingHoles.length });

        let finalSubtracted = null;
        if (mergedHole) {
            try {
                const solidBefore = csgGeometrySnapshot(pristineBase);
                const holeBefore = csgGeometrySnapshot(mergedHole);
                const testSub = pristineBase.subtract(mergedHole, { insert: false });
                if (testSub) {
                    const metrics = subtractionMetrics(
                        pristineArea,
                        testSub,
                        Math.abs(mergedHole.area || 0)
                    );
                    const testSegments = countSegments(testSub);
                    // Una perforación legítima puede dejar menos del 5% del
                    // sólido original (A/F/A, bandas y detalles finos). El
                    // umbral anterior rechazaba esos huecos y dejaba el
                    // sólido visualmente relleno. Solo se rechaza un resultado
                    // vacío, degenerado o con un área imposible.
                    const accepted = testSegments >= 3 && metrics.validArea && metrics.validBounds;
                    csgTraceOperation(tracePass, 'subtract.merged', { success: true, accepted,
                        solidBefore, holeBefore, result: csgGeometrySnapshot(testSub),
                        testArea: metrics.resultArea, testSegments, pristineArea,
                        areaDelta: metrics.areaDelta, tolerance: metrics.tolerance,
                        rejection: accepted ? null : (!metrics.validArea ? 'area' : (testSegments < 3 ? 'segments' : 'bounds')) });
                    if (accepted) {
                        // El resultado aceptado son contornos disjuntos; par-impar
                        // renderiza exactamente ese material sea cual sea el
                        // sentido de cada contorno.
                        finalSubtracted = evenOddResult(testSub);
                    } else {
                        testSub.remove();
                    }
                } else {
                    csgTraceOperation(tracePass, 'subtract.merged', { success: false, accepted: false,
                        solidBefore, holeBefore, result: null, rejection: 'null-result' });
                }
            } catch (e) {
                csgTraceOperation(tracePass, 'subtract.merged', { success: false, accepted: false,
                    solidBefore: csgGeometrySnapshot(pristineBase), holeBefore: csgGeometrySnapshot(mergedHole),
                    error: String(e?.stack || e), rejection: 'caught-error' });
                report.failedBooleans.push({ operation: 'subtract.merged', error: String(e?.message || e) });
            }
            mergedHole.remove();
        }

        if (!finalSubtracted) {
            let currentProgress = pristineBase.clone({ insert: false });
            let madeProgress = false;
            for (let k = 0; k < intersectingHoles.length; k++) {
                const singleHole = intersectingHoles[k];
                try {
                    const progressBefore = csgGeometrySnapshot(currentProgress);
                    const holeBefore = csgGeometrySnapshot(singleHole);
                    // Cada paso se valida contra el area ACUMULADA hasta aqui,
                    // no contra el solido original: con varios huecos, un paso
                    // que empeore la geometria ya perforada debe rechazarse.
                    const progressArea = Math.abs(currentProgress.area || 0);
                    const stepSub = currentProgress.subtract(singleHole, { insert: false });
                    if (stepSub) {
                        const metrics = subtractionMetrics(
                            progressArea,
                            stepSub,
                            Math.abs(singleHole.area || 0)
                        );
                        const stepSegments = countSegments(stepSub);
                        const accepted = stepSegments >= 3 && metrics.validArea && metrics.validBounds;
                        csgTraceOperation(tracePass, 'subtract.step', { success: true, accepted,
                            solidBefore: progressBefore, holeBefore, result: csgGeometrySnapshot(stepSub),
                            stepArea: metrics.resultArea, stepSegments, pristineArea: progressArea,
                            areaDelta: metrics.areaDelta, tolerance: metrics.tolerance,
                            rejection: accepted ? null : (!metrics.validArea ? 'area' : (stepSegments < 3 ? 'segments' : 'bounds')) });
                        if (accepted) {
                            currentProgress.remove();
                            currentProgress = stepSub;
                            madeProgress = true;
                        } else {
                            stepSub.remove();
                        }
                    } else {
                        csgTraceOperation(tracePass, 'subtract.step', { success: false, accepted: false,
                            solidBefore: progressBefore, holeBefore, result: null, rejection: 'null-result' });
                    }
                } catch (e) {
                    csgTraceOperation(tracePass, 'subtract.step', { success: false, accepted: false,
                        solidBefore: csgGeometrySnapshot(currentProgress), holeBefore: csgGeometrySnapshot(singleHole),
                        error: String(e?.stack || e), rejection: 'caught-error' });
                    report.failedBooleans.push({ operation: 'subtract.step', error: String(e?.message || e) });
                }
            }
            // Ultimo recurso: si Paper no produjo una resta valida, recomponer
            // solido + cutters como compuesto par-impar. Es geometria real,
            // no un parche visual: los cutters se recortan contra el solido.
            if (!finalSubtracted) {
                const composite = buildEvenOddComposite(pristineBase, intersectingHoles);
                if (composite) {
                    currentProgress.remove();
                    finalSubtracted = composite;
                    csgTraceOperation(tracePass, 'subtract.evenodd-fallback', {
                        accepted: true,
                        solid: csgItemSnapshot(solid),
                        contourCount: composite.children?.length || 0
                    });
                } else if (madeProgress) {
                    finalSubtracted = evenOddResult(currentProgress);
                }
            }
            if (!finalSubtracted) currentProgress.remove();
        }

        csgTraceOperation(tracePass, 'solid-pass', { solid: csgItemSnapshot(solid), pristine: csgGeometrySnapshot(pristineBase),
            holeCount: intersectingHoles.length, final: csgGeometrySnapshot(finalSubtracted), accepted: !!finalSubtracted,
            rejection: finalSubtracted ? null : 'no-valid-subtract-result' });
        if (finalSubtracted) {
            if (solid.data.nodeEditActive === true) {
                // Node editing works on the canonical positive geometry. Do
                // not replace it with the temporary cut result until the edit
                // session ends; otherwise the next node gesture would edit
                // the hole boundary instead of the solid.
                finalSubtracted.remove();
                solid.data.csgMaterialized = false;
                solid.visible = true;
            } else {
                const installed = installOwnerGeometry(solid, finalSubtracted, false);
                if (installed !== solid) {
                    solid = installed;
                    subItems[j] = installed;
                }
                solid.data.csgMaterialized = true;
                solid.visible = true;
                // Autoridad final de render: un solido con CSG materializado y
                // multi-contorno SIEMPRE es par-impar. Si cualquier ruta lo dejo
                // en 'nonzero', Paper rellena todos los contornos del mismo
                // sentido y el escudo se ve macizo aunque el corte exista.
                if ((solid.children?.length || 0) > 1 || solid.fillRule !== 'evenodd') {
                    solid.fillRule = 'evenodd';
                    solid.data = { ...(solid.data || {}), fillRule: 'evenodd' };
                }
                // installGeometryInOwner works on a detached clone so the
                // boolean result is never accidentally removed twice.
                finalSubtracted.remove?.();
            }
        } else {
            solid.data.csgMaterialized = false;
        }
        pristineBase.remove();
        intersectingHoles.forEach(h => { try { h.remove(); } catch(e) {} });
    }

    if (typeof paper !== 'undefined' && paper.view) {
        paper.view.update();
    }
    traceReason = 'completed';
    } finally {
        report.rejectedPairs = Math.max(0, report.candidatePairs - report.acceptedPairs);
        report.acceptedHoleKeys = [...acceptedHoleKeys];
        report.acceptedHoleCount = acceptedHoleKeys.size;
        report.evaluatedHoleKeys = [...evaluatedHoleKeys];
        report.unresolvedHoles = Math.max(0, report.holeOwnerCount - report.acceptedHoleCount);
        report.status = traceReason || report.status;
        report.completed = traceReason === 'completed' || report.status === 'no-subtractive-items' || report.status === 'no-eligible-layer-items';
        if (typeof window !== 'undefined') window.EKKO_CSG_LAST_REPORT = report;
        csgTraceFinish(tracePass, layer, tracedItems, traceReason);
        activeCSGTracePass = previousTracePass;
    }
    return report;
}

function isAncestorOf(potentialAncestor, node) {
    let curr = node && node.parent;
    const visited = new Set();
    while (curr && !visited.has(curr)) {
        if (curr === potentialAncestor) return true;
        visited.add(curr);
        curr = curr.parent;
    }
    return false;
}

function getRootNode(node) {
    let curr = node;
    const visited = new Set();
    while (curr && curr.parent && !visited.has(curr)) {
        visited.add(curr);
        curr = curr.parent;
    }
    return curr;
}

/**
 * DESCOMPOSICIÓN INTEGRAL POR JERARQUÍA DE CONTENCIÓN Y CAPAS
 */
export function decomposeByContainmentHierarchy(rootTarget, isClipped = false) {
    if (!rootTarget || rootTarget.data?.locked || rootTarget.data?.mockup || rootTarget.data?.isMask) {
        return null;
    }
    // Una pieza ya descompuesta es atomica: re-descomponer es no-op por
    // contrato. Defensa en profundidad para llamadas directas al kernel que
    // no pasen por el dispatcher (que ya filtra por decomposedLayer).
    // EXCEPCION MEDIDA (queja del dueño 2026-11-14): el keeper de una
    // booleana hecha SOBRE piezas ya descompuestas HEREDA decomposedLayer
    // del operando del que nacio. El gate de capacidades deja pasar esas
    // piezas por booleanResult, pero este freno las mataba y el boton
    // "Descomponer" quedaba mudo: varias pruebas + uniones + descomponer
    // no hacia NADA. El booleanResult es de la pieza NUEVA: siempre se
    // puede volver a abrir (mismo criterio del gate en capabilities.js). */
    if (rootTarget.data?.decomposedLayer === true && rootTarget.data?.booleanResult !== true) {
        return null;
    }

    const targetLayer = rootTarget.layer || paper.project.activeLayer;
    docOrderCounter = 0;
    const shouldClip = isClipped || (typeof window !== 'undefined' && typeof window.clipItem === 'function' && !window.infiniteCanvasMode && !!window.clipMask);
    const containmentScope = rootTarget.data?.containmentScope ||
        `scope_${++decompositionScopeCounter}`;

    // Flatten source children into root-local coordinates.  The new public
    // owners receive the same world transform as the removed root.
    const rootMatrix = rootTarget.matrix?.clone?.() || new paper.Matrix();
    const inverseRoot = rootMatrix.inverted ? rootMatrix.inverted() : new paper.Matrix();
    const atomicPaths = flattenToAtomicPaths(rootTarget, inverseRoot);
    // Open/stroke-only paths are cut lines, not boolean areas. Keep them in
    // the same document-order stream, but exclude them from the containment
    // tree used for solids and real holes.
    const cutPaths = atomicPaths.filter(isCutLinePath);
    const closedPaths = atomicPaths.filter(path => !isCutLinePath(path));
    const rootWorld = rootTarget.globalMatrix?.clone?.() || rootMatrix.clone();
    const layerWorld = targetLayer?.globalMatrix?.clone?.() || new paper.Matrix();
    const ownerMatrix = layerWorld.inverted ? layerWorld.inverted().concatenate(rootWorld) : rootWorld;

    // REGLA DEL CLIENTE: una herramienta NUNCA cambia el tamano, la rotacion ni
    // la posicion de lo que el usuario dejo. Descomponer divide la geometria,
    // no la transforma. Se mide la silueta antes de crear las piezas para poder
    // abortar si el reparto movio o agrando algo.
    //
    // La silueta comparable es la del DISEÑO que se va a repartir: la union de
    // los contornos aplanados (masas + lineas de corte) en coordenadas de
    // mundo. NO rootTarget.bounds: el bounds del grupo incluye los recortes
    // invisibles del propio SVG (un clipMask de fondo puede ser mas grande que
    // el arte), y contra ese envelope inflado el reparto real siempre "encoge"
    // y el guard cancelaba Descomponer con wrappers vacios de basura. Probado:
    // import con <circle>+<path> y fondo clipMask daba scaleX 0.925 / scaleY
    // 0.70 = exactamente arte/fondo, no una deformacion real.
    const silhouetteBefore = (() => {
        try {
            if (!atomicPaths || atomicPaths.length === 0) return rootTarget.bounds?.clone?.() || null;
            const env = atomicPaths.reduce((acc, p) => {
                const b = p.bounds;
                if (!b) return acc;
                return acc ? acc.unite(b) : b.clone();
            }, null);
            return env ? env.transform(ownerMatrix) : (rootTarget.bounds?.clone?.() || null);
        } catch (_) { return null; }
    })();
    if (!atomicPaths || atomicPaths.length === 0) {
        return null;
    }

    if (cutPaths.length === atomicPaths.length) {
        const delivered = [];
        cutPaths.forEach(path => {
            const line = createCutLineOwner(path, ownerMatrix, rootTarget, containmentScope);
            if (!line) return;
            let finalItem = line;
            if (shouldClip && typeof window !== 'undefined' && typeof window.clipItem === 'function') {
                finalItem = window.clipItem(line) || line;
            }
            if (targetLayer) {
                targetLayer.addChild(finalItem);
                if (window.currentMockup) finalItem.insertBelow(window.currentMockup);
            }
            if (finalItem !== line) {
                finalItem.data = {
                    ...(finalItem.data || {}),
                    role: 'mockup-containment',
                    clipGroup: true,
                    publicOwnerId: line.id || line.data?.containmentKey,
                    isCutLine: undefined,
                    isHole: undefined,
                    geomBase: undefined
                };
                line.data = { ...(line.data || {}), publicOwner: true, ownerId: line.id };
            }
            delivered.push(getPublicOwner(finalItem) || line);
            path.remove();
        });
        rootTarget.remove();
        return { handled: true, simple: true, cutLines: true, items: delivered };
    }

    if (closedPaths.length === 1 && cutPaths.length === 0) {
        const single = closedPaths[0];
        const compound = new paper.CompoundPath({ insert: false });
        compound.addChild(single.clone({ insert: false }));
        single.remove();

        const geomBase = compound.clone({ insert: false });
        geomBase.applyMatrix = false;
        geomBase.matrix = new paper.Matrix();
        compound.applyMatrix = false;
        compound.matrix = ownerMatrix.clone();

        const singleIsHole = typeof single.data?.originalIsHole === "boolean"
            ? single.data.originalIsHole
            : !!rootTarget.data?.isHole;
        // The decomposed owner is a new public object, but it must carry the
        // source topology/identity contract.  In particular, resetting the
        // CompoundPath fill rule to Paper's default makes a real hole (and
        // internal glyph holes) behave as a solid after ungroup.
        compound.fillRule = single.data?.originalFillRule || rootTarget.data?.originalFillRule || "evenodd";
        compound.data = {
            ...(rootTarget.data || {}),
            locked: false,
            label: (rootTarget.data && rootTarget.data.label) ? rootTarget.data.label : "Capa Independiente",
            semanticKind: singleIsHole ? VECTOR_KIND.HOLE : VECTOR_KIND.SOLID,
            isHole: singleIsHole,
            isSolidShape: !singleIsHole,
            // Toda pieza cerrada es receptora de Fusion (igual que un vector
            // trazado, importado o convertido a texto). Antes solo los huecos
            // lo eran y fusionar imagen+solido descompuesto se rechazaba en
            // silencio aunque el boton se mostraba.
            isFusionReceptor: true,
            fillRule: single.data?.originalFillRule || rootTarget.data?.originalFillRule || "evenodd",
            originalFillRule: single.data?.originalFillRule || rootTarget.data?.originalFillRule || "evenodd",
            originalIsHole: typeof single.data?.originalIsHole === "boolean" ? single.data.originalIsHole : undefined,
            contourRole: single.data?.contourRole || (singleIsHole ? "hole" : "outer"),
            sourceContourIndex: single.data?.sourceContourIndex ?? null,
            source: single.data?.source || rootTarget.data?.source,
            userImported: single.data?.userImported ?? rootTarget.data?.userImported,
            geomBase: geomBase,
            layerDepth: 0,
            containmentId: 0,
            containmentScope,
            containmentKey: `${containmentScope}:0`,
            ownerContainmentKey: `${containmentScope}:0`,
            decomposedLayer: true
        };

        if (singleIsHole) {
            compound.data.originalFillColor = single.data?.originalFillColor?.clone?.() || rootTarget.data?.originalFillColor?.clone?.() || null;
            compound.data.originalStrokeColor = single.data?.originalStrokeColor?.clone?.() || rootTarget.data?.originalStrokeColor?.clone?.() || null;
            compound.data.originalStrokeWidth = single.data?.originalStrokeWidth || rootTarget.data?.originalStrokeWidth || 0;
            applyHoleVisualStyle(compound);
        } else {
            compound.fillColor = rootTarget.fillColor || single.fillColor || new paper.Color('#111827');
            compound.strokeColor = rootTarget.strokeColor || single.strokeColor || null;
            compound.strokeWidth = rootTarget.strokeWidth || single.strokeWidth || 0;
        }

        let finalItem = compound;
        if (shouldClip && typeof window !== 'undefined' && typeof window.clipItem === 'function') {
            finalItem = window.clipItem(compound);
        }

        if (targetLayer) {
            targetLayer.addChild(finalItem);
            if (window.currentMockup) {
                finalItem.insertBelow(window.currentMockup);
            }
        }
        rootTarget.remove();
        return { handled: true, simple: true, items: [finalItem] };
    }

    const { nodes } = buildContainmentTree(closedPaths);

    const sortedByDepth = [...nodes].sort((a, b) => a.depth - b.depth);
    sortedByDepth.forEach(node => {
        node.isHole = resolveItemSemantics(node, rootTarget);
        // La verdad del contorno ya esta resuelta. Dejarla escrita evita que la
        // pieza final herede un originalIsHole contradictorio del compuesto
        // padre, que es lo que hacia que un hueco real saliera como solido.
        if (node.path?.data) node.path.data.originalIsHole = node.isHole;
    });

    // Identidad única para esta descomposición. containmentId solo no es
    // suficiente porque distintos SVG pueden reutilizar el mismo índice.
    function nearestSolidOwner(node) {
        if (!node?.isHole) return node;
        let parent = node.parent;
        while (parent && parent.isHole) parent = parent.parent;
        return parent || null;
    }
    nodes.forEach(node => {
        const owner = nearestSolidOwner(node);
        node.containmentScope = containmentScope;
        node.containmentKey = `${containmentScope}:${node.id}`;
        node.ownerContainmentKey = owner
            ? `${containmentScope}:${owner.id}`
            : null;
    });

nodes.sort((a, b) => {
  const rootA = getRootNode(a);
  const rootB = getRootNode(b);
  if (rootA !== rootB) {
    // ✅ REGLA ABSOLUTA: El orden de apilamiento viene del docOrder original.
    // Los objetos que aparecían primero en el SVG quedan atrás (abajo en Z).
    return a.docOrder - b.docOrder;
  }
  // Dentro de la misma jerarquía: ancestros primero (para que los contenedores
  // se inserten antes que sus contenidos y queden atrás en Z).
  if (isAncestorOf(a, b)) return -1;
  if (isAncestorOf(b, a)) return 1;
  // Mismo nivel: orden por docOrder original
  return a.docOrder - b.docOrder;
});

    const resultingItems = [];

    nodes.forEach((node) => {
        const isHole = node.isHole;
        const compoundItem = new paper.CompoundPath({ insert: false });
        // flattenToAtomicPaths bakes the complete source-to-project matrix
        // into path segments.  Keep the new owner identity-free (identity
        // matrix), while explicitly retaining even-odd topology.
        const pathClone = node.path.clone({ insert: false });
        pathClone.applyMatrix = false;
        compoundItem.addChild(pathClone);
        compoundItem.fillRule = node.path.data?.originalFillRule || rootTarget.data?.originalFillRule || "evenodd";

        const geomBase = new paper.CompoundPath({ insert: false });
        geomBase.applyMatrix = false;
        const baseClone = node.path.clone({ insert: false });
        baseClone.applyMatrix = false;
        geomBase.addChild(baseClone);
        geomBase.matrix = new paper.Matrix();
        geomBase.fillRule = node.path.data?.originalFillRule || rootTarget.data?.originalFillRule || "evenodd";
        compoundItem.applyMatrix = false;
        compoundItem.matrix = ownerMatrix.clone();

        compoundItem.data = {
            locked: false,
            label: isHole ? `Calado Activo (Nivel ${node.depth})` : `Masa Sólida (Nivel ${node.depth})`,
            semanticKind: isHole ? VECTOR_KIND.HOLE : VECTOR_KIND.SOLID,
            isHole: isHole,
            isSolidShape: !isHole,
            // Toda pieza cerrada es receptora de Fusion (ver rama de un solo
            // contorno: mismo contrato para solidos y huecos reales).
            isFusionReceptor: true,
            fillRule: node.path.data?.originalFillRule || rootTarget.data?.originalFillRule || "evenodd",
            originalFillRule: node.path.data?.originalFillRule || rootTarget.data?.originalFillRule || "evenodd",
            preserveCompoundTopology: true,
            contourIndex: node.id,
            sourceContourIndex: node.path.data?.sourceContourIndex ?? node.id,
            contourDepth: node.depth,
            contourRole: isHole ? "hole" : "outer",
            originalIsHole: typeof node.path.data?.originalIsHole === "boolean" ? node.path.data.originalIsHole : isHole,
            source: node.path.data?.source || rootTarget.data?.source,
            userImported: node.path.data?.userImported ?? rootTarget.data?.userImported,
            docOrder: node.path.data?.docOrder ?? node.id,
            // A decomposed path is a new public owner; never inherit a
            // text-vector/fusion id that would alias the removed wrapper.
            fusionId: null,
            geomBase: geomBase,
            layerDepth: node.depth,
            containmentId: node.id,
            containmentScope: node.containmentScope,
            containmentKey: node.containmentKey,
            ownerContainmentKey: node.ownerContainmentKey,
            decomposedLayer: true
        };

        if (isHole) {
            compoundItem.data.originalFillColor = node.path.data?.originalFillColor?.clone?.() || null;
            compoundItem.data.originalStrokeColor = node.path.data?.originalStrokeColor?.clone?.() || null;
            compoundItem.data.originalStrokeWidth = node.path.data?.originalStrokeWidth || 0;
            applyHoleVisualStyle(compoundItem);
        } else {
            compoundItem.fillColor = node.path.data?.originalFillColor || rootTarget.fillColor || new paper.Color('#111827');
            compoundItem.strokeColor = node.path.data?.originalStrokeColor || rootTarget.strokeColor || null;
            compoundItem.strokeWidth = node.path.data?.originalStrokeWidth || rootTarget.strokeWidth || 0;
        }

        resultingItems.push(compoundItem);
        node.path.remove();
    });

    // Reinsert cut lines into the same source-order stream as the solid and
    // hole owners. They remain visible/selectable but never enter CSG.
    cutPaths.forEach(path => {
        const line = createCutLineOwner(path, ownerMatrix, rootTarget, containmentScope);
        if (line) {
            resultingItems.push(line);
            path.remove();
        }
    });
    resultingItems.sort((a, b) => (a.data?.docOrder ?? 0) - (b.data?.docOrder ?? 0));

    const finalDeliveredItems = [];
    resultingItems.forEach(item => {
        let finalItem = item;
        if (shouldClip && typeof window !== 'undefined' && typeof window.clipItem === 'function') {
            finalItem = window.clipItem(item);
        }
        if (targetLayer) {
            targetLayer.addChild(finalItem);
            if (window.currentMockup) {
                finalItem.insertBelow(window.currentMockup);
            }
        }
        
        // CORRECCIÓN FORENSE: Sanitizar si es un wrapper abstracto (clipGroup) para evitar marcarlo como isHole corrupto (v36.3)
        if (finalItem !== item) {
            if (!finalItem.data) finalItem.data = {};
            const ownerId = item.id || item.data?.ownerId || item.data?.containmentKey;
            finalItem.data = { ...finalItem.data, role: "mockup-containment", clipGroup: true,
                publicOwnerId: ownerId, isHole: undefined, geomBase: undefined };
            item.data = { ...(item.data || {}), publicOwner: true, ownerId };
        }

        // Return/commit only the public owner. The containment wrapper remains
        // a clipping implementation detail and is never public selection.
        finalDeliveredItems.push(getPublicOwner(finalItem) || item);
    });

    // Verificacion de la silueta antes de destruir el original. Si la union de
    // las piezas no reproduce el envelope del objeto descompuesto, la
    // herramienta no se aplica: es preferible no descomponer a cambiar el
    // tamano de lo que el cliente dejo.
    if (silhouetteBefore) {
        const envelope = (() => {
            try {
                return finalDeliveredItems.length
                    ? finalDeliveredItems.reduce((acc, item) => (acc ? acc.unite(item.bounds) : item.bounds.clone()), null)
                    : null;
            } catch (_) { return null; }
        })();
        if (envelope) {
            const scaleX = envelope.width / Math.max(1e-9, silhouetteBefore.width);
            const scaleY = envelope.height / Math.max(1e-9, silhouetteBefore.height);
            const driftX = Math.abs(envelope.x - silhouetteBefore.x);
            const driftY = Math.abs(envelope.y - silhouetteBefore.y);
            try { window.__ekkoSilhouetteCheck = { scaleX, scaleY, driftX, driftY, n: finalDeliveredItems.length }; } catch (_) {}
            const ok = Math.abs(scaleX - 1) <= 0.01 && Math.abs(scaleY - 1) <= 0.01 &&
                driftX <= 1 && driftY <= 1;
            if (!ok) {
                // Revertir: se borran las piezas y el original sigue en su sitio.
                finalDeliveredItems.forEach(item => { try { item.remove(); } catch (_) {} });
                window.EKKO_DIAG?.logEvent?.("decompose.silhouette-rejected", {
                    scaleX, scaleY, driftX, driftY
                });
                console.warn("[EKKO DESCOMPONER] Se cancelo: la silueta habria cambiado", { scaleX, scaleY, driftX, driftY });
                return null;
            }
        }
    }

    /* Si el original vivia DENTRO de un wrapper de contencion y se quedo
       vacio (solo mascaras, sin piezas de diseño), el wrapper queda como un
       grupo huerfano en la escena: se ve como una pieza fantasma, se puede
       seleccionar y confunde ("descomponer me dejó basura"). Medido 2026-11-14
       con uniones encadenadas: cada re-descomposicion dejaba un wrapper
       solo-mascara. Se retira cuando ya no contiene nada publico. */
    try {
        const viejoPadre = rootTarget.parent || null;
        rootTarget.remove();
        if (viejoPadre && viejoPadre.data?.clipGroup && viejoPadre.parent) {
            const quedaPublico = (viejoPadre.children || []).some(c =>
                c.data && !(c.data.isMask || c.data.wasClipMask));
            if (!quedaPublico) {
                try { viejoPadre.remove(); } catch (_) {}
            }
        }
    } catch (_) {
        try { rootTarget.remove(); } catch (_) {}
    }

    if (targetLayer) {
        // Orden Z del dueño: apilar cada jerarquía del contorno externo hacia
        // adentro (masa sólida abajo, calado arriba). El stream fuente de
        // muchas fuentes lista los contadores ANTES del contorno externo y
        // los dejaba enterrados bajo su masa.
        try { window.EKKO_restackOrdenBooleano?.(finalDeliveredItems); } catch (_) {}
        recalculateDynamicSubtractions(targetLayer);
    }

    return { handled: true, simple: false, items: finalDeliveredItems };
}

export function geometricUngroupCompound(item) {
    return decomposeByContainmentHierarchy(item);
}

export function geometricUngroupOneLevel(group) {
    return decomposeByContainmentHierarchy(group);
}

if (typeof window !== 'undefined') {
    // Query/explicit opt-in creates the public collector immediately; normal
    // studio loads leave no trace object and execute the original route.
    csgTraceForCurrentPass();
    window.recalculateDynamicSubtractions = recalculateDynamicSubtractions;
    window.decomposeByContainmentHierarchy = decomposeByContainmentHierarchy;
    window.geometricUngroupCompound = decomposeByContainmentHierarchy;
    window.geometricUngroupOneLevel = decomposeByContainmentHierarchy;
    window.getGlobalUnsubtractedPath = getGlobalUnsubtractedPath;
    window.isContainedIn = isContainedIn;
    window.EKKO_INSTALL_OWNER_GEOMETRY = installOwnerGeometry;
}


