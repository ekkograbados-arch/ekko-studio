import { isMockupOrMask, isContainmentWrapper, getPublicOwner, getPublicOwners } from "./designGeometry.js";
/* =========================================================================
Módulo: ASSETS/js/modules/canvas-pro/contextualMenu.js (PRO Contextual Engine v10.3 - Saneado y Unificado)
Ruta en repositorio: ASSETS/js/modules/canvas-pro/contextualMenu.js
Descripción:
Gestor unificado del menú contextual, tipografías dinámicas, transformaciones
y barra de acciones para EKKO Studio.
Asegura la preservación absoluta de las funciones de apilamiento Z (estilo grabado),
alineación estilo editor, conversión de texto a curvas, soldadura y despiece.
Saneado conforme a la Ley del Efecto Rebote para desactivar dobles bindings en español
y unificar IDs interactivos en inglés (convención del panel).
========================================================================= */

import { toggleBold, toggleItalic, toggleUnderline, transformCase, weldText, applyTextCurve, applyTextSpacing, applyObjectSpacing, loadDynamicFonts, textFontSize, isTextOwner } from "./textToolbar.js";
import { scaleImage, bringImageForward, sendImageBackward, bringImageToFront, sendImageToBack } from "./imageToolbar.js";
import { enterNodeEditMode, exitNodeEditMode } from "./nodeEditor.js";
import { dispatchUngroup, dispatchVectorDecomposition, canDecomposeVector } from "./ungroupRoutes.js";

// Helper de recálculo dinámico de sustracciones booleanas CSG
function safeRecalculateSubtractions() {
    if (typeof window !== 'undefined' && typeof window.recalculateDynamicSubtractions === 'function') {
        window.recalculateDynamicSubtractions();
    }
}

// Helper universal de resolución de contenido dentro o fuera de clipGroup


// --- DETECTORES DE CLASE NATIVOS DE PAPER.JS ---
function isPath(item) {
    if (!item) return false;
    return item.className === 'Path' || (typeof paper !== 'undefined' && paper.Path && item instanceof paper.Path);
}

function isCompoundPath(item) {
    if (!item) return false;
    return item.className === 'CompoundPath' || (typeof paper !== 'undefined' && paper.CompoundPath && item instanceof paper.CompoundPath);
}

function isGroup(item) {
    if (!item) return false;
    return item.className === 'Group' || (typeof paper !== 'undefined' && paper.Group && item instanceof paper.Group);
}

function isRaster(item) {
    if (!item) return false;
    return item.className === 'Raster' || (typeof paper !== 'undefined' && paper.Raster && item instanceof paper.Raster);
}

function isPointText(item) {
    if (!item) return false;
    return item.className === 'PointText' || (typeof paper !== 'undefined' && paper.PointText && item instanceof paper.PointText);
}

function isSymbolItem(item) {
    if (!item) return false;
    return item.className === 'SymbolItem' || item.className === 'PlacedSymbol' ||
        (typeof paper !== 'undefined' && (
            (paper.SymbolItem && item instanceof paper.SymbolItem) ||
            (paper.PlacedSymbol && item instanceof paper.PlacedSymbol)
        ));
}

function isShape(item) {
    if (!item) return false;
    return item.className === 'Shape' || (typeof paper !== 'undefined' && paper.Shape && item instanceof paper.Shape);
}

function isMockupOrProductElement(item) {
    const owner = getPublicOwner(item);
    return !owner || isMockupOrMask(owner) || isContainmentWrapper(owner) ||
        owner === window.currentMockup || owner === window.clipMask;
}

// Sincronización recursiva profunda de geomBase ante desplazamientos
function syncGeomBaseDeep(item, delta) {
    if (!item || !delta || (delta.x === 0 && delta.y === 0)) return;
    if (typeof window.syncGeomBaseDeep === 'function') {
        window.syncGeomBaseDeep(item, delta);
        return;
    }
    const visited = new Set();
    const recurse = (it) => {
        if (!it || visited.has(it.id)) return;
        visited.add(it.id);
        if (it.data && it.data.geomBase) {
            it.data.geomBase.position = it.data.geomBase.position.add(delta);
        }
        if (it.children) {
            it.children.forEach(recurse);
        }
    };
    recurse(item);
}

/**
 * Duplica un solo objeto de diseño de manera independiente (coherencia de matrices)
 * @param {paper.Item} targetItem El elemento original a duplicar
 * @param {paper.Point} offset Vector de desfase acumulativo (apilado)
 * @returns {paper.Item|null} El nuevo objeto duplicado e independiente
 */
export function duplicateSingleItem(targetItem, offset = new paper.Point(20, 20)) {
    if (!targetItem || isMockupOrProductElement(targetItem)) return null;
    if (targetItem.data && targetItem.data.locked) return null;

    // Clonación del objeto completo en el nodo raíz para conservar máscaras y transformaciones concéntricas
    let duplicatedObject = null;
    if (targetItem.data && targetItem.data.clipGroup) {
        const content = getPublicOwner(targetItem);
        if (!content) return null;
        const contentClone = content.clone();
        contentClone.position = contentClone.position.add(offset);
        contentClone.data = { ...(contentClone.data || {}), locked: false };
        duplicatedObject = window.clipItem(contentClone);
    } else {
        const clone = targetItem.clone();
        clone.position = clone.position.add(offset);
        clone.data = { ...(clone.data || {}), locked: false };
        duplicatedObject = clone;
    }

    const designLayer = (paper.project.layers && paper.project.layers.find(l => l.name === "designLayer")) || paper.project.activeLayer;
    if (designLayer) designLayer.addChild(duplicatedObject);

    // Orden Z primero, sobre el objeto suelto. Envolverlo despues: el wrapper
    // de contencion ya se inserta bajo el mockup por su cuenta, y mover el
    // owner DESPUES de envolverlo lo extraeria del wrapper.
    if (duplicatedObject) {
        if (targetItem.nextSibling) {
            duplicatedObject.insertAbove(targetItem);
        } else if (window.currentMockup) {
            duplicatedObject.insertBelow(window.currentMockup);
        } else {
            duplicatedObject.bringToFront();
        }
    }

    // Todo objeto publico recien generado debe quedar dentro del mockup. Un
    // duplicado es contenido de diseno, no un elemento suelto del lienzo: si
    // se escapa, el cliente puede moverlo fuera del producto y el recorte
    // automatico deja de aplicarse. ensureContainedDesignItem nunca consulta
    // infiniteCanvasMode, y sin mockup no hace nada.
    if (duplicatedObject) {
        try { window.ensureContainedDesignItem?.(duplicatedObject); } catch (_) {}
    }
    return duplicatedObject;
}

/**
 * Duplica la selección activa de Studio (simple o múltiple) unificando atajos y DOM.
 * @returns {paper.Item[]} Lista de nuevos clones creados
 */
export function duplicateSelectedItem() {
    if (window.nodeEditMode && typeof window.exitNodeEditMode === 'function') {
        const activeTarget = window.nodeEditTarget || window.selectedItem;
        window.exitNodeEditMode(true); // Salir forzadamente antes de duplicar el objeto completo
        window.commitSelection?.(activeTarget, window.selectedItems);
    }
    const itemsToDuplicate = (window.selectedItems && window.selectedItems.length > 0)
        ? [...window.selectedItems]
        : (window.selectedItem ? [window.selectedItem] : []);

    if (itemsToDuplicate.length === 0) return [];
    if (typeof window.saveHistory === 'function') window.saveHistory();

    const duplicatedList = [];
    const offset = new paper.Point(20, 20);
    itemsToDuplicate.forEach(item => {
        const clone = duplicateSingleItem(item, offset);
        if (clone && typeof window.EKKO_FUSION_CONTROLLER?.rekeyFusionClone === 'function') {
            window.EKKO_FUSION_CONTROLLER.rekeyFusionClone(clone);
        }
        if (clone) duplicatedList.push(clone);
    });

    if (duplicatedList.length > 0) {
        if (typeof window.deselectItem === 'function') window.deselectItem();
        window.commitSelection?.(duplicatedList[duplicatedList.length - 1], duplicatedList);
        duplicatedList.forEach(cl => { cl.selected = true; });

        // Sincronizar recálculo CSG dinámico sobre las nuevas capas
        safeRecalculateSubtractions();

        if (typeof window.updateSelectionBox === 'function') {
            window.updateSelectionBox(window.selectedItem);
        }
        if (typeof updateContextualMenu === 'function') {
            updateContextualMenu(window.selectedItem);
        }
    }

    paper.view.update();
    return duplicatedList;
}

window.duplicateSelectedItem = duplicateSelectedItem;

export function duplicateImage(item) {
    return duplicateSelectedItem();
}

export function deleteImage(item) {
    if (window.nodeEditMode && typeof window.exitNodeEditMode === 'function') {
        const targetObj = window.nodeEditTarget || item || window.selectedItem;
        window.exitNodeEditMode(true);
        item = targetObj;
    }
    const itemsToDelete = (window.selectedItems && window.selectedItems.length > 0)
        ? [...window.selectedItems]
        : (item ? [item] : (window.selectedItem ? [window.selectedItem] : []));

    if (itemsToDelete.length === 0) return;
    if (typeof window.saveHistory === 'function') window.saveHistory();

    itemsToDelete.forEach(it => {
        if (it && !it.data?.locked) {
            if (typeof window.EKKO_FUSION_CONTROLLER?.removeFusionForItem === 'function') {
                window.EKKO_FUSION_CONTROLLER.removeFusionForItem(it);
            }
            it.remove();
        }
    });

    if (typeof window.deselectItem === 'function') {
        window.deselectItem();
    }

    safeRecalculateSubtractions();
    paper.view.update();
}

// Variables de estado del menú contextual
window.originalFontBackup = null;
let fontsCache = [];
let toolbarDragged = false;
let lastSelectedItem = null;
let transientToolbar = null;

// Estilos CSS para el menú de fuentes
const dropdownStylesId = 'ekko-custom-dropdown-styles';
if (typeof document !== 'undefined' && !document.getElementById(dropdownStylesId)) {
    const styleEl = document.createElement('style');
    styleEl.id = dropdownStylesId;
    /* LA BARRA EMERGENTE QUEDA SIEMPRE POR ENCIMA DE TODO. El editor de texto
       flotante usaba z-index 10000000 "por encima de la barra": al editar un
       texto cerca del borde superior, el textarea tapaba los campos de la
       barra (fuente, tamano...) y la barra perdia clicks. El cliente pidio
       que la barra JAMAS quede debajo de nada: 20000000 gana a cualquier
       capa de la app. El textarea bajo a 9000 (textEditor.js). */
    styleEl.textContent = `\n#contextual-toolbar { position: absolute; z-index: 20000000 !important; }\nbody.ekko-context-open #contextual-toolbar#contextual-toolbar.is-context-transient { position: fixed !important; display: flex !important; z-index: 2147483000 !important; flex-wrap: nowrap !important; width: max-content !important; max-width: calc(100vw - 12px) !important; overflow-x: auto !important; overflow-y: hidden !important; scrollbar-width: none; }\nbody.ekko-context-open #contextual-toolbar#contextual-toolbar.is-context-transient::-webkit-scrollbar { display: none; }\nbody.ekko-context-open #contextual-toolbar#contextual-toolbar.is-context-transient > .toolbar-group:not(.hidden):not(.ekko-fb-vacia) { display: flex !important; flex-direction: row !important; flex-wrap: nowrap !important; align-items: center !important; gap: 4px !important; }\nbody.ekko-context-open #contextual-toolbar#contextual-toolbar.is-context-transient > .toolbar-group:not(.hidden):not(.ekko-fb-vacia) > * { flex: 0 0 auto !important; }\n.font-dropdown-item { padding: 8px 12px; cursor: pointer; display: flex; flex-direction: column; gap: 2px; border-bottom: 1px solid #f1f5f9; }\n.font-dropdown-item:hover { background: #f0f9ff; }\n.font-name-label { font-size: 11px; color: #64748b; font-weight: 600; }\n.hidden { display: none !important; }\n`;
    document.head.appendChild(styleEl);
}

function injectFontFaces(fonts) {
    let styleEl = document.getElementById('ekko-dynamic-font-faces');
    if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = 'ekko-dynamic-font-faces';
        document.head.appendChild(styleEl);
    }
    let css = "";
    fonts.forEach(font => {
        const fontPath = `/ASSETS/fonts/${encodeURIComponent(font.file)}`;
        const extension = String(font.file || "").split(".").pop().toLowerCase();
        const format = extension === "ttf"
            ? "truetype"
            : extension === "otf"
                ? "opentype"
                : extension === "woff"
                    ? "woff"
                    : extension === "woff2"
                        ? "woff2"
                        : "opentype";
        css += `@font-face { font-family: "${font.family}"; src: url("${fontPath}") format("${format}"); font-display: swap; }\n`;
    });
    styleEl.textContent = css;
}

/* R34 (LISTA DE FUENTES: "sale una previsualizacion con un texto EKKO
   Studio"): la muestra del desplegable es SIEMPRE el texto del lienzo.
   Antes habia cuatro fallbacks con "EKKO Studio" y el que mas se veia era
   el ultimo: cualquier representacion que no fuera un PointText plano
   (grupo curvado, espaciado o subrayado —justamente el caso del dueño—)
   caia ahi. Se resuelve desde cualquier representacion viva:
   PointText.content, data.textString (curvado/espaciado) o el hijo de
   texto de un grupo subrayado. Sin texto que mostrar: cadena vacia. */
function textoDeRepresentacion(item, visto) {
    if (!item) return null;
    visto = visto || new Set();
    if (visto.has(item)) return null;
    visto.add(item);
    if (isPointText(item)) return item.content || null;
    const d = item.data || {};
    if (typeof d.textString === "string" && d.textString) return d.textString;
    if (item.children) {
        for (const hijo of item.children) {
            if (hijo.data?.isUnderlineLine) continue;
            const t = textoDeRepresentacion(hijo, visto);
            if (t) return t;
        }
    }
    return null;
}

function getSelectedTextString() {
    if (!window.selectedItem) return "";
    const target = window.selectedItem.data?.clipGroup ? getPublicOwner(window.selectedItem) : window.selectedItem;
    if (!target) return "";
    return textoDeRepresentacion(target) || "";
}

function getSelectedFontFamily() {
    if (!window.selectedItem) return "Arial";
    const target = window.selectedItem.data?.clipGroup ? getPublicOwner(window.selectedItem) : window.selectedItem;
    if (!target) return "Arial";
    /* Un grupo curvado o espaciado guarda la fuente en data.*: leer la
       propiedad daba undefined y el desplegable caia en "Arial", que no era la
       fuente que el cliente tinha elegido. */
    if (isPointText(target)) return target.fontFamily || "Arial";
    return target.data?.fontFamily || "Arial";
}

/* R24 ("HAY INCONSISTENCIAS CON LOS TEXTOS"): el trigger del selector mostraba
   el ID interno que trae el canvas ("ekko_malvinassans_regular") en vez del
   nombre de la lista ("MalvinasSans-Regular"). getSelectedFontFamily()
   devuelve la FAMILY (lo que sirve para applyFontFamily) y la lista pinta
   font.name: cada actualización del menú pisaba el nombre elegido con el ID.
   Con este mapeo el trigger muestra SIEMPRE el mismo nombre que la lista. */
function nombreFuenteVisible(family) {
    const f = (fontsCache || []).find(x => x && x.family === family);
    return f ? f.name : family;
}

function renderFontList(fonts, container) {
    if (!container) return;
    container.innerHTML = "";
    const sampleText = getSelectedTextString();
    fonts.forEach(font => {
        const item = document.createElement('div');
        item.className = 'font-dropdown-item';
        item.innerHTML = `\n<span class="font-name-label">${font.name}</span>\n<span style="font-family: '${font.family}', sans-serif; font-size: 16px; color: #111;">${sampleText}</span>\n`;
        
        item.onmouseenter = () => {
            if (window.selectedItem) applyFontFamily(window.selectedItem, font.family);
        };
        item.onmouseleave = () => {
            if (window.selectedItem && window.originalFontBackup) {
                applyFontFamily(window.selectedItem, window.originalFontBackup);
            }
        };
        item.onclick = (e) => {
            e.stopPropagation();
            window.originalFontBackup = font.family;
            if (window.selectedItem) {
                applyFontFamily(window.selectedItem, font.family);
                if (typeof window.saveHistory === 'function') window.saveHistory();
            }
            if (transientToolbar) window.EKKO_CONTEXT_MENU?.cerrar?.();
            else container.classList.add('hidden');
            const triggerText = document.querySelector('.selected-font-trigger span');
            if (triggerText) triggerText.textContent = font.name;
        };
        container.appendChild(item);
    });
}

function applyFontFamily(item, family) {
    const target = item.data?.clipGroup ? getPublicOwner(item) : item;
    if (!target) return;

    /* R31: un grupo subrayado publica al GRUPO (es el owner de la caja de
       seleccion), pero la fuente vive en el PointText de adentro: la linea es
       geometria hermana, no texto. */
    const texto = target.data?.isUnderlinedGroup
        ? (target.children?.find(c =>
            c.className === "PointText" || c.data?.isSpacedGroup === true || c.data?.isCurvedGroup === true) || null)
        : target;
    if (!texto) return;

    if (isPointText(texto)) {
        texto.fontFamily = family;
        /* R31: al cambiar la fuente cambian los bounds y la linea del
           subrayado queda con el ancho viejo: se rehace (en el .then tambien,
           porque los glifos se re-miden cuando la fuente termina de cargar). */
        const repintar = () => { window.EKKO_TEXT_REPAINT_UNDERLINE?.(texto); paper.view.update(); };
        try {
            const ready = document.fonts?.load?.(`16px "${family}"`);
            if (ready?.then) ready.then(repintar).catch(() => {});
        } catch (e) {}
        repintar();
        return;
    }

    /* Texto curvado o espaciado: los glifos estan HORNEADOS como geometria,
       asi que cambiar la propiedad no llega a la pantalla. Hay que reconstruir.

       Antes esta rama no existia: applyFontFamily solo aceptaba PointText, asi
       que cambiar la fuente de un texto curvado no hacia absolutamente nada
       y el desplegable de fuentes seguia mostrando la fuente nueva mientras el
       texto se quedaba con la vieja. */
    if (texto.data?.isCurvedGroup === true || texto.data?.isSpacedGroup === true) {
        texto.data = { ...(texto.data || {}), fontFamily: family };
        window.rebuildEKKOTextOwner?.(texto);
        window.EKKO_TEXT_REPAINT_UNDERLINE?.(texto);
        paper.view.update();
    }
}

async function populateFontDropdowns() {
    let fonts = [];
    try {
        if (typeof loadDynamicFonts === 'function') {
            fonts = await loadDynamicFonts();
        } else {
            const response = await fetch('/api/fonts');
            if (response.ok) {
                fonts = await response.json();
            }
        }
    } catch (err) {
        console.error("Error al cargar tipografías en menú contextual:", err);
    }
    fontsCache = fonts;
    injectFontFaces(fonts);

    const nativeSelect = document.getElementById('ctxFontSelector');
    if (nativeSelect) {
        nativeSelect.style.display = 'none';
        nativeSelect.classList.add('hidden');
    }

    let customDropdown = document.querySelector('.custom-font-dropdown');
    if (customDropdown) {
        const trigger = customDropdown.querySelector('.selected-font-trigger');
        const list = customDropdown.querySelector('.font-dropdown-list');
        if (trigger && list) {
            /* Ronda 13 (dueño 2026-11-11): las tipografías NO se podían
               seleccionar. Medido en runtime: la lista abría (19 ítems) pero
               el lienzo (#workspace) la tapaba — el botón queda adoptado por
               la cinta y la lista abría adentro de un contexto de apilamiento
               por debajo del lienzo. Al abrir se ANEXA a document.body con
               position:fixed en las coordenadas del botón: queda encima de
               todo. Los manejadores sobreviven porque el nodo se MUEVE, no se
               clona (los onclick de los ítems viajan con él). */
            list.style.position = 'fixed';
            list.style.zIndex = '10000';
            const anclar = () => {
                const r = trigger.getBoundingClientRect();
                list.style.left = Math.round(r.left) + 'px';
                list.style.top = Math.round(r.bottom + 2) + 'px';
            };
            trigger.onclick = (e) => {
                e.stopPropagation();
                const isOpen = !list.classList.contains('hidden');
                if (isOpen) {
                    if (list.classList.contains('ekko-ctx-menu')) window.EKKO_CONTEXT_MENU?.cerrar?.();
                    else list.classList.add('hidden');
                } else {
                    window.originalFontBackup = getSelectedFontFamily();
                    renderFontList(fontsCache, list);
                    if (transientToolbar) {
                        const bar = document.getElementById("contextual-toolbar").getBoundingClientRect();
                        window.EKKO_CONTEXT_MENU?.abrirExistenteEn?.(list, bar.left, bar.bottom + 6, { conservarBarra: true });
                        return;
                    }
                    /* Si algún módulo la devolvió a su caja original, vuelve
                       al body antes de mostrarse. */
                    if (list.parentElement !== document.body) document.body.appendChild(list);
                    list.classList.remove('hidden');
                    anclar();
                    /* Que no desborde la ventana: si no entra abajo, abre
                       hacia arriba; si se sale por la derecha, se recorre. */
                    const lr = list.getBoundingClientRect();
                    if (lr.right > window.innerWidth - 4) {
                        list.style.left = Math.max(4, window.innerWidth - lr.width - 4) + 'px';
                    }
                    if (lr.bottom > window.innerHeight - 4) {
                        list.style.top = Math.max(4, r.top - lr.height - 2) + 'px';
                    }
                }
            };
            window.addEventListener('resize', () => {
                if (!list.classList.contains('hidden')) anclar();
            });
            document.addEventListener('click', () => {
                list.classList.add('hidden');
            });
        }
    }
}

function makeToolbarDraggable() {
    const toolbar = document.getElementById('contextual-toolbar');
    if (!toolbar) return;
    let isDraggingToolbar = false;
    let startX = 0, startY = 0;

    toolbar.addEventListener('mouseover', (e) => {
        if (e.target.tagName === 'BUTTON' || e.target.tagName === 'INPUT' || e.target.closest('.custom-font-dropdown')) {
            toolbar.style.cursor = 'default';
        } else {
            toolbar.style.cursor = 'move';
        }
    });

    toolbar.addEventListener('mousedown', (e) => {
        if (transientToolbar) return;
        if (e.target.tagName === 'BUTTON' || e.target.tagName === 'INPUT' || e.target.closest('.custom-font-dropdown')) return;
        isDraggingToolbar = true;
        startX = e.clientX - toolbar.offsetLeft;
        startY = e.clientY - toolbar.offsetTop;
    });

    document.addEventListener('mousemove', (e) => {
        if (!isDraggingToolbar || transientToolbar) return;
        const nextLeft = Math.max(8, Math.min(window.innerWidth - toolbar.offsetWidth - 8, e.clientX - startX));
        const nextTop = Math.max(8, Math.min(window.innerHeight - toolbar.offsetHeight - 8, e.clientY - startY));
        toolbar.style.left = nextLeft + 'px';
        toolbar.style.top = nextTop + 'px';

        // Persistir la posición elegida por el usuario durante la sesión.
        // updateContextualMenu() reutiliza estos valores al seleccionar
        // nuevamente cualquier objeto.
        window.customToolbarLeft = nextLeft;
        window.customToolbarTop = nextTop;
        toolbarDragged = true;
    });

    document.addEventListener('mouseup', () => {
        isDraggingToolbar = false;
    });
}

/**
 * AGRUPAR: Preserva la semántica de capas, calados activos y orden Z.
 */
export function groupSelectedItems() {
    const selected = (window.selectedItems && window.selectedItems.length > 0)
        ? [...window.selectedItems]
        : (window.selectedItem ? [window.selectedItem] : []);
    if (selected.length < 2) return;

    if (typeof window.saveHistory === 'function') window.saveHistory();
    const finalGroup = new paper.Group(selected);
    finalGroup.data = {
        locked: false,
        label: "Grupo",
        isUserGroup: true,
        source: "user-group",
        role: "user-group"
    };

    const designLayer = (paper.project.layers && paper.project.layers.find(l => l.name === 'designLayer')) || paper.project.activeLayer;
    if (designLayer) {
        designLayer.addChild(finalGroup);
        // Orden Z antes de envolver: el wrapper se inserta bajo el mockup por
        // su cuenta, y reposicionar el owner despues lo sacaria de adentro.
        if (window.currentMockup) {
            finalGroup.insertBelow(window.currentMockup);
        }
    }
    // Un grupo es contenido de diseno nuevo: tambien debe quedar contenido.
    try { window.ensureContainedDesignItem?.(finalGroup); } catch (_) {}

    if (typeof window.deselectItem === 'function') window.deselectItem();
    if (typeof window.selectItem === 'function') window.selectItem(finalGroup);
    safeRecalculateSubtractions();
    paper.view.update();
    return finalGroup;
}

/**
 * DESAGRUPAR: canonical dispatcher. Route selection belongs exclusively to
 * ungroupRoutes.js; this compatibility export never performs topology work.
 */
export function ungroupSelectedItem() {
    if (window.nodeEditMode && typeof exitNodeEditMode === "function") {
        exitNodeEditMode(true);
    }
    return dispatchUngroup();
}

function dispatchTextCurve(options = {}) {
    const item = window.selectedItem || window.selectedItems?.[0];
    if (!item) return;

    const explicito = options.radius !== undefined || options.curvature !== undefined ||
        options.hspace !== undefined;
    /* Sin argumentos es el BOTON: alterna el MODO, nunca la geometria.
       - Modo activo para esto -> salir (se conserva la curva tal cual esta).
       - Si no -> entrar (el texto sigue como esta: recto sigue recto).
       Curvar "solo con dar clic" era ilogico: el boton es la puerta, no el arco. */
    if (!explicito) {
        if (window.EKKO_TEXT_BEND?.isMode?.(item)) {
            window.EKKO_TEXT_BEND.exitMode();
            window.updateSelectionBox?.(window.selectedItem || item);
            window.updateContextualMenu?.(window.selectedItem || item);
        } else {
            window.EKKO_TEXT_BEND?.enterMode?.(item);
        }
        if (typeof paper !== "undefined") paper.view?.update?.();
        return;
    }

    /* Con argumentos (slider, radio, numero): aplicar y ENTRAR al modo, para
       que el punto quede disponible para seguir trabajando. */
    const slider = document.querySelector('#ctxTextCurvature input[type=range]');
    const hspace = Number(options.hspace ?? item.data?.hspace ?? 0) || 0;
    const valorSlider = Number(slider?.value ?? 0) || 0;
    const radioDelObjeto = Number(item.data?.radius ?? 0) || 0;

    let radius;
    let curvature;

    if (options.radius !== undefined) {
        radius = Number(options.radius) || 0;
        curvature = Number(options.curvature ?? item.data?.curvature ?? 0) || 0;
    } else if (options.curvature !== undefined) {
        /* El llamador (slider) ya trae el valor: no se lee el slider, que
           podria estar desactualizado si el cliente escribio en la caja de
           texto o movio la rueda. */
        curvature = Number(options.curvature) || 0;
        radius = radioDelObjeto;
    } else if (valorSlider !== 0) {
        radius = radioDelObjeto;
        curvature = valorSlider;
    } else {
        radius = Number(item.data?.radius ?? 0) || 0;
        curvature = Number(options.curvature ?? item.data?.curvature ?? 0) || 0;
    }

    /* EL RADIO HEREDADO NO PISA EL ANGULO ARRASTRADO.
       Antes, si el objeto ya tenia data.radius (curva previa o radio
       escrito a mano), la linea de abajo REESCRIBIA el angulo con
       10000/radio: arrastrar la barra de curvatura sobre un texto ya
       curvado hacia poco o nada, porque el radio viejo devolvia el angulo
       viejo. El radio solo manda cuando el CLIENTE lo escribio ahora
       (options.radius), que es el unico caso en que es la entrada. */
    /* El ANGULO EXPLICITO le gana al radio. Si el cliente puso 360 (virola)
       y ademas hay un radio en la caja o heredado, el radio NO vuelve a
       calcular el angulo: el radio es pista de forma, no una orden. Solo
       manda el radio cuando el cliente lo escribio y NO escribio angulo
       (porque ahi no hay otra forma de saber que queria). */
    if (options.radius !== undefined && options.curvature === undefined && radius > 0) {
        curvature = Math.max(0.1, 10000 / Math.abs(radius)) * (curvature < 0 ? -1 : 1);
    }
    window.EKKO_TEXT_BEND?.enterMode?.(item);
    Promise.resolve(applyTextCurve(item, curvature, { radius: radius || undefined, hspace })) .then(() => {
        window.updateSelectionBox?.(window.selectedItem || item);
        window.updateContextualMenu?.(window.selectedItem || item);
        window.EKKO_TEXT_BEND?.syncInputs?.();
        if (typeof paper !== "undefined") paper.view?.update?.();
    });
}
    /* El onclick de DOM pasa el EVENTO como primer argumento: el despachador
       viejo lo tomaba como si fuera el valor escrito y Number(evento) caia
       en 0, asi que el boton "Espaciado" IGNORABA el campo y aplicaba 0.
       Ahora se descartan objetos (eventos) y solo se aceptan numeros/strings. */
    function dispatchTextSpacing(value = undefined, opts = {}) {
        const item = window.selectedItem || window.selectedItems?.[0];
        if (!item) return;
        if (value && typeof value !== 'number' && typeof value !== 'string') value = undefined;
        const hspace = Number(value ?? item.data?.hspace ?? 0) || 0;
        /* RUTEO POR SELECCION (misma barra, tres motores, nunca convierte):
           - varias piezas seleccionadas: se reparten horizontalmente.
           - texto ya vectorizado: sus glifos se reacomodan en sitio.
           - texto vivo: applyTextSpacing (grupo de letras, sin vectorizar). */
        const multi = window.selectedItems && window.selectedItems.length > 1 ? window.selectedItems.filter(p => p && !p.data?.isSelectionBox) : null;
        if ((multi && multi.length > 1) || (!multi && item.data?.isTextVector)) {
            const objetivo = multi && multi.length > 1 ? multi : item;
            Promise.resolve(applyObjectSpacing(objetivo, hspace, opts)).then(() => {
                window.updateSelectionBox?.(window.selectedItem || item);
            });
            return;
        }
        Promise.resolve(applyTextSpacing(item, hspace, opts)).then(() => {
            window.updateSelectionBox?.(window.selectedItem || item);
            window.updateContextualMenu?.(window.selectedItem || item);
            try { syncTextSpacingInputs(hspace); } catch (e) {}
        });
    }
    /* Espejo de UI: numero, slider y lectura quedan con el mismo valor.
       El campo que el usuario esta editando activamente no se toca. */
    function syncTextSpacingInputs(valor) {
        const v = String(Number(valor) || 0);
        ['ctxTextSpacing', 'objTextSpacing'].forEach(id => {
            const el = document.getElementById(id);
            if (el && document.activeElement !== el) el.value = v;
        });
        ['ctxTextSpacingSlider', 'objTextSpacingSlider'].forEach(id => {
            const caja = document.getElementById(id);
            if (!caja) return;
            const rango = caja.querySelector('input[type=range]');
            if (rango && document.activeElement !== rango) rango.value = v;
        });
        ['ctxSpacingVal', 'objSpacingVal'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.textContent = v;
        });
    }
    /* ESPACIADO EN TIEMPO REAL: la primera modificacion de la rafaga guarda
       UNA entrada de historial (estado previo); los ticks siguientes
       aplican sin historial y se resuelven a UNA aplicacion por frame
       (requestAnimationFrame), para que arrastrar el slider o escribir no
       inunde el historial ni reconstruya dos veces por frame. */
    let spacingBurst = false;
    let spacingPend = null;
    let spacingRaf = 0;
    function liveTextSpacing(valor) {
        const item = window.selectedItem || window.selectedItems?.[0];
        if (!item) return;
        if (!spacingBurst) {
            if (typeof window.saveHistory === 'function') window.saveHistory();
            spacingBurst = true;
        }
        spacingPend = valor;
        if (spacingRaf) return;
        spacingRaf = requestAnimationFrame(() => {
            spacingRaf = 0;
            const v = spacingPend;
            spacingPend = null;
            if (v === null || v === undefined) return;
            dispatchTextSpacing(v, { skipHistory: true });
        });
    }
    window.dispatchTextCurve = dispatchTextCurve;
    window.dispatchTextSpacing = dispatchTextSpacing;
    window.syncTextSpacingInputs = syncTextSpacingInputs;
    window.liveTextSpacing = liveTextSpacing;

export function initContextualMenu() {
    /* RUEDA DEL MOUSE EN TODAS LAS CAJAS NUMERICAS. En los editores comunes y
       los editores de grabado cualquier casillero numérico responde a la rueda: un paso
       por muesca (shift = diez pasos). Un solo listener delegado cubre TODAS
       las cajas presentes y futuras. El 'input' dispara la respuesta en vivo
       de cada herramienta; el 'change' llega recien cuando la rueda para
       250 ms, para que no se inunden ni el historial ni los caminos de
       commit. */
    if (!window.__ekkoWheelNumbers) {
        window.__ekkoWheelNumbers = true;
        document.addEventListener('wheel', (evento) => {
            /* UN SOLO DUEÑO DE LA RUEDA. La experiencia de entrada unificada
               (experienciaInput.js) maneja la rueda para todos los campos y
               barras con las mismas reglas (muesca, Shift x10, Alt fino,
               espejo de pares). Este receptor queda apagado desde que esa
               capa existe: dos canales sumaban el valor DOS veces con reglas
               distintas y confundian al cliente. */
            if (window.EKKO_INPUT_HANDLES_WHEEL) return;
            const caja = evento.target && evento.target.closest
                ? evento.target.closest('input[type=number], input.toolbar-input-number')
                : null;
            if (!caja || caja.disabled || caja.readOnly) return;
            evento.preventDefault();
            evento.stopPropagation();
            const pasoBase = Math.abs(Number(caja.step)) || 0;
            /* MUESCA VISIBLE: la rueda mueve de a ENTEROS (o el paso del campo
               si es mayor). Con el paso crudo (0.01 mm) una muesca no se ve y
               el cliente cree que la rueda no anda. Fino: Alt = un PASO del
               campo; grueso: Shift = diez muescas. */
            const paso = evento.altKey ? (pasoBase || 1) : Math.max(pasoBase, 1);
            const multiplicador = evento.shiftKey ? 10 : 1;
            const actual = parseFloat(String(caja.value).replace(',', '.')) || 0;
            const dir = evento.deltaY < 0 ? 1 : -1;
            let nuevo = actual + dir * paso * multiplicador;
            const min = caja.min !== undefined && caja.min !== '' && !isNaN(parseFloat(caja.min)) ? parseFloat(caja.min) : null;
            const max = caja.max !== undefined && caja.max !== '' && !isNaN(parseFloat(caja.max)) ? parseFloat(caja.max) : null;
            if (min !== null) nuevo = Math.max(min, nuevo);
            if (max !== null) nuevo = Math.min(max, nuevo);
            nuevo = Math.round(nuevo * 10000) / 10000;
            caja.value = nuevo;
            caja.dispatchEvent(new Event('input', { bubbles: true }));
            clearTimeout(caja.__ekkoWheelTimer);
            caja.__ekkoWheelTimer = setTimeout(() => {
                caja.dispatchEvent(new Event('change', { bubbles: true }));
            }, 250);
        }, { passive: false });
    }
    const canvasEl = document.getElementById("editorCanvas");
    if (canvasEl) {
        canvasEl.addEventListener("contextmenu", (e) => {
            if (window.nodeEditMode) {
                /* El SALIR con clic derecho lo maneja ahora el menu contextual
                   (contextMenuRenderer.js): un clic derecho abre el menu de
                   nodos (Listo / Eliminar Nodo) y un DOBLE clic derecho sale
                   del modo directo. Aca solo se corta el menu del navegador. */
                e.preventDefault();
                return;
            }
            if (window.insertTextMode) {
                e.preventDefault();
                window.insertTextMode = false;
                canvasEl.style.cursor = "default";
                paper.view.update();
                return;
            }
            const textEditor = document.getElementById("ekko-text-editor");
            if (textEditor && document.activeElement === textEditor) {
                return;
            }
        }, { capture: true });
    }

    document.addEventListener("keydown", (e) => {
        const textEditor = document.getElementById("ekko-text-editor");
        if (e.key === "Escape") {
            if (textEditor && document.activeElement === textEditor) {
                e.preventDefault();
                textEditor.blur();
                return;
            }
        }
    }, { capture: true });

    const toolbar = document.getElementById("contextual-toolbar");
    if (!toolbar) return;
    if (toolbar.parentNode !== document.body) {
        document.body.appendChild(toolbar);
    }

    populateFontDropdowns();
    makeToolbarDraggable();

    const setClick = (id, fn) => {
        const el = document.getElementById(id);
        if (el) el.onclick = fn;
    };

    setClick('btnCtxDelete', () => {
        const target = window.nodeEditTarget || window.selectedItem;
        if (target) {
            deleteImage(target);
            hideContextualMenu();
        }
    });

    setClick('btnCtxDuplicate', () => {
        duplicateSelectedItem();
    });

    // EXPORTAR SELECCIÓN: PNG con apilado respetado + DPI a elección.
    // El PNG sale con el look del modo activo (Color o Láser). También
    // existe Ctrl+Shift+C, que copia directo al portapapeles.
    setClick('btnCtxExportSel', () => {
        try { if (typeof window.ekkoExportarSeleccionUI === 'function') window.ekkoExportarSeleccionUI(); } catch (_) {}
    });

    setClick('btnCtxToFront', () => {
        if (window.nodeEditMode && typeof window.exitNodeEditMode === 'function') {
            window.exitNodeEditMode(false);
        }
        const target = window.nodeEditTarget || window.selectedItem;
        if (target) {
            if (typeof window.bringFront === 'function') {
                window.bringFront();
            } else if (typeof bringImageToFront === 'function') {
                bringImageToFront(target);
            }
        }
    });

    setClick('btnCtxForward', () => {
        if (window.nodeEditMode && typeof window.exitNodeEditMode === 'function') {
            window.exitNodeEditMode(false);
        }
        const target = window.nodeEditTarget || window.selectedItem;
        if (target) {
            if (typeof window.bringForward === 'function') {
                window.bringForward();
            } else if (typeof bringImageForward === 'function') {
                bringImageForward(target);
            }
        }
    });

    setClick('btnCtxBackward', () => {
        if (window.nodeEditMode && typeof window.exitNodeEditMode === 'function') {
            window.exitNodeEditMode(false);
        }
        const target = window.nodeEditTarget || window.selectedItem;
        if (target) {
            if (typeof window.sendBackward === 'function') {
                window.sendBackward();
            } else if (typeof sendImageBackward === 'function') {
                sendImageBackward(target);
            }
        }
    });

    setClick('btnCtxToBack', () => {
        if (window.nodeEditMode && typeof window.exitNodeEditMode === 'function') {
            window.exitNodeEditMode(false);
        }
        const target = window.nodeEditTarget || window.selectedItem;
        if (target) {
            if (typeof window.sendBack === 'function') {
                window.sendBack();
            } else if (typeof sendImageToBack === 'function') {
                sendImageToBack(target);
            }
        }
    });

    setClick('btnCtxBold', () => {
        if (window.selectedItem) toggleBold(window.selectedItem);
    });

    setClick('btnCtxItalic', () => {
        if (window.selectedItem) toggleItalic(window.selectedItem);
    });

    setClick('btnCtxUnderline', () => {
        if (window.selectedItem) toggleUnderline(window.selectedItem);
    });

    /* R30 · CASE COMO EN WORD (fila 3 del hogar TIPOGRAFÍA): mayúsculas,
       minúsculas y cada palabra con mayúscula inicial. El cambio se aplica
       al texto PLANO, curvado, espaciado o subrayado — transformCase sabe
       reconstruir cada forma (ver textToolbar). */
    setClick('btnCtxCaseUpper', () => {
        if (window.selectedItem) transformCase(window.selectedItem, "mayusculas");
    });
    setClick('btnCtxCaseLower', () => {
        if (window.selectedItem) transformCase(window.selectedItem, "minusculas");
    });
    setClick('btnCtxCaseTitle', () => {
        if (window.selectedItem) transformCase(window.selectedItem, "titular");
    });

    setClick('btnCtxWeld', () => {
        if (window.selectedItem) weldText(window.selectedItem);
    });

    setClick('btnCtxTextCurve', dispatchTextCurve);
    setClick('btnCtxRotateLetters', () => {
        if (typeof window.toggleRotateLetters === 'function') window.toggleRotateLetters();
    });
    setClick('btnCtxTextSpacing', dispatchTextSpacing);
    /* Cada listener pasa el valor del input QUE EL CLIENTE TOCO. Antes ambos
       inputs llamaban a un despachador sin argumentos, que volvia a leer el
       campo oculto de la barra flotante: escribir en el campo de la barra
       superior no cambiaba nada. */
    ['ctxCurveRadius', 'objCurveRadius'].forEach(id => {
        const el = document.getElementById(id);
        if (!el || el.dataset.textCurveOwner) return;
        el.dataset.textCurveOwner = '1';
        el.addEventListener('change', () => dispatchTextCurve({ radius: el.value }));
    });
    ['ctxTextSpacing', 'objTextSpacing'].forEach(id => {
        const el = document.getElementById(id);
        if (!el || el.dataset.textSpacingOwner) return;
        el.dataset.textSpacingOwner = '1';
        /* VIVO: 'input' dispara con cada tecla; 'change' solo cierra la
           rafaga de historial (el estado previo ya habia quedado guardado
           en el primer input del arranque). */
        el.addEventListener('input', () => liveTextSpacing(el.value));
        el.addEventListener('change', () => { spacingBurst = false; });
    });
    /* Barras deslizantes del espaciado (contexto y cinta superior) */
    ['ctxTextSpacingSlider', 'objTextSpacingSlider'].forEach(id => {
        const caja = document.getElementById(id);
        if (!caja || caja.dataset.textSpacingOwner) return;
        caja.dataset.textSpacingOwner = '1';
        const rango = caja.querySelector('input[type=range]');
        if (!rango) return;
        rango.addEventListener('input', () => liveTextSpacing(rango.value));
        rango.addEventListener('change', () => { spacingBurst = false; });
    });

    setClick('btnCtxScaleDown', () => {
        if (window.selectedItem) scaleImage(window.selectedItem, 0.9);
    });

    setClick('btnCtxScaleUp', () => {
        if (window.selectedItem) scaleImage(window.selectedItem, 1.1);
    });

    /* --- IGUALAR TAMAÑO (R27) — el "Copiar Formato" de Word, pero con las
       dimensiones. Se ARMA con un objeto elegido (copia Ancho/Alto); el
       siguiente toque en el lienzo aplica esas medidas al objeto destino.
       Esc o un segundo clic en el botón cancelan.

       El gancho es un `mousedown` en CAPTURA sobre el lienzo: corre ANTES
       que la selección, y la aplicación se difiere a un requestAnimationFrame
       (cuando window.selectedItem ya apunta al objeto nuevo). Así no hay que
       tocar selection.js, cuyo commitSelectionContext interno se llama por el
       binding local y no por window. --- */
    let igualar = null;
    const quitarGanchoIgualar = () => {
        const lienzo = document.getElementById("canvasContainer");
        if (lienzo && igualar && igualar.gancho) lienzo.removeEventListener("mousedown", igualar.gancho, true);
    };
    const pintarIgualar = (armado) => {
        const b = document.getElementById("btnCtxEqualize");
        if (!b) return;
        b.classList.toggle("ekko-armado", !!armado);
        b.setAttribute("aria-pressed", armado ? "true" : "false");
        b.title = armado
            ? "Dimensiones copiadas: tocá el objeto destino para igualarlo (Esc para cancelar)"
            : "Igualar tamaño: copia las dimensiones del objeto seleccionado y las aplica al siguiente objeto que elijas (igual que Copiar Formato de Word)";
    };
    const desarmarIgualar = () => {
        quitarGanchoIgualar();
        igualar = null;
        pintarIgualar(false);
    };
    const aplicarIgualar = () => {
        if (!igualar) return;
        const destino = window.selectedItem;
        /* Mismo objeto otra vez: sigue armado, esperando al verdadero destino. */
        if (!destino || destino === igualar.origen) return;
        try {
            const b = destino.bounds;
            if (!b || !igualar.w || !igualar.h || !b.width || !b.height) { desarmarIgualar(); return; }
            /* Centro EXPLÍCITO: escala sobre su propio centro, así cambia de
               tamaño sin moverse de donde está. */
            destino.scale(igualar.w / b.width, igualar.h / b.height, b.center);
            window.saveHistory?.();
            window.paper?.view?.update?.();
            window.updateSelectionBox?.(destino);
            window.updateSelectionInfo?.();
        } catch (_) { /* nunca debe romper la selección */ }
        desarmarIgualar();
    };
    setClick('btnCtxEqualize', () => {
        const origen = window.selectedItem;
        if (!origen) return;
        if (igualar) { desarmarIgualar(); return; }   // segundo clic = cancelar
        const b = origen.bounds;
        if (!b || !b.width || !b.height) return;
        const gancho = () => requestAnimationFrame(aplicarIgualar);
        igualar = { w: b.width, h: b.height, origen, gancho };
        const lienzo = document.getElementById("canvasContainer");
        if (lienzo) lienzo.addEventListener("mousedown", gancho, true);
        pintarIgualar(true);
    });
    window.addEventListener("keydown", e => { if (e.key === "Escape" && igualar) desarmarIgualar(); }, true);

    // UNIFICACIÓN CANÓNICA 10.3: Se descartan los clicks hacia IDs alternativos obsoletos en español.
    setClick('btnCtxGroup', () => {
        if (typeof window.groupSelectedItems === 'function') window.groupSelectedItems();
    });
    setClick('btnCtxUngroup', () => {
        if (typeof window.ungroupSelectedItem === 'function') window.ungroupSelectedItem();
    });
    setClick('btnCtxDecomposeVector', () => {
        if (typeof window.decomposeVectorSelectedItem === 'function') window.decomposeVectorSelectedItem();
        else dispatchVectorDecomposition();
    });

    setClick('btnCtxEditNodes', () => {
        if (window.selectedItem) {
            if (typeof window.enterNodeEditMode === 'function') {
                window.enterNodeEditMode(window.selectedItem);
            } else if (typeof enterNodeEditMode === 'function') {
                enterNodeEditMode(window.selectedItem);
            }
        }
    });

    setClick('btnCtxNodeEdit', () => {
        if (window.selectedItem) {
            if (typeof window.enterNodeEditMode === 'function') {
                window.enterNodeEditMode(window.selectedItem);
            } else if (typeof enterNodeEditMode === 'function') {
                enterNodeEditMode(window.selectedItem);
            }
        }
    });

    setClick('btnCtxExitNodeEdit', () => {
        if (typeof window.exitNodeEditMode === 'function') {
            window.exitNodeEditMode();
        }
    });

    setClick('btnCtxDeleteNode', () => {
        if (typeof window.deleteSelectedNodes === 'function') {
            window.deleteSelectedNodes();
        }
    });

}

function getUnifiedScreenBounds(item) {
    const canvasEl = document.getElementById("editorCanvas");
    if (!canvasEl || typeof paper === 'undefined' || !paper.view) return null;
    const canvasRect = canvasEl.getBoundingClientRect();
    let combinedBounds = null;

    if (window.selectedItems && window.selectedItems.length > 0) {
        window.selectedItems.forEach(it => {
            const tgt = it.data?.clipGroup ? getPublicOwner(it) : it;
            if (tgt && tgt.bounds && tgt.visible !== false) {
                if (!combinedBounds) combinedBounds = tgt.bounds.clone();
                else combinedBounds = combinedBounds.unite(tgt.bounds);
            }
        });
    }

    const bounds = combinedBounds || (item ? item.bounds : null);
    if (!bounds) return null;

    const centerGlobal = paper.view.projectToView(bounds.center);
    return {
        x: centerGlobal.x + canvasRect.left,
        y: paper.view.projectToView(bounds.topLeft).y + canvasRect.top
    };
}

/**
 * Refresca data-ekko-texto, que es lo que decide si la barra superior muestra
 * los campos de tamano, radio y espaciado.
 *
 * POR QUE HACE FALTA LLAMARLO DESDE ACA
 * rotationController.syncSelection es quien escribe ese atributo, y solo lo
 * hace cuando HAY seleccion: la rama de "nada seleccionado" es la que se
 * ejecuta al commitear una seleccion, y _deselectItem de selection.js no pasa
 * por ahi. Resultado: se deseleccionaba y el atributo se quedaba en "si", con
 * los controles de texto a la vista encima de un vector o una imagen.
 *
 * Se usa el predicado canonico de textToolbar, no una copia: que la negrita, la
 * fuente y estos campos pregunten lo mismo es justamente lo que mantiene la
 * barra coherente.
 */
function refreshTextControlsVisibility() {
    const raw = window.selectedItem ||
        (Array.isArray(window.selectedItems) && window.selectedItems.length
            ? window.selectedItems[window.selectedItems.length - 1]
            : null);
    if (!raw) {
        document.getElementById("topBar")?.setAttribute("data-ekko-texto", "no");
        /* Sin seleccion no hay modo: el punto y las guias se van con ella. */
        window.EKKO_TEXT_BEND?.exitMode?.();
        window.EKKO_TEXT_BEND?.sync?.();
        return;
    }
    const target = raw.data?.clipGroup ? getPublicOwner(raw) : raw;
    const isText = isTextOwner(target);
    document.getElementById("topBar")?.setAttribute("data-ekko-texto", isText ? "si" : "no");
    /* El modo pertenece a un solo owner: al seleccionar OTRO objeto se sale,
       conservando su geometria. Asi el punto solo aparece tras apretar Curvar
       sobre lo seleccionado. */
    if (!window.EKKO_TEXT_BEND?.isMode?.(target)) {
        window.EKKO_TEXT_BEND?.exitMode?.();
    }
    /* El tirador de curvatura se sincroniza con la seleccion, no con el comando.
       Este es el unico lugar donde se decide si el punto esta o no. */
    window.EKKO_TEXT_BEND?.sync?.();
}

function isCurveTextTarget(target) {
    if (!target || target.data?.mockup || target.data?.isMask || target.data?.isFusion ||
        target.data?.fusionId || target.data?.clipGroup || isRaster(target)) return false;
    return isPointText(target) || target.data?.isCurvedGroup === true || target.data?.isSpacedGroup === true;
}

function posicionarBarraTransitoria(toolbar, clientX, clientY) {
    toolbar.style.maxWidth = Math.max(0, window.innerWidth - 12) + 'px';
    const caja = toolbar.getBoundingClientRect();
    const ancho = Math.min(caja.width || 320, window.innerWidth - 12);
    const alto = caja.height || 44;
    const x = Math.max(6, Math.min(clientX - ancho / 2, window.innerWidth - ancho - 6));
    const arriba = clientY - alto - 8;
    const y = arriba >= 6 ? arriba : Math.min(clientY + 8, window.innerHeight - alto - 6);
    toolbar.style.left = x + 'px';
    toolbar.style.top = Math.max(6, y) + 'px';
    return toolbar.getBoundingClientRect();
}

function mostrarBarraTransitoria(item, clientX, clientY) {
    const toolbar = document.getElementById("contextual-toolbar");
    if (!toolbar || !item || isMockupOrProductElement(item)) return null;
    if (toolbar.parentElement !== document.body) document.body.appendChild(toolbar);
    if (!transientToolbar) {
        transientToolbar = {
            left: toolbar.style.left,
            top: toolbar.style.top,
            position: toolbar.style.position,
            width: toolbar.style.width,
            maxWidth: toolbar.style.maxWidth,
            zIndex: toolbar.style.zIndex,
            hidden: toolbar.classList.contains('hidden'),
            isHidden: toolbar.classList.contains('is-hidden')
        };
    }
    toolbar.classList.remove('hidden', 'is-hidden');
    updateContextualMenu(item, { transient: true });
    if (!toolbar.classList.contains('active')) {
        cerrarBarraTransitoria();
        return null;
    }
    toolbar.classList.add('is-context-transient');
    document.body.classList.add('ekko-context-open');
    return posicionarBarraTransitoria(toolbar, clientX, clientY);
}

function cerrarBarraTransitoria() {
    const toolbar = transientToolbar ? document.getElementById("contextual-toolbar") : null;
    if (toolbar) {
        toolbar.classList.remove('is-context-transient');
        const previo = transientToolbar;
        toolbar.style.left = previo.left;
        toolbar.style.top = previo.top;
        toolbar.style.position = previo.position;
        toolbar.style.width = previo.width;
        toolbar.style.maxWidth = previo.maxWidth;
        toolbar.style.zIndex = previo.zIndex;
        toolbar.classList.toggle('hidden', previo.hidden);
        toolbar.classList.toggle('is-hidden', previo.isHidden);
    }
    transientToolbar = null;
    document.body.classList.remove('ekko-context-open');
    if (toolbar && typeof window.updateContextualMenu === 'function') {
        window.updateContextualMenu(window.selectedItem || null);
    }
}

export function updateContextualMenu(item, options = {}) {
    const toolbar = document.getElementById("contextual-toolbar");
    if (!toolbar) return;

    refreshTextControlsVisibility();

    /* R19-2: conmutador de la emergente en el panel superior. Con el flag
       en OFF la barra se comporta como sin selección (ni show ni reposición). */
    if (!item || (item.data && (item.data.mockup || item.data.isMask)) ||
        (!options.transient && document.body.classList.contains("ekko-emergente-off"))) {
        toolbar.classList.remove('active');
        toolbarDragged = false;
        lastSelectedItem = null;
        return;
    }

    toolbar.classList.add('active');
    toolbar.style.zIndex = "10100";

    const hideSubgroup = (id) => {
        const el = document.getElementById(id);
        if (el) el.classList.add('hidden');
    };

    hideSubgroup('ctxTextControls');
    hideSubgroup('ctxImageControls');
    hideSubgroup('ctxVectorControls');

    const btnTrace = document.getElementById('btnCtxTrace');
    if (btnTrace) btnTrace.style.display = 'none';
    const btnDecompose = document.getElementById('btnCtxDecomposeVector');
    if (btnDecompose) btnDecompose.style.display = 'none';

    const selectedCount = window.selectedItems ? window.selectedItems.length : 0;
    if (selectedCount > 1) {
        const allVectors = window.selectedItems.every(it => {
            const tgt = it.data?.clipGroup ? getPublicOwner(it) : it;
            return tgt && (isPath(tgt) || isCompoundPath(tgt) || isGroup(tgt) || isPointText(tgt) || isSymbolItem(tgt) || isShape(tgt));
        });

        if (allVectors) {
            const vecCtrl = document.getElementById('ctxVectorControls');
            if (vecCtrl) {
                vecCtrl.classList.remove('hidden');
                const btnEditNodes = document.getElementById('btnCtxEditNodes') || document.getElementById('btnCtxNodeEdit');
                if (btnEditNodes) btnEditNodes.style.display = 'none';
            }

            // UNIFICACIÓN CANÓNICA 10.3: Se usa estrictamente el ID unificado en inglés, sin alias obsoletos en español.
            const btnGroup = document.getElementById('btnCtxGroup');
            if (btnGroup) {
                btnGroup.classList.remove('hidden');
                btnGroup.style.display = 'inline-block';
            }

            const btnUngroup = document.getElementById('btnCtxUngroup');
            if (btnUngroup) {
                btnUngroup.style.display = 'none';
            }
        }
    } else {
        const target = item.data?.clipGroup ? getPublicOwner(item) : item;
        if (!target) return;

        if (isCurveTextTarget(target)) {
            const txtCtrl = document.getElementById('ctxTextControls');
            if (txtCtrl) txtCtrl.classList.remove('hidden');
            const fontTrigger = document.querySelector('.selected-font-trigger span');
            if (fontTrigger) fontTrigger.textContent = nombreFuenteVisible(getSelectedFontFamily());
            /* textFontSize lee el cuerpo desde donde ESTE owner lo guarde. Con un
               grupo curvado, target.fontSize era undefined y el campoMostraba
               siempre 42. */
            const size = textFontSize(target);
            if (size) window.EKKO_ROTATION_CONTROLLER?.syncFontSizeInputs?.(size);
        } else if (isRaster(target)) {
            const imgCtrl = document.getElementById('ctxImageControls');
            if (imgCtrl) imgCtrl.classList.remove('hidden');
            if (btnTrace) {
                btnTrace.classList.remove('hidden');
                btnTrace.style.display = 'inline-flex';
            }
        } else if (isPath(target) || isCompoundPath(target) || isGroup(target) || isSymbolItem(target) || isShape(target)) {
            const vecCtrl = document.getElementById('ctxVectorControls');
            if (vecCtrl) {
                vecCtrl.classList.remove('hidden');
                const btnEditNodes = document.getElementById('btnCtxEditNodes') || document.getElementById('btnCtxNodeEdit');
                if (btnEditNodes) {
                    const canEdit = !isGroup(target) && !isSymbolItem(target);
                    btnEditNodes.style.display = canEdit ? 'inline-block' : 'none';
                }
            }

            // UNIFICACIÓN CANÓNICA 10.3: Se usan estrictamente los IDs unificados en inglés, sin alias obsoletos en español.
            const btnGroup = document.getElementById('btnCtxGroup');
            if (btnGroup) {
                btnGroup.classList.add('hidden');
                btnGroup.style.display = 'none';
            }

            const btnUngroup = document.getElementById('btnCtxUngroup');
            if (btnUngroup) {
                const canUngroup = isGroup(target) || isSymbolItem(target);
                btnUngroup.style.display = canUngroup ? 'inline-block' : 'none';
            }
            if (btnDecompose) {
                btnDecompose.style.display = canDecomposeVector(target) ? 'inline-block' : 'none';
            }
        }
    }

    if (options.transient) return;

    if (window.customToolbarLeft !== undefined && window.customToolbarTop !== undefined) {
        const savedLeft = Math.max(8, Math.min(window.innerWidth - toolbar.offsetWidth - 8, window.customToolbarLeft));
        const savedTop = Math.max(8, Math.min(window.innerHeight - toolbar.offsetHeight - 8, window.customToolbarTop));
        toolbar.style.left = savedLeft + 'px';
        toolbar.style.top = savedTop + 'px';
        window.customToolbarLeft = savedLeft;
        window.customToolbarTop = savedTop;
    } else if (!toolbarDragged || lastSelectedItem !== item) {
        /* R18-5: la barra vive ENCIMA de la caja de selección, nunca sobre el
           centro del mockup. La altura real se asienta cuando los subgrupos
           del contexto terminan de pintarse (44px en el primer layout, 68px
           el real): un frame después se re-ancla con la caja definitiva. */
        const anclarSobreSeleccion = () => {
            const screenPos = getUnifiedScreenBounds(item);
            if (!screenPos) return;
            /* R23 (queja del dueño): offsetWidth devuelve el ancho de la
               barra YA CAPADO por el espacio que queda hasta el borde de la
               ventana (es absolute con width:auto, asi que su ancho real es
               min(contenido, ventana - left)). Anclar con ese valor —ademas
               medido ANTES del repintado asincrono del motor (debounce
               ~90-120ms)— clavaba un left demasiado a la derecha y dejaba la
               barra comprimida: MEDIDO tras convertir texto a vector,
               left=468px -> pildora de 1051px con los grupos apretados y los
               mismos 11 botones en 2 filas, mientras que al re-seleccionar
               (contenido ya asentado) daba 1200px. Se mide el ancho NATURAL
               (max-content = contenido completo en una fila) y se re-ancla
               cuando el repintado termino, para que ambos estados queden
               iguales. */
            const anchoPrevio = toolbar.style.width;
            toolbar.style.width = "max-content";
            const anchoNatural = toolbar.offsetWidth;
            const altoNatural = toolbar.offsetHeight;
            toolbar.style.width = anchoPrevio;
            const toolbarW = anchoNatural || toolbar.offsetWidth || 320;
            const toolbarH = altoNatural || toolbar.offsetHeight || 44;
            const x = screenPos.x - (toolbarW / 2);
            const y = screenPos.y - toolbarH - 14;
            toolbar.style.left = Math.max(10, Math.min(window.innerWidth - toolbarW - 10, x)) + 'px';
            toolbar.style.top = Math.max(10, y) + 'px';
        };
        anclarSobreSeleccion();
        requestAnimationFrame(anclarSobreSeleccion);
        /* El repintado del motor llega DESPUES de ese frame (observer con
           debounce): sin este pase la barra queda anclada con el ancho viejo.
           Guardias: si el cliente ya la arrastró o la selección cambió, no se
           toca. */
        const reAnclarDiferido = (ms) => setTimeout(() => {
            if (window.customToolbarLeft !== undefined) return;
            if (lastSelectedItem !== item) return;
            if (getComputedStyle(toolbar).display === "none") return;
            anclarSobreSeleccion();
        }, ms);
        reAnclarDiferido(260);
        reAnclarDiferido(700);
    }
    lastSelectedItem = item;
}

export function hideContextualMenu() {
    if (transientToolbar) {
        cerrarBarraTransitoria();
        return;
    }
    /* Sin seleccion no hay texto: los controles de texto de la barra superior
       tienen que irse con ella. Ver refreshTextControlsVisibility. */
    refreshTextControlsVisibility();
    const toolbar = document.getElementById("contextual-toolbar");
    if (toolbar) {
        toolbar.classList.remove('active');
        toolbarDragged = false;
        lastSelectedItem = null;
    }
}

window.updateContextualMenu = updateContextualMenu;
window.hideContextualMenu = hideContextualMenu;
window.initContextualMenu = initContextualMenu;
window.EKKO_CONTEXTUAL_BAR = Object.freeze({
    mostrarTransienteEn: mostrarBarraTransitoria,
    cerrarTransiente: cerrarBarraTransitoria,
    isTransient: () => !!transientToolbar,
    toggle: () => {
        if (transientToolbar) {
            window.EKKO_CONTEXT_MENU?.cerrar?.();
            return;
        }
        (document.getElementById("btnEmergenteToggle") || document.getElementById("toggleContextBar"))?.click();
    }
});

if (typeof window !== 'undefined') {
    window.duplicateImage = duplicateImage;
    window.deleteImage = deleteImage;
    window.duplicateSingleItem = duplicateSingleItem;
    window.duplicateSelectedItem = duplicateSelectedItem;
    // Agrupar mantiene su API histórica; Desagrupar solo publica el
    // dispatcher canónico de ungroupRoutes.js.
    window.groupSelectedItems = groupSelectedItems;
    window.ekkoGroupNormal = groupSelectedItems;
    window.ekkoUngroupNormal = dispatchUngroup;
}




// Text-size ownership is canonical in rotationController; this module only owns curvature.
(function bindTextCurveInput(){
  let bound = false;
  const iv = setInterval(() => {
    if (bound) { clearInterval(iv); return; }
    const curveSlider = document.querySelector('#ctxTextCurvature input[type=range]');
    if (!curveSlider) return;
    bound = true;
    curveSlider.addEventListener('input', () => {
      try { const sel = window.selectedItem || window.selectedItems?.[0]; if (sel) window.dispatchTextCurve?.({ curvature: Number(curveSlider.value) || 0 }); } catch (e) {}
    });
    clearInterval(iv);
  }, 200);
  setTimeout(() => clearInterval(iv), 8000);
})();
