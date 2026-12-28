import { getPublicOwner, getPublicOwners, isMockupOrMask } from "./designGeometry.js";
/* =========================================================================
Módulo: js/modules/canvas-pro/textToolbar.js (v7 PRO - LAZY LOADING OPTIMIZED)
Ruta de reemplazo: js/modules/canvas-pro/textToolbar.js
Descripción: Gestión de tipografías dinámicas con registro perezoso (Lazy Loading)
para eliminar por completo el delay de red de 2 minutos.
========================================================================= */

// 🚀 SILENCIADOR DE CONSOLA GLOBAL: Mantener la consola limpia de logs informativos o repetitivos


import { textToCompoundPath, getBuiltinFontCatalog, loadFont, emboldenDelta } from "./fontToPath.js";
import { stampDesignItem } from "./fusionCore.js";
import { buildContourRelations, applyContourRecord } from "./holeSemantics.js";
import { setSemanticKind, VECTOR_KIND } from "./vectorSemantics.js";
import { notice } from "./ekkoNotice.js";

/* =========================================================================
   ESTADO DE TEXTO: TRES REPRESENTACIONES, UN SOLO DESPACH
   ---------------------------------------------------------------------------
   Un texto de EKKO vive en una de tres formas, y cada una guarda sus
   atributos en un sitio distinto:

     PointText          -> propiedad directa (fontSize, fontFamily, ...)
     grupo curvado      -> data.textString + data.fontSize + data.curvature
     grupo espaciado    -> data.textString + data.fontSize + data.hspace

   Antes cada funcion de formato (negrita, cursiva, fuente, tamano,
   espaciado) resolvia sola cual era el caso, y todas resolvian "PointText" o
   buscaban hijos PointText. El grupo curvado tiene hijos COMPOUNDPATH porque
   sus glifos van horneados, y el grupo espaciado tiene PointText sueltos: por
   eso la negrita no aplicaba al texto curvado, cambiar la fuente no hacia
   nada, y al curvar un texto espaciado se curvaba una unica letra.

   Los helpers de esta seccion son el UNICO lugar que sabe como se
   reconstruye cada representacion. rotationController (tamano) y
   contextualMenu (fuente) los usan por la via publica para no duplicar el
   despacho.

   Nota de contencion: nada de esto toca isFusionReceptor. Un texto ya
   vectorizado es otra especie (data.isTextVector) y no pasa por aqui, asi que
   la fusion de una imagen dentro de una letra sigue intacta.
   ========================================================================= */

/** Resuelve el owner de TEXTO de una seleccion, sea cual sea su forma. */
function resolveTextTarget(item) {
    const owner = getPublicOwner(item) || item;
    if (!owner || owner.data?.locked) return null;
    /* R31: el grupo subrayado es el owner PUBLICO (la caja de seleccion mide
       el grupo entero: texto + linea), pero lo EDITABLE es el PointText de
       adentro: ahi viven fontSize, fontWeight y fontStyle. Si se devolviera el
       grupo, la negrita escribia una propiedad sobre un Group (sin efecto
       visible) y el campo de tamano leeria data.fontSize, que el grupo no
       tiene: los dos sintomas del reclamo del dueno 2026-12-20. */
    if (owner.data?.isUnderlinedGroup) return textoEditableDe(owner);
    if (isTextOwner(owner)) return owner;
    return findTextTarget(owner);
}

/**
 * El TEXTO EDITABLE dentro de un owner (R31).
 *
 * Un grupo subrayado envuelve UN texto y una linea que es GEOMETRIA hermana
 * (ver pintarLineaSubrayado). El grupo manda en la seleccion; el texto manda
 * en la tipografia. Si el cliente espacio el texto, adentro queda un grupo
 * espaciado en vez de un PointText: tambien cuenta como texto editable.
 *
 * @returns {paper.Item|null} el texto de adentro, o null si el grupo no
 *                            contiene ninguno (ahi el llamador no tiene nada
 *                            que editar).
 */
function textoEditableDe(owner) {
    if (!owner || !owner.data?.isUnderlinedGroup || !Array.isArray(owner.children)) return owner;
    const texto = owner.children.find(c =>
        c.className === "PointText" || c.data?.isSpacedGroup === true || c.data?.isCurvedGroup === true);
    return texto || null;
}

/**
 * Predicado canonico: "este owner es texto".
 *
 * Vive aca porque textToolbar es el modulo de texto, y lo consumen el
 * resolutor, rotationController (por window, para no abrir un ciclo de imports
 * con fusionController) y contextualMenu. Que los tres pregunten lo mismo es lo
 * que evita que la negrita aparezca para un vector o que los campos de tamano
 * se activen con una imagen.
 */
export function isTextOwner(item) {
    if (!item) return false;
    const data = item.data || {};
    if (data.isText === true || data.isCurvedGroup === true || data.isSpacedGroup === true) return true;
    return item.className === "PointText";
}

function isGroupedText(owner) {
    return !!(owner && (owner.data?.isCurvedGroup === true || owner.data?.isSpacedGroup === true));
}

/** Cuerpo del texto en unidades de lienzo, venga de donde venga. */
export function textFontSize(owner) {
    if (!owner) return null;
    if (owner.className === "PointText" && Number(owner.fontSize) > 0) return Number(owner.fontSize);
    const size = Number(owner.data?.fontSize);
    return Number.isFinite(size) && size > 0 ? size : null;
}

/**
 * Escribe un atributo de fuente en CUALQUIER representacion de texto.
 *
 * Un PointText lo guarda en la propiedad y se redibuja solo. Un grupo curvado
 * o espaciado lo guarda en data.* y ademas tiene que RECONSTRUIRSE, porque sus
 * glifos ya son geometria horneada: cambiar la propiedad sola no llega a la
 * pantalla.
 */
function setFontAttribute(owner, key, value) {
    if (!owner) return;
    /* R31: si el texto vive dentro de un grupo subrayado, la linea es
       GEOMETRIA de bounds viejos (la negrita ensancha los glifos): se rehace
       sobre el texto nuevo. Se captura el grupo ANTES de escribir porque un
       rebuild puede reemplazar al owner. */
    const grupoSubrayado = owner.parent?.data?.isUnderlinedGroup ? owner.parent : null;
    if (!isGroupedText(owner)) {
        owner[key] = value;
        if (grupoSubrayado) repintarLineaDelGrupo(grupoSubrayado);
        paper.view.update();
        return;
    }
    owner.data = { ...(owner.data || {}), [key]: value };
    window.rebuildEKKOTextOwner?.(owner);
    if (grupoSubrayado) repintarLineaDelGrupo(grupoSubrayado);
    paper.view.update();
}

/**
 * R31: rehace la linea del subrayado sobre el texto que hoy tiene el grupo.
 *
 * La linea nace una vez (toggleUnderline) y es un rectangulo con los bounds
 * del texto de ese momento. Cualquier cambio de tipografia posterior
 * (negrita, cursiva, cuerpo, fuente, espaciado) mueve esos bounds y deja la
 * linea corta o corrida: sin este repintado el boton "funciona" pero el
 * subrayado ya no llega hasta el final de la palabra.
 *
 * @param {paper.Item} grupo  el grupo subrayado (o el texto de adentro)
 * @returns {paper.Item|null} la linea nueva, o null si no hay subrayado
 */
function repintarLineaDelGrupo(grupo) {
    if (!grupo || !grupo.data?.isUnderlinedGroup) return null;
    const texto = textoEditableDe(grupo) || grupo;
    const linea = pintarLineaSubrayado(grupo, texto);
    if (linea) {
        paper.view.update();
        /* La caja de seleccion mide el grupo: se vuelve a dibujar sobre los
           bounds nuevos (mismo camino que transformCase). */
        window.updateSelectionBox?.(grupo);
    }
    return linea;
}

/**
 * R31: entrada para los modulos que no pueden importar este (rotationController
 * baja por fusionController y un import cruzado abriria un ciclo). Se registra
 * en window junto a EKKO_TEXT_IS_OWNER.
 */
function repintarSubrayadoDe(item) {
    const grupo = item?.parent?.data?.isUnderlinedGroup ? item.parent
        : (item?.data?.isUnderlinedGroup ? item : null);
    return grupo ? repintarLineaDelGrupo(grupo) : null;
}

/**
 * Reconstruye un owner de texto en la misma forma que tenia.
 *
 * Es el unico camino de reconstruccion: lo usan la negrita, la cursiva, el
 * tamano de fuente, el espaciado y la curvatura, para que no se desincronicen.
 *
 * @param {paper.Item} owner  grupo curvado o espaciado
 * @param {Object}   [patch]  { curvature, radius, hspace } para forzar valores
 * @returns {paper.Item|null} el owner plano, o la promesa del reconstruido
 */
export function rebuildEKKOTextOwner(owner, patch = {}) {
    if (!owner) return null;
    if (!isGroupedText(owner)) return owner;

    const data = owner.data || {};
    const curvature = patch.curvature !== undefined
        ? Number(patch.curvature) || 0
        : Number(data.curvature) || 0;
    const hspace = patch.hspace !== undefined
        ? Number(patch.hspace) || 0
        : Number(data.hspace) || 0;
    const radius = patch.radius !== undefined
        ? Number(patch.radius) || 0
        : Number(data.radius) || 0;

    // restoreFlatText lee data.textString y deja un PointText limpio en el
    // MISMO indice del mismo padre, asi que el objeto no se mueve de lugar.
    const flat = restoreFlatText(owner, owner, true);
    if (!flat) return null;
    flat.visible = true;

    /* El modo curva sigue al texto plano intermedio ANTES de publicar la
       seleccion: selectItem emite ekko:seleccion-cambio en forma sincronica. */
    transferCurveMode(owner, flat);
    // applyTextCurve y applyTextSpacing solo saben publicar el owner nuevo si la
    // seleccion apunta al objeto que van a reemplazar. Por eso se les entrega
    // la seleccion antes de llamarlos, en vez de rehacer su logica aqui.
    handOffSelection(owner, flat);

    if (Math.abs(curvature) >= 0.1) {
        const promesa = applyTextCurve(flat, curvature, {
            skipHistory: true,
            radius: radius || undefined,
            hspace
        });
        return (promesa && typeof promesa.then === "function")
            ? promesa.catch(() => null)
            : null;
    }
    if (hspace) {
        const promesa = applyTextSpacing(flat, hspace, { skipHistory: !!patch.skipHistory });
        return (promesa && typeof promesa.then === "function")
            ? promesa.catch(() => null)
            : null;
    }
    window.updateSelectionBox?.(flat);
    return flat;
}

/**
 * Entrega la seleccion al texto plano para que la reconstruccion pueda
 * publicarla.
 *
 * Solo se toca cuando la seleccion era el propio owner agrupado, que es el
 * unico caso que queda colgando: si era el wrapper de contencion, ese wrapper
 * no se mueve y hay que dejar la seleccion exactamente como estaba.
 */
function handOffSelection(owner, flat) {
    if (!owner || window.selectedItem !== owner) return;
    if (typeof window.selectItem === "function") window.selectItem(flat);
}

/* =========================================================================
   TAMANO DE TEXTO: HORNEADO Y LECTURA EN VIVO
   ---------------------------------------------------------------------------
   Al escalar texto con tiradores el motor solo multiplica la matriz: fontSize
   queda en su base y el campo "Tamano" mentia (mostraba 42 aunque el texto se
   viera al doble). Dos son las piezas que faltaban:

     1. LECTURA EN VIVO (observer de "scale", mas abajo): durante el arrastre
        el campo muestra base x escala, asi el cliente ve el pt crecer mientras
        tira. Ancho/Alto ya iban en vivo por updateSelectionInfo.
     2. HORNEADO AL SOLTAR (window.EKKO_TEXT_BAKE_TAMANO, llamado por
        selection.js en onMouseUp antes de saveHistory): la escala de la matriz
        pasa a fontSize (el pt pasa a la fuente de verdad), la matriz queda
        como T·R limpia y los grupos curvados/espaciados se reconstruyen con
        el nuevo base. Sin esto, cada edicion posterior de texto nacia del
        base viejo y "volviera" al tamano chico.

   Solo se hornea cuando la escala es UNIFORME: si ancho y alto crecieron
   distinto no existe un unico pt que represente la pieza, se actualizan los
   campos y no se toca la matriz (la pieza conservaria su no uniformidad).
   Un texto espejado (escala negativa) conserva su espejo: el signo queda en
   la matriz, el pt usa el valor absoluto. */
const TEXTO_PT_MIN = 5;
/* Tope de seguridad del pt horneado. Antes era 250 y el cliente lo alcanzaba
   al agrandar un texto sobre un mockup grande: durante el arrastre la caja
   crecia sin limite y AL SOLTAR el horneado recortaba a 250, asi que la caja
   saltaba y se achicaba de golpe (medido: 920 -> 533 unidades, 431 -> 250 pt).
   Repetir el gesto desplazaba el texto hasta sacarlo del mockup. El limite
   ahora es generoso (2000 pt ~ 70 cm de em) y selection.js lo aplica TAMBIEN
   en vivo, de modo que el arrastre y el resultado final coinciden. */
const TEXTO_PT_MAX = 2000;

function esTextoHorneable(item) {
    if (!item) return false;
    if (item.className === "PointText") return true;
    const d = item.data || {};
    return Boolean(d.isText || d.isCurvedGroup === true || d.isSpacedGroup === true);
}

function tamanoBaseDeTexto(item) {
    if (item.className === "PointText" && Number(item.fontSize) > 0) return Number(item.fontSize);
    const value = Number((item.data || {}).fontSize);
    return Number.isFinite(value) && value > 0 ? value : null;
}

function tamanoEfectivoDeTexto(item) {
    const base = tamanoBaseDeTexto(item);
    if (base == null) return null;
    try {
        const m = item.globalMatrix || item.matrix;
        const sy = m ? Number(m.scaling && m.scaling.y) : 1;
        if (Number.isFinite(sy) && sy > 0) return base * sy;
    } catch (_) {}
    return base;
}

function pintarTamanoDeLista() {
    const lista = (Array.isArray(window.selectedItems) && window.selectedItems.length)
        ? window.selectedItems
        : (window.selectedItem ? [window.selectedItem] : []);
    for (const item of lista) {
        if (!esTextoHorneable(item)) continue;
        const efectivo = tamanoEfectivoDeTexto(item);
        if (efectivo != null) window.EKKO_ROTATION_CONTROLLER?.syncFontSizeInputs?.(efectivo);
    }
}

function hornearTamanoDeTexto(items) {
    const fuente = (Array.isArray(items) && items.length)
        ? items
        : (Array.isArray(window.selectedItems) && window.selectedItems.length
            ? window.selectedItems
            : (window.selectedItem ? [window.selectedItem] : []));
    let horneados = 0;
    fuente.forEach(item => {
        if (!esTextoHorneable(item)) return;
        const base = tamanoBaseDeTexto(item);
        if (base == null) return;
        const m = item.matrix; /* la PROPIA: la que el resize multiplico y la que se resetea */
        try {
            const s = m.scaling || { x: 1, y: 1 };
            const sx = Number(s.x) || 1;
            const sy = Number(s.y) || 1;
            const cos = Math.cos(Math.atan2(m.b, m.a));
            const sin = Math.sin(Math.atan2(m.b, m.a));
            const tx = m.tx;
            const ty = m.ty;
            /* Uniformidad con 1% de tolerancia; los tiradores de esquina con
               proporción bloqueada producen escalas identicas de facto. */
            const uniforme = Math.abs(Math.abs(sx) - Math.abs(sy)) <= Math.abs(sy) * 0.01 + 1e-9;
            if (!uniforme || Math.abs(Math.abs(sy) - 1) <= 1e-9) {
                /* No hornea: o la pieza no es uniforme (no hay un unico pt) o
                   la matriz ya esta limpia. Solo refresco el campo. */
                pintarTamanoDeLista();
                return;
            }
            const nuevo = Math.max(TEXTO_PT_MIN, Math.min(TEXTO_PT_MAX, Math.round(base * Math.abs(sy) * 2) / 2));
            if (item.className === "PointText") item.fontSize = nuevo;
            /* data.fontSize siempre, reflejo del nuevo base para las demas
               superficies (grupo curvado/espaciado reconstruyen desde aca). */
            item.data = { ...(item.data || {}), fontSize: nuevo };
            /* Matriz queda T·R: la escala se fue al pt. El signo guarda el
               espejo si lo hubiera. */
            const signx = sx < 0 ? -1 : 1;
            const signy = sy < 0 ? -1 : 1;
            item.matrix = new paper.Matrix(cos * signx, sin * signx, -sin * signy, cos * signy, tx, ty);
            horneados++;
            /* PointText se redibuja solo; los grupos hornean glifos y el dueno
               de esa reconstruccion es rebuildEKKOTextOwner. */
            if (item.className !== "PointText") {
                try { window.rebuildEKKOTextOwner?.(item); } catch (err) {}
            }
        } catch (err) {
            pintarTamanoDeLista();
            return;
        }
    });
    if (horneados) {
        window.paper?.view?.update?.();
        window.updateSelectionBox?.(window.selectedItem);
        window.updateSelectionInfo?.();
    }
    pintarTamanoDeLista();
    return horneados;
}

/* Limite VIVO del escalado de texto.
   El horneado al soltar recorta el pt a [TEXTO_PT_MIN, TEXTO_PT_MAX] usando
   base x escala de la matriz PROPIA. Si el arrastre no respeta esos topes, la
   caja crece mas de lo que el horneado permite y al soltar pega un salto hacia
   abajo (achique). selection.js pide estos limites UNA VEZ al agarrar el
   tirador y los aplica al factor acumulado de las esquinas, que es la unica
   ruta que hornea: asi el arrastre se detiene exactamente donde terminara la
   pieza y no hay salto. Devuelve factores acumulativos respecto del estado
   actual (1 = sin cambio). */
function limitesEscalaTexto(items) {
    const lista = (Array.isArray(items) ? items : [items]).filter(Boolean);
    let min = 0;
    let max = Infinity;
    /* Cada entrada de resizeTargets puede ser el wrapper seleccionado
       ({item}) y/o el dueno real transformado ({target}); el horneado actua
       sobre selectedItems, asi que se miran ambos. */
    const candidatos = [];
    lista.forEach(entry => {
        [entry && entry.target, entry && entry.item, entry].forEach(c => {
            if (c && !candidatos.includes(c)) candidatos.push(c);
        });
    });
    candidatos.forEach(item => {
        if (!esTextoHorneable(item)) return;
        const base = tamanoBaseDeTexto(item);
        if (base == null) return;
        let actual = 1;
        try {
            const s = item.matrix && item.matrix.scaling;
            const sy = s ? Math.abs(Number(s.y)) : 1;
            if (Number.isFinite(sy) && sy > 0) actual = sy;
        } catch (_) {}
        const ptActual = base * actual;
        if (!(ptActual > 0)) return;
        min = Math.max(min, TEXTO_PT_MIN / ptActual);
        max = Math.min(max, TEXTO_PT_MAX / ptActual);
    });
    if (!Number.isFinite(max) || max <= 0) max = Infinity;
    if (min > max) min = max;
    return { min, max };
}

let tamanoLiveFrame = null;
if (typeof window !== "undefined") {
    // Superficie publica: rotationController y contextualMenu reconstruyen y
    // consulta desde aca en vez de importar este modulo, para no abrir un ciclo
    // de imports con fusionController.
    window.rebuildEKKOTextOwner = rebuildEKKOTextOwner;
    window.applyObjectSpacing = applyObjectSpacing;
    window.EKKO_TEXT_IS_OWNER = isTextOwner;
    window.EKKO_TEXT_FONT_SIZE = textFontSize;
    /* R31: repintado de la linea del subrayado. rotationController y
       contextualMenu no pueden importar este modulo (ciclo con
       fusionController), asi que bajan por aca, igual que con isTextOwner. */
    window.EKKO_TEXT_REPAINT_UNDERLINE = repintarSubrayadoDe;
    window.toggleRotateLetters = toggleRotateLetters;
    window.editGroupText = editGroupText;
    /* Sello de version del modulo de texto. Si en la consola del cliente este
       valor no coincide con el del paquete entregado, esta probando codigo
       viejo (cache o Vercel sin actualizar). Se actualiza en cada entrega. */
    window.EKKO_TEXT_BUILD = "20261221-r31-subrayado-tipografia";    /* Superficie del tirador de curvatura. selection.js la consulta en vez de
       mantener su propia logica de arrastre: asi el unico dueno de "como se
       curva un texto" es este modulo. */
    window.EKKO_TEXT_BEND = {
        sync: syncCurveHandle,
        hitTest: bendHitTest,
        begin: beginBend,
        update: updateBend,
        end: endBend,
        clear: clearBend,
        isBending,
        radiusOf: curvatureToRadius,
        guides: drawCurveGuides,
        enterMode: enterCurveMode,
        exitMode: exitCurveMode,
        isMode: isCurveMode,
        syncInputs: syncBendInputs,
        asegurarLectura: popupBend,
        handle: () => window._ekkoCurveHandle || null
    };
    /* Las guias y el tirador se despegan del texto cuando el cliente lo mueve,
       escala o rota: quedan clavados en el lugar anterior. El controlador de
       transformaciones avisa de cada gesto, asi que se redibujan ahi, una vez
       por frame. MEDIDO: sin esto, mover el texto curvo dejaba el arco magenta
       flotando lejos de las letras. */
    window.EKKO_FUSION_CONTROLLER?.addTransformObserver?.(() => {
        if (guiaFrame) return;
        if (!isCurveMode(window.selectedItem)) return;
        guiaFrame = requestAnimationFrame(() => {
            guiaFrame = null;
            syncCurveHandle();
        });
    });
    /* El grupo espaciado movido/escalado invalida su geomBase sellada (la
       firma de matriz cambia): re-estampar para que el texto siga
       seleccionable con un clic. */
    window.EKKO_FUSION_CONTROLLER?.addTransformObserver?.(() => {
        if (guiaBaseFrame) return;
        if (!(window.selectedItem?.data?.isSpacedGroup)) return;
        guiaBaseFrame = requestAnimationFrame(() => {
            guiaBaseFrame = null;
            reestamparBaseEspaciadoPorEstado();
        });
    });
    /* Tamano (pt) EN VIVO durante el escalado con tiradores. selection.js
       notifica type:"scale" en cada paso del arrastre; aca se pinta el pt
       efectivo (base x escala de la matriz) en ctxFontSize/objFontSize, en la
       misma superficies que ya usan la barra superior y la emergente. El
       horneado real ocurre al soltar, en onMouseUp de selection.js via
       window.EKKO_TEXT_BAKE_TAMANO; el observer solo hace que el campo NO
       mienta mientras se tira. MEDIDO: sin esto el campo quedaba travado en
       42 pt aunque el altoPx duplicara. */
    window.EKKO_FUSION_CONTROLLER?.addTransformObserver?.((payload) => {
        if (payload?.type !== "scale") return;
        if (tamanoLiveFrame) return;
        tamanoLiveFrame = requestAnimationFrame(() => {
            tamanoLiveFrame = null;
            try { pintarTamanoDeLista(); } catch (err) {}
        });
    });
    /* Superficie para selection.js: hornear el tamano de letra al terminar un
       resize (antes de saveHistory, para que el snapshot ya salga horneado). */
    window.EKKO_TEXT_BAKE_TAMANO = hornearTamanoDeTexto;
    /* Superficie para selection.js: topes vivos del escalado (ver
       limitesEscalaTexto). Evitan el salto/achique al soltar el tirador. */
    window.EKKO_TEXT_LIMITES_ESCALA = limitesEscalaTexto;
}
let guiaFrame = null;
let guiaBaseFrame = null;

let loadedFontsCache = [];

// Diccionario de mapeo de alias tipográficos históricos para retrocompatibilidad absoluta
const LEGACY_FONT_ALIASES = {
    "billiejames": ["ekko_billie", "ekko_billiejames_regular"],
    "romantic": ["ekko_romantic", "ekko_romantic_sunrise"],
    "farmhouse": ["ekko_farmhouse"],
    "chocolate": ["ekko_chocolate"],
    "waltograph": ["ekko_disney", "ekko_waltograph", "ekko_waltograph42"],
    "simpson": ["ekko_simpson", "ekko_simpsonfont_demo"],
    "milk": ["ekko_milk", "ekko_milk_water"],
    "simplehandmade": ["ekko_simple"],
    "studynight": ["ekko_studynight"],
    "studyperson": ["ekko_studyperson"],
    "nostalgic": ["ekko_nostalgic"],
    "please writ": ["ekko_song"]
};

/**
 * Carga fuentes dinámicamente desde el endpoint del backend /api/fonts
 * ⚡ OPTIMIZACIÓN v7: Registro perezoso de FontFace (Lazy Loading) sin llamar a .load() de forma síncrona.
 * Esto elimina por completo el delay de 2 minutos al arrancar la página.
 */
export async function loadDynamicFonts() {
    if (loadedFontsCache.length > 0) return loadedFontsCache;

    try {
        const response = await fetch('/api/fonts');
        if (!response.ok) throw new Error("Endpoint api/fonts no disponible");
        const fontFiles = await response.json();
        if (!fontFiles || fontFiles.length === 0) {
            // Keep the editor usable in a static/local installation. The
            // fallback files are part of the repository and are also the
            // source used by the OpenType converter.
            loadedFontsCache = getBuiltinFontCatalog();
            return loadedFontsCache;
        }

        const loaded = [];
        for (const item of fontFiles) {
            let name, family, file;
            if (typeof item === 'string') {
                file = item;
                name = file.replace(/^.*[\/]/, '').replace(/\.[^/.]+$/, "");
                family = "ekko_" + name.toLowerCase().replace(/[^a-z0-9]/g, "_");
            } else if (item && typeof item === 'object') {
                name = item.name;
                family = item.family;
                file = item.file;
            } else {
                continue;
            }

            try {
                // 🚀 OPTIMIZACIÓN CLAVE (LAZY-LOADING): No descargamos la fuente de forma bloqueante conawait .load()
                // Solo creamos el objeto FontFace y lo registramos en document.fonts. El navegador la descargará
                // de forma transparente únicamente cuando el lienzo intente pintar un texto con dicha tipografía.
                const fontFace = new FontFace(family, `url(/ASSETS/fonts/${encodeURIComponent(file)})`, { display: 'swap' });
                document.fonts.add(fontFace);
                loaded.push({ name: name, family: family, file: file });

                // Registrar Alias Históricos de forma perezosa instantánea
                const lowerFile = file.toLowerCase();
                for (const [pattern, aliases] of Object.entries(LEGACY_FONT_ALIASES)) {
                    if (lowerFile.includes(pattern)) {
                        for (const alias of aliases) {
                            if (alias !== family) {
                                try {
                                    const aliasFace = new FontFace(alias, `url(/ASSETS/fonts/${encodeURIComponent(file)})`, { display: 'swap' });
                                    document.fonts.add(aliasFace);
                                } catch (aliasErr) {
                                    // Ignorar en silencio
                                }
                            }
                        }
                    }
                }
            } catch (err) {
                // Ignorar error individual de fuente
            }
        }

        if (loaded.length === 0) {
            throw new Error("Ninguna tipografía dinámica pudo registrarse.");
        }
        loaded.sort((a, b) => a.name.localeCompare(b.name));
        loadedFontsCache = loaded;
        return loaded;
    } catch (e) {
        // Static/local mode: expose the bundled catalogue instead of leaving
        // the text tools empty. The endpoint remains the preferred source.
        loadedFontsCache = getBuiltinFontCatalog();
        if (typeof window !== 'undefined') window._ekkoFontCatalogError = String(e?.message || e);
        return loadedFontsCache;
    }
}

/**
 * Puerta de entrada SERIALIZADA a la curvatura. Todo el que curva (arrastre,
 * sliders, numeros, codigo) pasa por aca: si hay un rebuild en vuelo, el pedido
 * se encola y solo corre el ultimo. Sin esto, dos rebuilds encimados dejaban
 * dos grupos vivos (duplicado).
 */
export function applyTextCurve(item, curvature, options = {}) {
    return new Promise((resolver) => {
        /* Coalescencia solo entre curvas: si lo ultimo encolado es una curva,
           se actualiza en el lugar (el ultimo valor manda) y este pedido espera
           con los demas. Si es una soldadura, se encola detras (orden real). */
        const top = curvaCola[curvaCola.length - 1];
        if (top && !top.soldar) {
            top.item = item;
            top.curvatura = curvature;
            top.opciones = options || {};
            top.espera.push(resolver);
        } else {
            curvaCola.push({ item, curvatura: curvature, opciones: options || {}, espera: [resolver] });
        }
        bombearCarril();
    });
}

/**
 * Aplica deformación curva al texto distribuyendo letras sobre un arco (estilo grabado láser)
 */
async function applyTextCurveRun(item, curvature, options = {}) {
    if (!item || item.data?.locked) return;
    /* Sin padre no hay nada que reconstruir: Paper conserva `.project` despues
       de remove() (solo quita parent), asi que chequear project no alcanza. Un
       pedido viejo sobre un objeto ya eliminado generaba basura invisible
       (grupos sueltos sin padre) o, peor, grupos duplicados en escena. */
    if (!item.parent) return null;
    if (!options.skipHistory && typeof window.saveHistory === 'function') window.saveHistory();
    const numericCurvature = Number(curvature) || 0;

    if (Math.abs(numericCurvature) < 0.1) {
        /* APPLANAR. applyTextCurve con curvatura cero deshace el arco.
           restoreFlatText cambia el owner de la escena, asi que la seleccion hay
           que entregarla al texto plano. Antes solo se hacia si la seleccion
           apuntaba EXACTAMENTE al grupo curvo: cuando apuntaba al wrapper de
           contencion, o cuando venia de otra ruta, la seleccion se quedaba
           colgando del grupo ya removido y el texto plano quedaba sin poder
           editar. Se resuelve el owner publico para no depender de cual de los
           dos este seleccionado.
           Aplanar tambien SALE del modo curva: sin curva no hay nada que
           ajustar con el punto. */
        exitCurveMode();
        if (item.data?.isCurvedGroup) {
            const owner = getPublicOwner(item) || item;
            const flatText = restoreFlatText(item, item);
            if (flatText) {
                const seleccion = window.selectedItem;
                if (seleccion === item || seleccion === owner ||
                    seleccion?.data?.publicOwnerId === owner?.id) {
                    if (typeof window.selectItem === "function") window.selectItem(flatText);
                }
                window.updateSelectionBox?.(flatText);
                paper.view.update();
            }
        }
        return;
    }

    let textString = "";
    let fontSize = 42;
    let fontFamily = "Arial";
    let fillColor = new paper.Color(0);
    let fontWeight = "normal";
    let fontStyle = "normal";
    let targetItem = item;

    if (item.data?.isCurvedGroup) {
        textString = item.data.textString || "";
        fontSize = item.data.fontSize || 42;
        fontFamily = item.data.fontFamily || "Arial";
        fillColor = item.data.fillColor || new paper.Color(0);
        fontWeight = item.data.fontWeight || "normal";
        fontStyle = item.data.fontStyle || "normal";
    } else if (item instanceof paper.PointText) {
        textString = item.content;
        fontSize = item.fontSize;
        fontFamily = item.fontFamily;
        fillColor = item.fillColor;
        fontWeight = item.fontWeight || "normal";
        fontStyle = item.fontStyle || "normal";
        item.data = item.data || {};
        item.data.textString = textString;
        item.data.fontSize = fontSize;
        item.data.fontFamily = fontFamily;
        item.data.fillColor = fillColor;
        item.data.fontWeight = fontWeight;
        item.data.fontStyle = fontStyle;
    } else if (item.data?.isSpacedGroup) {
        /* Un grupo con espaciado YA tiene el string guardado en
           data.textString, asi que la curva se aplica al TEXTO COMPLETO y no a
           uno de sus hijos.

           Antes se tomaba el primer PointText encontrado con find(), de modo
           que al curvar un texto con espaciado (cuyos hijos son PointText
           sueltos, uno por letra) se curvaba UNICAMENTE la primera letra y el
           resto quedaba recto. Reconstruir desde el string es la unica forma
           de que la curva aplique al conjunto. */
        rebuildEKKOTextOwner(item, {
            curvature: numericCurvature,
            radius: Number(options.radius) || undefined,
            hspace: options.hspace !== undefined ? Number(options.hspace) : undefined
        });
        window.updateSelectionBox?.(window.selectedItem);
        paper.view.update();
        return;
    } else {
        const textChild = item.children.map(getPublicOwner).filter(Boolean).find(c => c instanceof paper.PointText || c.data?.isCurvedGroup);
        if (textChild) {
            applyTextCurve(textChild, curvature, options);
            window.updateSelectionBox(item);
            paper.view.update();
        }
        return;
    }

    removeCurveHandle();

    const curvedGroup = new paper.Group();
    curvedGroup.data = {
        ...targetItem.data,
        isCurvedGroup: true,
        textString: textString,
        fontSize: fontSize,
        fontFamily: fontFamily,
        fillColor: fillColor,
        fontWeight: fontWeight,
        fontStyle: fontStyle,
        curvature: numericCurvature,
        radius: Number(options.radius) || (Math.abs(numericCurvature) > 0.001 ? 10000 / Math.abs(numericCurvature) : 10000),
        hspace: Number(options.hspace ?? targetItem.data?.hspace ?? 0) || 0,
        // Curved text remains editable text, not a final Text-to-Vector owner.
        isTextVector: false,
        preserveCompoundTopology: true
    };
    /* CONMUTATIVIDAD ESPACIADO/CURVAR: el sello geomBase del owner anterior
       vive en el marco del owner ANTERIOR (matriz propia excluida), y este
       grupo hereda OTRA matriz (la del texto plano, que lleva su posicion).
       Conservarlo hacia la caja de seleccion producia DOBLE TRASLACION: el
       texto se veia en su lugar pero la caja se corria al doble de la
       distancia, y solo en el orden espaciar->curvar (el orden inverso no
       arrastra sello). Sin el sello, getOwnerLocalGeometry desciende a los
       hijos (marco local puro) y el resultado es identico venga el cliente
       de un orden o del otro. */
    delete curvedGroup.data.geomBase;
    delete curvedGroup.data.__geomMatriz;

    const charCount = textString.length;
    if (charCount === 0) return;

    /* MEDIDAS REALES DE LOS GLIFOS.
       Antes el ancho del texto se estimaba con `largo * fontSize * 0.6`, una
       aproximacion que no tiene en cuenta el ancho de cada letra: "il" ocupaba
       lo mismo que "MM". Por eso unas letras quedaban pegadas y otras
       separadas, y el espaciado era incontrolable. getAdvanceWidth da el avance
       real de cada glifo. */
    const size = Number(fontSize) || 42;
    const hspace = Number(options.hspace ?? targetItem.data?.hspace ?? 0) || 0;
    const fuente = await loadFont(fontFamily).catch(() => null);
    const chars = Array.from(textString);
    /* R34: el avance viene de la fuente Regular (el catalogo no trae Bold),
       pero los glifos de la negrita sintetica se ENGROSAN a cada lado con
       emboldenDelta: sin ensanchar el avance las letras bold quedarian
       pegadas o cruzadas sobre el arco. */
    const pesoNegrita = String(fontWeight || "normal").toLowerCase();
    const esNegrita = pesoNegrita === "bold" ||
        (Number.isFinite(Number(pesoNegrita)) && Number(pesoNegrita) >= 600);
    const medidas = chars.map((ch) => {
        let advance = size * 0.6;
        try { advance = fuente?.getAdvanceWidth ? fuente.getAdvanceWidth(ch, size) : advance; } catch (_) {}
        advance = Math.abs(Number(advance) || size * 0.6);
        if (esNegrita) advance += 2 * emboldenDelta(size);
        return advance;
    });

    // Longitud total del arco: suma de avances reales mas el espaciado pedido.
    /* ESPACIADO NEGATIVO = JUNTAR LETRAS.
       El cliente necesita juntar letras para despues SOLDAR el conjunto
       (soldadura de trazos) o para cerrar una virola. Antes estaba
       prohibido por dos topes: el clamp Math.max(0, ...) de la suma, y el
       hecho de que el hueco negativo podia dejar el texto del revés. Se
       admite hasta -60% del avance promedio: mas alla las letras se
       cruzarian tanto que el orden visual se perderia. */
    const avancePromedio = medidas.length
        ? medidas.reduce((a, b) => a + b, 0) / medidas.length
        : size * 0.6;
    const minHspace = -Math.round((avancePromedio * 0.6) / (size * 0.02));
    const hspaceSeguro = Math.max(minHspace, hspace);
    /* Radio del producto para el anillo: manda el que el cliente haya
       escrito (options.radius); si no, el que derive el propio arco. */
    const radioAnillo = Math.abs(Number(options.radius) || 0) || Math.abs(Number(targetItem.data?.radius) || 0);
    /* CIERRE DE ANILLO (VIROLA).
       Con 360 el texto tiene que cerrar la circunferencia del producto: el
       hueco sobrante se REPARTE entre los pares en vez de dejar un escalon
       al final. El criterio es el del grabado láser: primero el radio del
       producto (o el que ya derive el arco) y despues la cuenta de huecos,
       que para anillo cerrado es N (uno por letra, incluido el que cierra
       entre la ultima y la primera), no N-1. */
    const esAnillo = Math.abs(Math.abs(numericCurvature) - 360) < 0.5;
    let espacioPorPar;
    let longitudTotal;
    if (esAnillo && radioAnillo > 0) {
        const circunferencia = 2 * Math.PI * radioAnillo;
        const sumaAvances = medidas.reduce((a, b) => a + b, 0);
        espacioPorPar = charCount > 0 ? (circunferencia - sumaAvances) / charCount : 0;
        longitudTotal = circunferencia;
    } else {
        espacioPorPar = hspaceSeguro * size * 0.02;
        longitudTotal = Math.max(1, medidas.reduce((a, b) => a + b, 0) + (charCount - 1) * espacioPorPar);
    }

    /* EL ANGULO ES EL VALOR MAESTRO.
       radio = longitud del arco / angulo. El cliente escribe el angulo (0 a 359)
       y el radio sale solo. Si mas adelante se toca el radio, el angulo se
       recalcula con esta misma formula: los dos nunca pueden discordar. */
    const theta = Math.abs(numericCurvature) * (Math.PI / 180);
    const haciaArriba = numericCurvature >= 0;
    const signo = haciaArriba ? 1 : -1;
    const radio = theta > 1e-6 ? (longitudTotal / theta) : Infinity;

    /* ANCLA EN MARCO OWNER-LOCAL.
       Los hijos del grupo se posicionan en marco local puro del arco (sin
       mapear por la matriz del texto), y la matriz del texto se transfiere
       ENTERA al grupo nuevo al publicar. Asi la salida es M·(arco + ancla):
         - rebuilds con mismos parametros: mismos numeros -> salida
           bit-identica, cero deriva al arrastrar;
         - el cliente MOVIO el texto: la traslacion viaja en la matriz
           transferida -> el arco viaja rigido con el objeto;
         - el cliente ROTO el texto: la rotacion viaja igual -> gira rigido.
       El ancla se guarda (data.bendAnchorLocal) con el id del padre
       (data.bendAnchorParent): mientras el padre sea el mismo se reutiliza.
       Solo se recalcula en la primera curva o si el objeto cambio de padre.
       La version anterior mapeaba por la matriz (que incluye la posicion
       fresca del PointText temporal, distinta en cada rebuild) y por eso el
       texto trepaba frame a frame. */
    const padreTarget = targetItem.parent;
    const padreId = padreTarget?.id ?? null;
    let anclaLocal = null;
    const anclaGuardada = targetItem.data?.bendAnchorLocal;
    const padreGuardado = targetItem.data?.bendAnchorParent;
    if (Array.isArray(anclaGuardada) && anclaGuardada.length === 2 &&
        anclaGuardada.every((n) => Number.isFinite(n)) &&
        padreGuardado != null && padreGuardado === padreId) {
        anclaLocal = new paper.Point(anclaGuardada[0], anclaGuardada[1]);
    } else {
        // Primera curva o reparentado: el punto del marco local que hoy cae
        // sobre el centro visible del texto (matriz completa invertida: el
        // ancla debe cumplir M·A = C).
        try {
            const cPadre = padreTarget
                ? padreTarget.globalToLocal(targetItem.bounds.center)
                : targetItem.bounds.center.clone();
            const inv = targetItem.matrix?.inverted?.() || new paper.Matrix();
            anclaLocal = cPadre.transform(inv);
        } catch (_) {
            anclaLocal = new paper.Point(0, 0);
        }
    }

    let acumulado = -longitudTotal / 2;
    for (let i = 0; i < charCount; i++) {
        const char = chars[i];
        const advance = medidas[i];
        const centroGlifo = acumulado + advance / 2;
        /* EN EL ANILLO EL ULTIMO PAR TAMBIEN CUENTA.
           En arco abierto hay N-1 huecos. En anillo cerrado (virola) el
           hueco entre la ULTIMA y la PRIMERA letra existe de verdad: es el
           que cierra la circunferencia. Sin este termino el texto dejaba un
           escalon al final y el anillo no cerraba. Como longitudTotal ya es
           la circunferencia exacta, el final de la ultima letra cae justo
           donde empezo la primera. */
        acumulado += advance + (i < charCount - 1 || esAnillo ? espacioPorPar : 0);

        // Punto sobre la circunferencia, medido desde el mas cercano al medio.
        const phi = radio < Infinity ? centroGlifo / radio : 0;
        const xLocal = radio < Infinity ? radio * Math.sin(phi) : centroGlifo;
        const yLocal = radio < Infinity ? signo * radio * (1 - Math.cos(phi)) : 0;

        const temp = new paper.PointText({
            insert: false,
            point: new paper.Point(0, 0),
            content: char,
            fontSize: size,
            fontFamily,
            fillColor,
            fontWeight,
            fontStyle,
            justification: "left"
        });
        const glyph = await textToCompoundPath(temp);
        temp.remove();
        if (!glyph) continue;
        glyph.fillRule = "evenodd";

        /* Geometria HORNEADA, no en matriz.
           textToCompoundPath devuelve el glifo con applyMatrix=false (la matriz
           la aplica el llamador una sola vez). Si se deja asi, cada glifo lleva
           su posicion y su giro en glyph.matrix, y todo lo que lee geometria
           clonando sin matriz (flattenIdentityClone, que usa la caja de
           seleccion, el alineado y las cotas) pierde la transformacion: la caja
           salia del tamano de un glifo sin girar en vez del texto curvado.
           Con applyMatrix=true, los translate/rotate de abajo se hornean en los
           segmentos y el glifo queda como cualquier otro vector de la app
           (matriz identidad, geometria final). Los movimientos/rotados reales
           van por la matriz del DUENO (fusionController), que sigue intacta. */
        glyph.applyMatrix = true;

        // Centrar el glifo sobre su avance, girarlo para que quede tangente a
        // la circunferencia y ubicarlo en el marco local del grupo.
        glyph.translate(new paper.Point(-advance / 2, 0));
        /* MODO DE GIRO DE LAS LETRAS (el "candado").
           paper.rotate() recibe GRADOS, no radianes (asi se fue el angulo: se
           pasaba phi en radianes y cada letra giraba ~1° en lugar de los 50° que
           correspondian). En el modo "letra vertical" (candado CERRADO) no se
           gira la letra: se apoya en la linea de curvado y sigue vertical. En el
           modo abierto (candado ABIERTO) se gira para quedar perpendicular al
           radio, que es el criterio del modo abierto.
           El modo se guarda en data.rotateLetters: true = girar al arco. */
        const girar = options.rotateLetters !== undefined
            ? !!options.rotateLetters
            : (targetItem.data?.rotateLetters !== false);
        if (radio < Infinity && girar) {
            glyph.rotate(signo * phi * (180 / Math.PI), new paper.Point(0, 0));
        }
        /* Posicion final en marco OWNER-LOCAL: ancla + arco. Sin mapear por la
           matriz del texto: esa matriz se transfiere ENTERA al grupo al
           publicar, y mapear tambien aca la aplicaria dos veces. */
        const posLocal = new paper.Point(xLocal, yLocal).add(anclaLocal);
        glyph.translate(posLocal);
        curvedGroup.addChild(glyph);
    }

    /* Las guias se dibujan EN VIVO desde los glifos (drawCurveGuides), no desde
       vertices guardados: la app mueve grupos a veces por matriz y a veces por
       hijos (duplicar, alinear, position=), asi que ningun marco guardado
       sobrevive a todos los flujos. Solo se guardan los escalares del estado
       para sliders y diagnostico. */
    curvedGroup.data.bendAngle = numericCurvature;
    curvedGroup.data.bendRadius = radio < Infinity ? radio : null;
    curvedGroup.data.bendSign = radio < Infinity ? signo : 0;
    curvedGroup.data.bendLength = longitudTotal;
    curvedGroup.data.bendAnchorLocal = [anclaLocal.x, anclaLocal.y];
    curvedGroup.data.bendAnchorParent = padreId;

    /* Las guias las dibuja syncCurveHandle() al final (grupo ya en escena y
       seleccionado): ver drawCurveGuides(). */

    curvedGroup.data.fillRule = "evenodd";
    curvedGroup.data.isTextVector = false;
    delete curvedGroup.data.isTextVector;

    /* El tirador NO se dibuja aqui. Antes se hacia antes de insertar el grupo en
       la escena, con lo cual el punto quedaba anclado a un owner que todavia no
       estaba en el lienzo. Se dibuja al final, cuando el owner ya vive y la
       seleccion ya lo publico: ver syncCurveHandle() al final de esta funcion. */

    const parent = targetItem.parent;
    /* La matriz del texto (rotacion/escala/posicion del cliente) se transfiere
       ENTERA al grupo: los hijos estan en marco local puro y es esta matriz la
       que los lleva al lugar correcto. Sin esto, curvar un texto rotado lo
       enderezaba.
       OJO: con applyMatrix=true (default del Group), asignar .matrix HORNEA la
       transformacion en los hijos y resetea a identidad: la transferencia se
       evaporaba y el ancla quedaba huerfana (el texto teleportaba al origen en
       el segundo rebuild). Por eso applyMatrix=false ANTES de asignar, igual
       que hace fusionController para todos los owners publicos. */
    try {
        curvedGroup.applyMatrix = false;
        if (targetItem.matrix) curvedGroup.matrix = targetItem.matrix.clone();
    } catch (_) {}
    if (parent) {
        const index = parent.children.indexOf(targetItem);
        parent.insertChild(index, curvedGroup);
    }
    targetItem.remove();

    /* R34 (SUBRAYADO + CURVAR): si el texto vive dentro de un grupo
       subrayado, la linea es GEOMETRIA HERMANA con los bounds del texto que
       acaba de salir: al reemplazarlo por el arco hay que rehacerla sobre la
       geometria nueva (mismo criterio que el hook de applyTextSpacing desde
       R31). Sin esto, subrayar y luego curvar dejaba la linea vieja. */
    repintarSubrayadoDe(curvedGroup);

    if (window.selectedItem === targetItem) {
        /* La lista se pasa EXPLICITA, no como window.selectedItems.

           commitSelectionContext(items, primary) resuelve el primario DENTRO de
           la lista: si el primario no esta en ella, se queda con el ultimo
           elemento de la lista. Al pasar window.selectedItems, que en este
           punto todavia es [targetItem] —el objeto que recien se elimino de la
           escena—, el primario caia en el texto viejo y la seleccion quedaba
           colgando de un owner que ya no existia: la caja se quedaba pegada a
           un punto fantasma y todo comando posterior (negrita, fuente, tamano)
           caia sobre un objeto invisible.

           weldText, mas abajo en este mismo archivo, ya lo hacia bien con
           commitSelection(resultPath, [resultPath]). Esta era la excepcion. */
        /* El modo sigue al owner nuevo ANTES del commit: commitSelection
           refresca el menu en forma sincronica, y ese refresh saldria del modo
           si el id todavia apuntara al owner viejo. */
        transferCurveMode(targetItem, curvedGroup);
        window.commitSelection?.(curvedGroup, [curvedGroup]);
        window.updateSelectionBox(curvedGroup);
    }
    /* El tirador se dibuja al final, cuando el owner ya esta en la escena y la
       seleccion lo apunta. syncCurveHandle() es idempotente: si el punto ya
       apunta a este owner no lo vuelve a crear, asi que durante un arrastre no
       parpadea. */
    syncCurveHandle();
    paper.view.update();
}

/**
 * Alterna el modo de giro de las letras al curvar.
 *
 * Cerradura (candado CERRADO): la letra queda vertical pero apoyada sobre la
 * linea de curvado, que se arquea. Es la forma extrema de "apoyar el texto en el
 * piso curvo": cada glifo mantiene su eje vertical propio.
 *
 * Candado ABIERTO (por defecto): cada letra se gira para quedar PERPENDICULAR a
 * la linea del radio, que es exactamente como lo hace el modo curvado.
 *
 * En ambos casos la linea de curvado y el espaciado son los mismos; solo cambia
 * la orientacion de cada glifo.
 */
/* Edita un texto CURVADO o ESPACIADO como si fuera texto normal.
   Se crea un PointText temporal con las mismas propiedades, se abre el editor
   inline sobre él (se oculta el grupo), y al confirmar se escribe el nuevo
   string en data.textString y se reconstruye la curvatura. El grupo nunca se
   convierte en vector: sigue siendo "texto curvado", como en los editores comunes o en
   de curvado. */
export function editGroupText(owner) {
    if (!owner || owner.data?.locked) return;
    const data = owner.data || {};
    if (typeof window.startTextEditing !== 'function') return;
    if (typeof window.saveHistory === 'function') window.saveHistory();

    const mock = new paper.PointText({
        point: owner.bounds.center,
        content: data.textString || '',
        fontSize: data.fontSize || 42,
        fontFamily: data.fontFamily,
        fillColor: data.fillColor,
        fontWeight: data.fontWeight,
        fontStyle: data.fontStyle,
        justification: 'center'
    });
    mock.data = { isTempEditorMock: true, editHostOwnerId: owner.id };

    const parent = owner.parent || paper.project.activeLayer;
    parent.addChild(mock);
    const visibleAntes = owner.visible;
    owner.visible = false;

    window.textEditOnComplete = (temp, saved) => {
        window.textEditOnComplete = null;
        owner.visible = visibleAntes;
        try { temp.remove(); } catch (_) {}
        const text = saved ? String(temp.content || '').trim() : '';
        if (saved && text) {
            owner.data = { ...(owner.data || {}), textString: text };
            rebuildEKKOTextOwner(owner, {});
        } else if (saved && !text) {
            owner.remove();
            if (typeof window.deselectItem === 'function') window.deselectItem();
            return;
        }
        if (typeof window.updateSelectionBox === 'function') window.updateSelectionBox(owner);
        paper.view.update();
    };
    window.startTextEditing(mock);
}

export function toggleRotateLetters() {
    const owner = resolveTextTarget(window.selectedItem || window.selectedItems?.[0]);
    if (!owner) return;
    if (typeof window.saveHistory === 'function') window.saveHistory();
    const actual = owner.data?.rotateLetters !== false;
    const siguiente = !actual;
    owner.data = { ...(owner.data || {}), rotateLetters: siguiente };
    if (owner.className !== "PointText") {
        /* Ya curvado: rebuild sin pedir estado de nuevo; el modo se toma de
           owner.data porque applyTextCurve lo lee cuando no viene en options. */
        rebuildEKKOTextOwner(owner, { skipHistory: true });
    } else {
        const angulo = Number(owner.data?.curvature) || 0;
        if (Math.abs(angulo) >= 0.1) {
            applyTextCurve(owner, angulo, { skipHistory: true });
        }
    }
    paper.view.update();
}

export function restoreFlatText(item, curvedGroup, keepAnchor = false) {
    const textStr = curvedGroup.data.textString || "Texto";
    /* EL ANCLA ES LA LINEA BASE, NO EL BORDE INFERIOR. bottomCenter del grupo
       cae por debajo de la linea base (el renglon reserva descuento para la
       g, la j, la coma), y cada ciclo de espaciar -> aplanar -> volver a
       espaciar bajaba el texto ese descuento OTRA VEZ: arrastrar la barra de
       espaciado lo "corrria" hacia abajo en vivo. Para un grupo espaciado el
       renglon verdadero esta guardado en las letras mismas: los hijos son
       PointText con la linea base en su point.y. El centro horizontal sale
       del recorrido de la primera a la ultima letra. */
    let ancla = null;
    try {
        if (curvedGroup.data.isSpacedGroup && !curvedGroup.data.isCurvedGroup) {
            const letras = (curvedGroup.children || []).filter(c => c.className === "PointText");
            if (letras.length) {
                const x0 = letras[0].bounds.left;
                const x1 = letras[letras.length - 1].bounds.right;
                ancla = new paper.Point((x0 + x1) / 2, letras[0].point.y);
            }
        }
    } catch (_) {}
    const flatText = new paper.PointText({
        point: ancla || curvedGroup.bounds.bottomCenter,
        content: textStr,
        fontSize: curvedGroup.data.fontSize || 42,
        fontFamily: curvedGroup.data.fontFamily || "Arial",
        fillColor: curvedGroup.data.fillColor || new paper.Color(0),
        fontWeight: curvedGroup.data.fontWeight || "normal",
        fontStyle: curvedGroup.data.fontStyle || "normal",
        justification: "center"
    });
    flatText.data = { ...curvedGroup.data, isCurvedGroup: false, isTextVector: false };
    delete flatText.data.isTextVector;
    delete flatText.data.curvature;
    delete flatText.data.radius;
    /* CONMUTATIVIDAD ESPACIADO/CURVAR: el plano NO hereda el sello geomBase
       del grupo. Ese sello vive en el marco del grupo (matriz propia
       excluida), y el PointText guarda su posicion EN la matriz propia (ver
       mas abajo): conservarlo hacia la caja de seleccion producia doble
       traslacion al curvar un texto espaciado (la caja se corria al doble
       de la distancia). Un PointText plano se hit-testea bien sin sello. */
    delete flatText.data.geomBase;
    delete flatText.data.__geomMatriz;
    /* La matriz del grupo (rotacion/escala del cliente) pasa al texto plano.
       Sin esto, cada rebuild perdia la rotacion: el arco se reconstruia sin
       girar aunque el cliente lo hubiera rotado antes de curvar. La posicion
       (point) se mantiene donde estaba: solo viaja la orientacion. */
    try {
        if (curvedGroup.matrix && !curvedGroup.matrix.isIdentity()) {
            flatText.matrix = curvedGroup.matrix.clone();
        }
    } catch (_) {}
    /* Un texto plano no es un grupo: ni curvado ni espaciado. Antes solo se
       limpiaba isCurvedGroup, asi que al aplanar un texto con espaciado el
       PointText nuevo conservaba isSpacedGroup, y al volver a curvarlo el
       grupo resultante llevaba las dos marcas a la vez. applyTextCurve y
       applyTextSpacing decide por la primera que encuentran, asi que el
       resultado era correcto por casualidad y no por diseno. */
    delete flatText.data.isSpacedGroup;
    /* El ancla solo sobrevive si se va a re-curvar enseguida (rebuild): un
       aplanado definitivo la borra, asi que si el cliente mueve el texto
       recto y vuelve a curvar, el arco se centra donde esta ahora y no salta
       al pasado. */
    if (!keepAnchor) {
        delete flatText.data.bendAnchorLocal;
        delete flatText.data.bendAnchorParent;
    }
    /* El subrayado es una linea aparte que cuelga del grupo. Si el owner que
       se aplana venia de ahi, el PointText plano se encontraria con una marca
       de subrayado sin la linea que la respalda. rebuildEKKOTextOwner rechaza
       esa combinacion antes de llegar aca; esto es la red de seguridad. */
    delete flatText.data.isUnderlinedGroup;

    const parent = curvedGroup.parent;
    if (parent) {
        const index = parent.children.indexOf(curvedGroup);
        parent.insertChild(index, flatText);
    }
    /* El tirador no se borra aca. Se rehace al final contra el owner que quedo
       vivo. Borrarlo solo dejaba el texto plano sin punto para arrastrar, que es
       justo el estado en el que mas hace falta. */
    curvedGroup.remove();
    return flatText;
}

function removeCurveHandle() {
    removeCurveGuides();
    const handle = typeof window !== 'undefined' ? window._ekkoCurveHandle : null;
    if (handle?.project) {
        try { handle.remove(); } catch (e) {}
    }
    if (typeof window !== 'undefined') window._ekkoCurveHandle = null;
}

/* Las guias comparten el ciclo de vida del tirador: se dibujan y se borran
   juntas, y solo existen si el texto esta curvado (ver syncCurveHandle). */
function removeCurveGuides() {
    const guias = typeof window !== 'undefined' ? window._ekkoCurveGuides : null;
    if (Array.isArray(guias)) {
        guias.forEach(g => { try { if (g?.project) g.remove(); } catch (_) {} });
    }
    if (typeof window !== 'undefined') window._ekkoCurveGuides = null;
}

/**
 * Dibuja las guias de curvado en la capa de overlay, ajustadas EN VIVO a los
 * glifos: circulo por los centros del primer/medio/ultimo glifo.
 *
 * No usa vertices guardados a proposito: la app transforma grupos a veces por
 * matriz y a veces por hijos (duplicar, alinear, position=), y ningun marco
 * guardado sobrevive a todos los flujos. El ajuste en vivo siempre coincide
 * con lo que se ve, ante cualquier transformacion.
 *
 * Casi-recto (radio enorme): se dibuja la cuerda recta y no hay linea de
 * radio (no hay centro). Un solo glifo: solo el eje.
 */
export function drawCurveGuides(owner) {
    removeCurveGuides();
    if (!owner?.project) return null;
    const size = Number(owner.data?.fontSize) || Number(owner.fontSize) || 42;
    const alcance = Math.max(size * 3, 120);
    const capa = bendHandleLayer();
    const creadas = [];
    const armar = (vertices, estilo) => {
        if (!Array.isArray(vertices) || vertices.length < 2) return null;
        const trazo = new paper.Path({ insert: false });
        vertices.forEach(p => trazo.add(p));
        trazo.strokeColor = estilo.color;
        /* Grosor fijo en proyecto, igual que el punto: escala con el zoom. */
        trazo.strokeWidth = estilo.ancho;
        if (estilo.dash) trazo.dashArray = estilo.dash;
        trazo.data = { isBendGuide: true, isHandle: true, noOutput: true,
            curveOwnerId: owner.id };
        capa.addChild(trazo);
        creadas.push(trazo);
        return trazo;
    };
    const guardar = () => {
        if (typeof window !== 'undefined') window._ekkoCurveGuides = creadas;
        return creadas;
    };
    /* Regla uniforme: bounds.center esta en marco del PADRE del item medido,
       asi que se mapea con ESE padre. Para glifos el padre es el grupo (lleva
       la rotacion/posicion); para texto recto es la capa o el wrapper. */
    const aProyecto = (it) => {
        if (!it) return null;
        try {
            const c = it.bounds.center.clone();
            const mp = it.parent;
            return mp?.localToGlobal ? mp.localToGlobal(c) : c;
        } catch (_) { return null; }
    };

    /* Texto RECTO en modo: guias de referencia rectas (el radio es recto en
       principio). Eje por el medio perpendicular al texto, y linea base
       horizontal a lo largo del texto. Todo mapeado a proyecto (ver abajo). */
    if (owner.className === "PointText" && !owner.data?.isCurvedGroup) {
        let dir;
        try {
            const m = owner.globalMatrix || owner.matrix;
            dir = new paper.Point(m.a, m.b);
        } catch (_) { dir = new paper.Point(1, 0); }
        if (dir.length < 1e-6) dir = new paper.Point(1, 0);
        dir = dir.normalize();
        const normal = new paper.Point(-dir.y, dir.x);
        let mid;
        try {
            mid = aProyecto(owner);
            if (!mid) return guardar();
        }
        catch (_) { return guardar(); }
        const medioAncho = (Number(owner.bounds.width) || size * 2) / 2;
        /* El ancho en marco padre escala por la matriz al pasar a proyecto:
           se mide con dos puntos para no asumir escala 1. */
        let anchoProy = medioAncho;
        try {
            if (owner.parent?.localToGlobal) {
                const a = owner.parent.localToGlobal(new paper.Point(-medioAncho, 0));
                const b = owner.parent.localToGlobal(new paper.Point(medioAncho, 0));
                anchoProy = a.getDistance(b) / 2;
            }
        } catch (_) {}
        armar([mid.add(normal.multiply(-alcance)), mid.add(normal.multiply(alcance))],
            { color: 'rgba(37,99,235,0.55)', ancho: 1.5, dash: [4, 4] });
        armar([mid.add(dir.multiply(-anchoProy)), mid.add(dir.multiply(anchoProy))],
            { color: 'rgba(214,0,127,0.45)', ancho: 1.8 });
        return guardar();
    }

    const glifos = Array.from(owner.children || []).filter(c =>
        c && !c.data?.isBendGuide && (c.className === "CompoundPath" || c.className === "Path"));
    if (!glifos.length) return guardar();

    const c0 = aProyecto(glifos[0]);
    const c1 = aProyecto(glifos[glifos.length - 1]);
    if (!c0 || !c1) return null;
    const midCuerda = c0.add(c1).divide(2);

    // Eje del tirador: perpendicular a la cuerda por el medio. Es la recta por
    // la que se mueve el punto azul.
    let direccion = c1.subtract(c0);
    if (direccion.length < 1e-6) {
        try {
            const m = owner.globalMatrix || owner.matrix;
            direccion = new paper.Point(m.a, m.b);
        } catch (_) { direccion = new paper.Point(1, 0); }
        if (direccion.length < 1e-6) direccion = new paper.Point(1, 0);
    }
    direccion = direccion.normalize();
    const normal = new paper.Point(-direccion.y, direccion.x);
    armar([midCuerda.add(normal.multiply(-alcance)), midCuerda.add(normal.multiply(alcance))],
        { color: 'rgba(37,99,235,0.55)', ancho: 1.5, dash: [4, 4] });

    if (glifos.length < 2) {
        return guardar();
    }

    // Ajuste de circulo por primer/medio/ultimo glifo (ya en proyecto).
    const cm = aProyecto(glifos[Math.floor(glifos.length / 2)]) || midCuerda;
    const centroArco = circuncentro(c0, cm, c1);
    if (!centroArco || centroArco.radio > 1e6) {
        // Casi recto: la cuerda ES la linea de curvado; no hay centro ni radio.
        armar([c0, c1], { color: 'rgba(214,0,127,0.45)', ancho: 1.8 });
    } else {
        const C = centroArco.punto;
        const R = centroArco.radio;
        const ang = (p) => Math.atan2(p.y - C.y, p.x - C.x);
        let a0 = ang(c0), a1 = ang(c1), am = ang(cm);
        // Recorrer de a0 a a1 pasando por am (el lado correcto del circulo).
        const TAU = Math.PI * 2;
        const norm = (a) => ((a % TAU) + TAU) % TAU;
        let n0 = norm(a0), n1 = norm(a1), nm = norm(am);
        const vaPorDerecha = ((nm - n0 + TAU) % TAU) <= ((n1 - n0 + TAU) % TAU);
        const pasos = 32;
        const pts = [];
        for (let j = 0; j <= pasos; j++) {
            const t = vaPorDerecha
                ? n0 + (((n1 - n0 + TAU) % TAU) * j) / pasos
                : n0 - (((n0 - n1 + TAU) % TAU) * j) / pasos;
            pts.push(new paper.Point(C.x + R * Math.cos(t), C.y + R * Math.sin(t)));
        }
        armar(pts, { color: 'rgba(214,0,127,0.65)', ancho: 1.8 });
        // Linea del radio: del centro al medio del arco.
        const medioArco = pts[Math.floor(pts.length / 2)];
        armar([C, medioArco], { color: 'rgba(5,150,105,0.75)', ancho: 1.6, dash: [6, 4] });
    }
    return guardar();
}

/* Circuncentro de tres puntos. null si son colineales. */
function circuncentro(p0, p1, p2) {
    const d = 2 * (p0.x * (p1.y - p2.y) + p1.x * (p2.y - p0.y) + p2.x * (p0.y - p1.y));
    if (Math.abs(d) < 1e-9) return null;
    const q0 = p0.x * p0.x + p0.y * p0.y;
    const q1 = p1.x * p1.x + p1.y * p1.y;
    const q2 = p2.x * p2.x + p2.y * p2.y;
    const cx = (q0 * (p1.y - p2.y) + q1 * (p2.y - p0.y) + q2 * (p0.y - p1.y)) / d;
    const cy = (q0 * (p2.x - p1.x) + q1 * (p0.x - p2.x) + q2 * (p1.x - p0.x)) / d;
    const punto = new paper.Point(cx, cy);
    return { punto, radio: punto.getDistance(p0) };
}

/* =========================================================================
   TIRADOR DE CURVATURA — ESTILO CURVADO
   ---------------------------------------------------------------------------
   Curvaterra: se selecciona un texto, aparece un punto azul, se arrastra hacia
   arriba o abajo y el texto se arquea. Doble clic en el punto y vuelve a recto.

   MEDIDO, lo que hacia EKKO antes:

     - El punto SOLO se creaba cuando el texto ya estaba curvado. Con texto plano
       no habia NADA que agarrar, que es justo el gesto con el que se empieza. No
       se podia entrar al estado curvo arrastrando: habia que apretar el boton.
     - El arrastre guardaba una referencia de Paper al owner. applyTextCurve
       REEMPLAZA el owner (saca el viejo y mete el nuevo), asi que desde el
       segundo frame la referencia estaba desconectada de la escena y el arrastre
       no continuaba. Verificado: owner_en_escena = false tras 5 frames.
     - applyTextCurve es async (una pasada de OpenType por glifo) y el arrastre lo
       llamaba en cada evento: docenas de reconstrucciones encimadas y el texto se
       atrasaba respecto del puntero.

   La solucion es NO guardar el owner. Durante el arrastre manda el VALOR de la
   curvatura y el owner se resuelve SIEMPRE desde la seleccion actual, que es la
   unica referencia que sobrevive porque applyTextCurve la publica. Ademas se
   coalesce a una reconstruccion por frame.
   ========================================================================= */

/** Radio del arco, en unidades de lienzo, que corresponde a una curvatura. */
export function curvatureToRadius(curvature) {
    const c = Math.abs(Number(curvature) || 0);
    if (c < 0.001) return Infinity;
    return 10000 / c;
}

function bendHandleLayer() {
    return paper.project.layers?.find(layer => layer.data?.isOverlayLayer) || paper.project.activeLayer;
}

/**
 * Crea el tirador para el owner dado.
 *
 * El tirador es OVERLAY: vive en la capa de overlays y nunca es hijo del texto,
 * para no contaminar los bounds, el hit-test ni el export.
 */
export function drawBlueCurveHandle(group) {
    removeCurveHandle();
    if (!group || !group.bounds) return null;

    const bounds = group.bounds;
    /* Radio FIJO EN PROYECTO: el punto escala con el zoom (al acercar se agranda,
       al alejar se achica), como el resto de la geometria. Pedido del cliente:
       con tamano fijo en pantalla el punto quedaba desproporcionado respecto
       del texto al hacer zoom. */
    const radio = 7;
    const separacion = 20;
    const handle = new paper.Path.Circle({
        center: new paper.Point(bounds.center.x, bounds.bottom + separacion),
        radius: radio,
        fillColor: '#00d2ff',
        strokeColor: '#007bff',
        strokeWidth: 1.5
    });
    handle.data = {
        isCurveHandle: true,
        isHandle: true,
        isBendHandle: true,
        curveOwnerId: group.id
    };
    bendHandleLayer().addChild(handle);
    handle.bringToFront();
    if (typeof window !== 'undefined') window._ekkoCurveHandle = handle;
    return handle;
}

/**
 * Deja el tirador como corresponde: si hay texto seleccionado el punto esta; si
 * no, no esta.
 *
 * Se llama en cada cambio de seleccion. Antes el punto solo aparecia sobre texto
 * ya curvado, y el gesto curvado (agarrar el punto y arrastrar) no existia.
 */
export function syncCurveHandle() {
    /* Id obsoleto: el owner salio de escena sin pasar por aplanar (borrado,
       deshacer, vectorizado). Sin esta limpieza el modo quedaria apuntando a
       un id muerto. */
    if (typeof window !== 'undefined' && window._ekkoCurveModeOwnerId != null) {
        let vivo = null;
        try { vivo = paper.project.getItem({ id: window._ekkoCurveModeOwnerId }); } catch (_) {}
        if (!vivo || !vivo.project) window._ekkoCurveModeOwnerId = null;
    }
    const raw = window.selectedItem ||
        (Array.isArray(window.selectedItems) && window.selectedItems.length
            ? window.selectedItems[window.selectedItems.length - 1]
            : null);
    const owner = raw?.data?.clipGroup ? (getPublicOwner(raw) || raw) : raw;
    if (!isTextOwner(owner)) {
        removeCurveHandle();
        return null;
    }
    /* El punto existe SOLO dentro del modo curva (ver MODO CURVA arriba).
       Ni en texto recto sin modo, ni al re-seleccionar sin haber apretado el
       boton. */
    if (!isCurveMode(owner)) {
        removeCurveHandle();
        return null;
    }
    /* ORDEN IMPORTANTE: primero el tirador, despues las guias.
       drawBlueCurveHandle() arranca con removeCurveHandle(), y ese tambien
       borra las guias (comparten ciclo de vida). Al revés, las guias se
       creaban y se eliminaban en el mismo frame y nunca se veian
       (medido: _ekkoCurveGuides vacio con el punto azul dibujado). */
    const handle = drawBlueCurveHandle(owner);
    drawCurveGuides(owner);
    return handle;
}

/** Devuelve el owner si el punto agarra el tirador; null si no. */
export function bendHitTest(point) {
    const handle = window._ekkoCurveHandle;
    if (!handle?.project || !point) return null;
    const owner = paper.project.getItem({ id: handle.data.curveOwnerId });
    if (!owner) return null;
    /* El radio se lee de los BOUNDS, no de handle.radius.
       MEDIDO: paper.Path.Circle no guarda `radius` como propiedad (el circulo
       son 4 segmentos), asi que handle.radius es undefined. Con el undefined la
       tolerancia salia NaN y hitTest devolvia null SIEMPRE: el punto azul se
       veia pero era imposible de agarrar con el mouse. Los bounds no dependen de
       como se haya construido la figura. */
    const radio = (Number(handle.bounds?.width) || 12) / 2;
    const tolerance = Math.max(14 / paper.view.zoom, radio * 2.2);
    const hit = handle.hitTest(point, { fill: true, stroke: true, tolerance });
    return hit ? owner : null;
}

/* =========================================================================
   MODO CURVA
   ---------------------------------------------------------------------------
   El punto azul y las guias existen SOLO dentro del modo curva, que se entra
   con el boton "Curvar Texto". El boton NUNCA modifica la geometria: con texto
   recto entra al modo y el texto sigue recto (angulo 0, guias rectas de
   referencia); con texto ya curvado entra al modo con los valores actuales.
   El segundo clic sale del modo conservando la curva. Aplanar es doble clic en
   el punto o angulo 0: eso tambien sale del modo.

   Sin modo no hay punto, y sin punto no hay gesto indefinido: antes el punto
   aparecia sobre texto recto y arrastrarlo empezaba una curva que nadie pidio.
   ========================================================================= */

/** Activa el modo curva para el owner dado. No toca la geometria. */
export function enterCurveMode(owner) {
    let o = owner || window.selectedItem ||
        (Array.isArray(window.selectedItems) && window.selectedItems.length
            ? window.selectedItems[window.selectedItems.length - 1] : null);
    /* En productos con mockup la seleccion es el wrapper de contencion, no el
       texto: se resuelve el owner publico, que es el que lleva el id del modo
       y el que dibuja el punto. */
    if (o?.data?.clipGroup) o = getPublicOwner(o) || o;
    if (!isTextOwner(o)) return false;
    /* Sin saveHistory a proposito: entrar al modo no cambia geometria, y un
       paso de historial sin cambios haria que Ctrl+Z pareciera no hacer nada. */
    if (typeof window !== 'undefined') window._ekkoCurveModeOwnerId = o.id;
    syncCurveHandle();
    syncBendInputs();
    window.updateSelectionBox?.(window.selectedItem || o);
    window.updateContextualMenu?.(window.selectedItem || o);
    if (typeof paper !== "undefined") paper.view?.update?.();
    return true;
}

/** Sale del modo curva conservando la geometria tal cual esta. */
export function exitCurveMode() {
    if (typeof window !== 'undefined') window._ekkoCurveModeOwnerId = null;
    removeCurveHandle();
    if (typeof paper !== "undefined") paper.view?.update?.();
}

/** true si el modo curva esta activo para ese owner. */
export function isCurveMode(owner) {
    if (typeof window === 'undefined') return false;
    const id = window._ekkoCurveModeOwnerId;
    if (id == null || !owner) return false;
    const o = owner.data?.clipGroup ? (getPublicOwner(owner) || owner) : owner;
    return o.id === id;
}

/** El modo sigue al owner cuando una reconstruccion lo reemplaza. */
function transferCurveMode(oldOwner, newOwner) {
    if (typeof window === 'undefined') return;
    if (window._ekkoCurveModeOwnerId != null && oldOwner &&
        window._ekkoCurveModeOwnerId === oldOwner.id && newOwner) {
        window._ekkoCurveModeOwnerId = newOwner.id;
    }
}

let bendState = null;
let bendPending = null;
let bendFrame = null;

const BEND_MAX = 359;
const BEND_SENS_MIN_ANCHO = 90; // textos mas chicos que esto usan esta base (evita tirador imposible de afinar)

/**
 * Comienza el arrastre. NO guarda el owner a proposito: se resuelve en cada
 * frame desde la seleccion, que es lo unico que sobrevive a la reconstruccion.
 */
export function beginBend(point) {
    let owner = window.selectedItem;
    if (owner?.data?.clipGroup) owner = getPublicOwner(owner) || owner;
    if (!isTextOwner(owner)) {
        /* Fallback: el modo curva recuerda a que owner pertenece el tirador.
           Si la seleccion se perdio (p.ej. quedo en una letra interna), igual
           se puede arrancar el arrastre en vez de cortar la interaccion. */
        const modoId = window._ekkoCurveModeOwnerId;
        if (modoId != null) {
            const layer = paper.project.layers?.find(l => l.name === "designLayer") || paper.project.activeLayer;
            const candidato = layer?.children?.find?.(c => c.id === modoId);
            if (candidato && isTextOwner(candidato)) {
                window.selectItem?.(candidato);
                owner = candidato;
            }
        }
    }
    if (!isTextOwner(owner)) return false;
    const curvaturaInicial = Number(owner.data?.curvature) || 0;
    const ancho = Number(owner.bounds?.width) || 0;
    bendState = {
        inicioY: point.y,
        inicioX: point.x,
        ultimoX: point.x,
        ultimoY: point.y,
        curvaturaInicial,
        // Sensibilidad RELATIVA al texto: arrastrar el ancho completo = 180°.
        // Asi un texto de 10mm y uno de 100mm se sienten igual.
        sens: 180 / Math.max(ancho, BEND_SENS_MIN_ANCHO),
        // El signo lo fija la PRIMERA direccion del arrastre cuando el texto
        // arranca recto. Antes se usaba `|| 20`, que inventaba una curvatura
        // inicial: desde texto plano, arrastrar hacia abajo no producia nada
        // util porque el signo ya venia fijado en positivo.
        movido: false
    };
    window.dragging = false;
    window._mouseDragOccurred = true;
    return true;
}

/** Mueve el ancla del arco siguiendo al dedo (solo vertical, 1:1 en proyecto).
 *  El punto medio del texto baja/sube con el tirador en vez de quedar clavado.
 *  El delta se mapea con la parte LINEAL de la matriz (sin traslacion): mapear
 *  con la matriz completa sumaba cientos de unidades por frame y el texto
 *  teleportaba (medido: -1681px en 6 frames). */
function moverAncla(owner, dyProyecto) {
    if (!owner || !dyProyecto) return;
    const d = owner.data?.bendAnchorLocal;
    if (!Array.isArray(d) || d.length !== 2) return;
    try {
        const m = owner.matrix;
        let dx = 0, dy = dyProyecto;
        if (m) {
            const det = m.a * m.d - m.b * m.c;
            if (Math.abs(det) > 1e-9) {
                dx = (m.d * 0 - m.c * dyProyecto) / det;
                dy = (-m.b * 0 + m.a * dyProyecto) / det;
            }
        }
        const a = new paper.Point(d[0], d[1]).add(new paper.Point(dx, dy));
        owner.data = { ...(owner.data || {}), bendAnchorLocal: [a.x, a.y] };
    } catch (_) {}
}

/* R24 (queja: "se traba y luego no puedo volver a seleccionar"): el ancla
   seguía al dedo 1:1 SIN LÍMITE. MEDIDO en runtime: arrastrar el tirador de
   curvatura hacia arriba hasta la cinta movía el texto fuera del mockup (el
   clipGroup lo recorta) y fuera del lienzo (quedaba DETRÁS de la cinta): el
   cliente veía el texto desaparecer y ya no podía volver a seleccionarlo,
   porque los puntos de clic caían en la cinta. El límite es el rect del
   mockup —el área de impresión, que es exactamente lo que el clip dejaba
   ver— o, sin mockup, el rect visible del lienzo. Solo limita el DELTA: un
   arrastre que cabe en el área se siente idéntico al de antes. */
function limitarSeguirY(owner, dy) {
    if (!dy) return dy;
    const area = (window.currentMockup && window.currentMockup.bounds)
        || (typeof paper !== "undefined" && paper.view && paper.view.bounds);
    const b = owner && owner.bounds;
    if (!area || !b || !b.height || !area.height) return dy;
    const mitad = Math.min(b.height / 2, area.height / 2);
    const centro = b.center;
    const min = (area.top + mitad) - centro.y;
    const max = (area.bottom - mitad) - centro.y;
    if (min > max) return 0;
    return Math.max(min, Math.min(max, dy));
}

/* Carril SERIALIZADO de operaciones geometricas de texto, GLOBAL.
   MEDIDO: 6 applyTextCurve concurrentes dejaban 6 grupos huerfanos en escena
   (el "texto duplicado"): cada rebuild eliminaba al anterior... que ya no
   estaba, asi que el remove() no eliminaba nada y todos quedaban vivos.
   Y vectorizar mientras un rebuild volaba dejaba el vector sin seleccion.
   Aca hay maximo UN trabajo en vuelo y una COLA en orden (no se pierde nada:
   cada pedido resuelve su promesa). Las curvas se coalescen (solo el ultimo
   valor); la soldadura siempre corre (es final). */
let curvaEnVuelo = null;
const curvaCola = [];

function bombearCarril() {
    if (curvaEnVuelo) return;
    const trabajo = curvaCola.shift();
    if (!trabajo) return;
    /* Si el item quedo sin padre (un rebuild anterior lo reemplazo mientras
       este pedido esperaba), se redirige a la seleccion viva en vez de
       descartar: si no, un slider movido rapido terminaba en un valor viejo
       porque los pedidos intermedios caian sobre objetos muertos. Solo si hay
       seleccion en escena; si no, se descarta sin ruido. No aplica a soldadura:
       vectorizar un objeto muerto no tiene sentido. */
    if (!trabajo.soldar && !trabajo.item?.parent) {
        const sel = window.selectedItem;
        if (!sel?.parent) return;
        trabajo.item = sel;
    }
    curvaEnVuelo = Promise.resolve()
        .then(() => trabajo.soldar
            ? weldTextRun(trabajo.item)
            : applyTextCurveRun(trabajo.item, trabajo.curvatura, trabajo.opciones))
        .catch(() => null)
        .then((salida) => {
            trabajo.espera.forEach((resolver) => { try { resolver(salida); } catch (_) {} });
            curvaEnVuelo = null;
            if (curvaCola.length) bombearCarril();
        });
}

function carrilVacio() {
    return (curvaEnVuelo || Promise.resolve()).then(() => {
        if (curvaCola.length) return carrilVacio();
        return null;
    });
}

/* (Eliminada la bomba anterior: el carril global bombearCarril la reemplaza.
   Quedaba como codigo muerto que referenciaba bendFlying, ya borrado.) */

/** Traduce la posicion del puntero a curvatura objetivo. */
export function updateBend(point) {
    if (!bendState) return false;
    const deltaY = point.y - bendState.inicioY;
    const deltaX = point.x - bendState.inicioX;
    const distancia = Math.sqrt(deltaY * deltaY + deltaX * deltaX);
    if (distancia > 1) bendState.movido = true;

    /* Angulo CONTINUO desde el desplazamiento neto: bajar el dedo (deltaY>0,
       Y crece hacia abajo) resta angulo (convexo), subirlo lo suma (concavo).
       Asi el signo siempre coincide con el lado donde esta el dedo, incluso si
       cruza al otro lado a mitad del arrastre o si ajusta una curva existente.
       Antes el signo se fijaba una vez y un cruce de lado daba el arco al reves. */
    const angulo = Math.max(-BEND_MAX, Math.min(BEND_MAX,
        bendState.curvaturaInicial - deltaY * bendState.sens));
    // seguirY: lo que se movio el dedo desde el ultimo evento (1:1).
    const seguirY = point.y - bendState.ultimoY;
    bendState.ultimoX = point.x;
    bendState.ultimoY = point.y;
    bendPending = { valor: angulo, seguirY };

    /* El carril global (ver bombearCarril) serializa los rebuilds: por mas
       rapido que lleguen los eventos, nunca hay dos reconstrucciones
       superpuestas (eso dejaba grupos duplicados). Aca solo se coalesce a un
       pedido por frame. */
    if (bendFrame) return true;
    bendFrame = requestAnimationFrame(() => {
        bendFrame = null;
        const trabajo = bendPending;
        bendPending = null;
        if (!trabajo) return;
        const owner = window.selectedItem;
        if (!isTextOwner(owner)) return;
        if (trabajo.seguirY) moverAncla(owner, limitarSeguirY(owner, trabajo.seguirY));
        Promise.resolve(applyTextCurve(owner, trabajo.valor, { skipHistory: true }))
            .then(() => {
                syncCurveHandle();
                syncBendInputs();
                paper.view.update();
            })
            .catch(() => null);
    });
    return true;
}

/** Cierra el arrastre y deja un solo paso de historial. */
export function endBend() {
    if (bendFrame) {
        cancelAnimationFrame(bendFrame);
        bendFrame = null;
    }
    if (!bendState && !bendPending && !curvaEnVuelo) return false;
    const movido = bendState ? bendState.movido : true;
    // El ultimo estado pedido SI se aplica: si no, el texto quedaria un frame
    // atras del dedo al soltar.
    const ultimo = bendPending;
    bendState = null;
    bendPending = null;
    window._ekkoCurveDrag = null;
    const cerrar = () => {
        if (movido && typeof window.saveHistory === 'function') window.saveHistory();
        syncCurveHandle();
        syncBendInputs();
        window.updateSelectionBox?.(window.selectedItem);
        window.updateContextualMenu?.(window.selectedItem);
        paper.view.update();
    };
    if (ultimo) {
        const owner = window.selectedItem;
        if (isTextOwner(owner)) {
            if (ultimo.seguirY) moverAncla(owner, limitarSeguirY(owner, ultimo.seguirY));
            // Por el carril normal: se encola ultimo y corre en orden.
            curvaCola.push({ item: owner, curvatura: ultimo.valor,
                opciones: { skipHistory: true }, espera: [] });
            bombearCarril();
        }
    }
    carrilVacio().then(cerrar);
    return movido;
}

/* Lectura inline del angulo: vive en el panel Curvar y descansa en el parking
   cuando el panel esta cerrado. */
function popupBend() {
    if (typeof document === "undefined") return null;
    const slot = document.querySelector('#ekkoParamSurface[data-comando="curvar"] .ekko-text-readout-slot');
    const parking = document.getElementById("ekkoTextPanelParking");
    let p = document.getElementById("ekkoBendPopup");
    if (p && p.isConnected) {
        const destino = slot || parking;
        if (destino && p.parentElement !== destino) destino.appendChild(p);
        return p;
    }
    p = document.createElement("output");
    p.id = "ekkoBendPopup";
    p.className = "ekko-bend-readout";
    p.setAttribute("aria-live", "polite");
    (slot || parking || document.body).appendChild(p);
    return p;
}

/** Actualiza la lectura inline y resalta multiplos de 45°. */
export function mostrarPopupBend(grados) {
    const p = popupBend();
    if (!p) return;
    const raw = Number(grados) || 0;
    const g = Math.abs(raw - Math.round(raw)) < 1e-6 ? Math.round(raw) : Math.round(raw * 10) / 10;
    p.hidden = false;
    p.textContent = `${g}°`;
    p.setAttribute("aria-label", `Angulo de curvado ${g} grados`);
    const esSnap = Math.abs(((g % 45) + 45) % 45) < 1e-6;
    p.classList.toggle("is-snap", esSnap);
}

export function ocultarPopupBend() {
    const p = typeof document !== "undefined" ? document.getElementById("ekkoBendPopup") : null;
    if (p) p.hidden = true;
}

/** Escribe el angulo en el slider, las barras y la lectura inline. */
export function syncBendInputs(angulo) {
    let g = Number(angulo);
    if (!Number.isFinite(g)) {
        const sel = window.selectedItem;
        const o = sel?.data?.clipGroup && typeof getPublicOwner === "function"
            ? (getPublicOwner(sel) || sel) : sel;
        g = Number(o?.data?.curvature) || 0;
    }
    g = Math.max(-360, Math.min(360, Math.abs(g - Math.round(g)) < 1e-6 ? Math.round(g) : Math.round(g * 10) / 10));
    const slider = document.querySelector('#ctxTextCurvature input[type=range]');
    if (slider && document.activeElement !== slider) slider.value = String(g);
    ["ctxBendAngleVal", "objBendAngleVal"].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.textContent = `${g}°`;
    });
    // Radio derivado (mismo que guarda el owner): para que la barra muestre
    // valores coherentes con lo que se ve.
    try {
        const sel = window.selectedItem;
        const o = sel?.data?.clipGroup && typeof getPublicOwner === "function"
            ? (getPublicOwner(sel) || sel) : sel;
        const L = Number(o?.data?.bendLength) || 0;
        const t = Math.abs(g) * (Math.PI / 180);
        const r = t > 1e-6 && L > 0 ? Math.round(L / t) : 0;
        ["ctxCurveRadius", "objCurveRadius"].forEach(id => {
            const el = document.getElementById(id);
            /* Con angulo 0 no hay radio: se VACIA en vez de dejar el valor viejo
               (mostrar "76" con "0°" es incoherente). */
            if (el && document.activeElement !== el) el.value = r > 0 ? String(r) : "";
        });
    } catch (_) {}
    const lectura = document.getElementById("ekkoBendPopup");
    if (lectura) mostrarPopupBend(g);
}

/** Doble clic en el tirador: el texto vuelve a recto. Estándar de curvado. */
export function clearBend() {
    const owner = window.selectedItem;
    if (!isTextOwner(owner)) return false;
    if (typeof window.saveHistory === 'function') window.saveHistory();
    /* Aplanar sale del modo (ver rama de aplanado en applyTextCurve). */
    exitCurveMode();
    window.applyTextCurve?.(owner, 0, { skipHistory: true });
    syncCurveHandle();
    syncBendInputs(0);
    window.updateSelectionBox?.(window.selectedItem);
    window.updateContextualMenu?.(window.selectedItem);
    paper.view.update();
    return true;
}

export function isBending() {
    return !!bendState;
}

export function applyTextSpacing(item, hspace, opts = {}) {
    const owner = resolveTextTarget(item);
    if (!owner) return;
    const valor = Number(hspace) || 0;

    /* ESPACIADO CERO ES SIN ESPACIADO.

       Antes, con un clic en "Espaciado" sin escribir nada, se armaba igual un
       grupo con un PointText por letra, solo que pegados. El texto se veia
       exactamente igual, pero dejaba de ser un unico PointText: a partir de ahi
       Bold, Fuente y Tamano tenian que pasar por la reconstruccion, y el
       hit-test y el export tomaban otro camino. Convertir sin motivo es peor
       que no hacer nada. */
    if (valor === 0) {
        if (isGroupedText(owner)) {
            if (!opts.skipHistory && typeof window.saveHistory === 'function') window.saveHistory();
            rebuildEKKOTextOwner(owner, { hspace: 0 });
        } else {
            owner.data = { ...(owner.data || {}), hspace: 0 };
        }
        paper.view.update();
        return;
    }

    /* Un owner agrupado (curvado o espaciado) se reconstruye SIEMPRE desde el
       string, nunca letra por letra. Antes cada caso hacia su propio camino: el
       curvado re-curvaba en el sitio y el espaciado se aplanaba a mano, dos
       rutas que podian discordar. rebuildEKKOTextOwner conserva la curvatura
       que ya tuviera, asi que cambiar el espaciado de un texto curvado lo
       mantiene curvado. */
    if (typeof window.saveHistory === 'function' && !opts.skipHistory) window.saveHistory();
    if (isGroupedText(owner)) {
        rebuildEKKOTextOwner(owner, { hspace: valor, skipHistory: !!opts.skipHistory });
        paper.view.update();
        return;
    }
    if (!(owner instanceof paper.PointText)) {
        paper.view.update();
        return;
    }

    const target = owner;
    {
        target.data = target.data || {};
        target.data.hspace = valor;
        const content = target.content;
        const fontSize = target.fontSize;
        const fontFamily = target.fontFamily;
        const fillColor = target.fillColor;
        const fontWeight = target.fontWeight;
        const fontStyle = target.fontStyle;

        /* EL TAMANO REAL VIVE EN DOS LADOS.
           El texto del cliente puede llevar su agrandado en la MATRIZ PROPIA
           del PointText (texto escalado con las manijas en versiones viejas,
           o datos legados): el campo fontSize queda crudo (42) y la escala
           vive aparte (scaling 2.4 = la palabra se ve 2.4 veces mas grande).
           Si el espaciado rehace las letras leyendo solo fontSize, cada letra
           nace al tamano crudo: el texto "se achica completamente" respecto
           del original (reproducido: proporcion 0.42 con escala 2.4). El motor
           de curvado evita esto porque transfiere la matriz entera al grupo
           curvado; el espaciado la HORNEA en el tamano efectivo de las letras
           (fontSize * escala), que es como luego la leen los rebuilds
           (data.fontSize), y asi el tamano vuelve al que se veia. */
        const matrizPropia = (target.matrix && !target.matrix.isIdentity()) ? target.matrix : null;
        const factorEscalaPropia = matrizPropia ? matrizPropia.scaling.x : 1;
        const fontSizeEfectivo = fontSize * factorEscalaPropia;
        const escNoUniforme = matrizPropia && Math.abs(matrizPropia.scaling.x - matrizPropia.scaling.y) > matrizPropia.scaling.x * 0.01;

        const spacedGroup = new paper.Group();
        spacedGroup.data = {
            ...target.data,
            isSpacedGroup: true,
            textString: content,
            fontSize: fontSizeEfectivo,
            fontFamily: fontFamily,
            fillColor: fillColor,
            fontWeight: fontWeight,
            fontStyle: fontStyle,
            hspace: hspace
        };

        let currentX = target.bounds.left;
        /* LA LINEA DE BASE NO SE TRANSFORMA.
           point.y de un PointText ya esta en el marco del padre (la posicion
           del texto vive DENTRO de su propia matriz como translate, igual
           que la posicion de cualquier item): pasarla por la matriz la
           DOBLE-APLICA y la baseline duplicaba su distancia al origen en cada
           rebuild (250 -> 500 -> ...; el "texto desaparece por fuera del
           mockup" al volver el espaciado a cero). La matriz solo se consulta
           para la ESCALA (matrix.scaling excluye la translacion), que es la
           que hornea el tamano efectivo de las letras. */
        const y = target.point.y;
        /* EL CENTRO DEL TEXTO NO SE MUEVE. Las letras se reparten de izquierda
           a derecha, y ese reparto crece solo hacia la derecha: con el ancla en
           el borde izquierdo, espaciar "corria" la palabra lateralmente y con
           espaciado grande las letras terminaban en otro lado del diseNo
           (espaciar debe abrir las letras hacia AMBOS lados, como en los editores comunes,
           los editores de texto). Se mide el centro de tinta original y al final el
           reparto entero se corre para recalar su centro en el mismo lugar. */
        const centroOriginal = target.bounds.center.x;

        for (let i = 0; i < content.length; i++) {
            const char = content[i];
            const charText = new paper.PointText({
                point: new paper.Point(currentX, y),
                content: char,
                fontSize: fontSizeEfectivo,
                fontFamily: fontFamily,
                fillColor: fillColor,
                fontWeight: fontWeight,
                fontStyle: fontStyle
            });
            /* Escala vertical faltante en el caso no-uniforme (sx != sy): el
               tamano ya horneo sx; sy/sx completa la vertical sin mover el
               ancla (escala alrededor del punto de linea de base, como hacia
               la matriz propia del texto original). */
            if (escNoUniforme) {
                try { charText.matrix = charText.matrix.preConcatenated(new paper.Matrix(1, 0, 0, matrizPropia.scaling.y / matrizPropia.scaling.x, 0, 0)); } catch (_) {}
            }
            spacedGroup.addChild(charText);
            currentX += charText.bounds.width + (hspace * fontSizeEfectivo * 0.02);
        }

        /* Recalcar el centro: el reparto crecio solo hacia la derecha; se
           corre el bloque entero para que el centro de tinta quede donde
           estaba el del texto original. Con esto cada rebuild corta el
           rompimiento acumulado: el aplanado del ciclo siguiente re-encuentra
           el mismo centro. */
        try {
            const letras = spacedGroup.children;
            if (letras.length) {
                const spanIzq = letras[0].bounds.left;
                const spanDer = letras[letras.length - 1].bounds.right;
                const delta = centroOriginal - (spanIzq + spanDer) / 2;
                if (Math.abs(delta) > 0.001) {
                    letras.forEach(l => { try { l.translate(delta, 0); } catch (e2) {} });
                }
            }
        } catch (_) {}

        /* GEOMETRIA SELLADA PARA EL HIT-TEST. Sin geomBase, el colector de
           geometria aplana CADA letra a su marco propio y todas quedan apiladas
           en (0,0): el clic sobre el grupo espaciado no encuentra nada y el
           texto se vuelve INSELECCIONABLE apenas se deselecciona (bug del hueso
           "SARA"). Los grupos curvados no sufren esto porque arrastran su
           geomBase desde el arco. La copia lleva firma de matriz: si el cliente
           mueve o escala el grupo, el observador de transformaciones la
           re-estampa (reestamparBaseEspaciadoPorEstado). */
        estamparBaseEspaciado(spacedGroup);

        const parent = target.parent;
        if (parent) {
            const index = parent.children.indexOf(target);
            parent.insertChild(index, spacedGroup);
        }
        target.remove();

        /* R31: si el texto estaba subrayado, la linea quedo con los bounds del
           PointText que acaba de salir (las letras espaciadas miden otro
           ancho): se rehace sobre el grupo nuevo. */
        repintarSubrayadoDe(spacedGroup);

        if (window.selectedItem === item || window.selectedItem === target) {
            /* Ver la nota de applyTextCurve: la lista va explicita. Pasar
               window.selectedItems dejaba la seleccion apuntando al PointText
               recien eliminado. */
            /* Modo antes del commit (mismo motivo que en applyTextCurve). */
            transferCurveMode(target, spacedGroup);
            /* R31: con subrayado la seleccion sigue siendo el GRUPO, que es el
               owner publico y el que mide texto + linea en la caja. */
            const final = spacedGroup.parent?.data?.isUnderlinedGroup ? spacedGroup.parent : spacedGroup;
            window.commitSelection?.(final, [final]);
            window.updateSelectionBox(final);
        }
    }
    paper.view.update();
}

/* ==================== GEOMETRIA SELLADA DEL GRUPO ESPACIADO ====================

   El colector de geometria de selection (getOwnerLocalGeometry) aplana los
   hijos de un grupo a marcos individuales; con letras eso APILA todas las
   letras en (0,0), el hit-test del grupo fracasa y el texto deja de poder
   volverse a seleccionar con un clic. El grupo curvado evita el problema
   llevando data.geomBase (la copia sellada que consumen los hits); al grupo
   espaciado le faltaba ese sello. estamparBaseEspaciado lo deja en cada
   creacion/rebuild, y marca con que matriz fue sellado: si el cliente mueve
   o escala el grupo, reestamparBaseEspaciadoPorEstado (llamado desde el
   observador de transformaciones) renueva la copia. */

function estamparBaseEspaciado(grupo) {
    if (!grupo) return;
    try {
        if (grupo.data.geomBase) { try { grupo.data.geomBase.remove(); } catch (e) {} }
        grupo.data.geomBase = grupo.clone({ insert: false });
        grupo.data.__geomMatriz = grupo.matrix ? String(grupo.matrix) : "";
    } catch (_) {}
}

function reestamparBaseEspaciadoPorEstado() {
    const item = typeof window !== "undefined" ? window.selectedItem : null;
    if (!item || !item.children || !item.children.length) return;
    if (!item.data || !item.data.isSpacedGroup) return;
    try {
        const firma = item.matrix ? String(item.matrix) : "";
        if (item.data.__geomMatriz === firma) return;
        estamparBaseEspaciado(item);
    } catch (_) {}
}

/* ==================== ESPACIADO SIN CONVERSION ====================

   El mismo control "Espaciado" tiene que responder segun lo que haya
   seleccionado, como en los editores comunes: nunca convierte nada.
   Tres modos:
   1) Multiples objetos seleccionados: se reparten horizontalmente con un
      hueco uniforme en pixeles de mundo (canon de distribucion: "esparcir").
   2) Un texto YA vectorizado: sus glifos (hijos del Grupo, o contornos
      agrupados en letras dentro de un CompoundPath) se vuelean a repartir
      sin tocar su forma. Ganancia o perdida de hueco, cero reconstruccion:
      el texto sigue siendo exactamente el mismo vector.
   3) Todo lo demas baja a applyTextSpacing, que sigue siendo el unico
      camino del texto vivo, y no vectoriza. */

export function applyObjectSpacing(items, gapPx, opts = {}) {
    const gap = Number(gapPx) || 0;
    let piezas = Array.isArray(items) ? items.filter(Boolean) : (items ? [items] : []);
    piezas = piezas.filter(p => p && !p.data?.isSelectionBox);
    if (!piezas.length) return null;
    if (piezas.length > 1) return distribuirPiezas(piezas, gap, opts);
    return distribuirLetrasVector(piezas[0], gap, opts);
}

/* bounds de una pieza en PIXELES DE MUNDO. item.bounds vive en el espacio
   del padre (incluye la matriz propia, no la de los ancestros), asi que
   basta subir cada esquina con la matriz completa del padre. */
function boundsEnMundo(pieza) {
    try {
        const b = pieza.bounds;
        if (!b) return null;
        const parent = pieza.parent;
        const a = (parent && parent.localToGlobal) ? parent.localToGlobal(b.topLeft) : b.topLeft;
        const c = (parent && parent.localToGlobal) ? parent.localToGlobal(b.bottomRight) : b.bottomRight;
        const minx = Math.min(a.x, c.x), maxx = Math.max(a.x, c.x);
        const miny = Math.min(a.y, c.y), maxy = Math.max(a.y, c.y);
        return new paper.Rectangle(minx, miny, maxx - minx, maxy - miny);
    } catch (e) {
        try { return pieza.bounds.clone(); } catch (e2) { return null; }
    }
}

/* Mueve una pieza por un delta expresado en pixeles DE MUNDO. translate()
   interpreta el delta en el espacio local de la pieza, y globalToLocal ya
   sabe deshacer la escala, la rotacion y la traslacion de toda la cadena
   de ancestros: convierto dos puntos y difiero (medido: 50px de mundo
   sobre un compuesto con escala 2 bajan a delta local 25). */
function moverConDeltaMundo(pieza, dx, dy) {
    if (!dx && !dy) return;
    const d = new paper.Point(dx, dy);
    try {
        const p0 = pieza.globalToLocal(new paper.Point(0, 0));
        const p1 = pieza.globalToLocal(d);
        pieza.translate(new paper.Point(p1.x - p0.x, p1.y - p0.y));
    } catch (e) {
        pieza.translate(d);
    }
}

/* Distribucion horizontal generica: queda fija la pieza que arranca mas
   a la izquierda, y cada siguiente se corre para que el hueco entre
   cajas sea exactamente `gap`. Es absolute: llamarla dos veces con el
   mismo hueco no acumula desvios, siempre re-calza desde las cajas
   reales de ese instante. */
function distribuirPiezas(piezas, gap, opts) {
    const cajas = [];
    for (const p of piezas) {
        const b = boundsEnMundo(p);
        if (b) cajas.push({ p, b });
    }
    if (cajas.length < 2) return null;
    if (!opts.skipHistory && typeof window.saveHistory === 'function') window.saveHistory();
    cajas.sort((a, b) => a.b.left - b.b.left);
    /* El conjunto no se corre: el CENTRO del conjunto se mantiene donde esta
       y las piezas se abren a ambos lados (espaciar no debe desplazar el
       grupo tal cual las palabras). Primero se computan los desplazamientos,
       y despues se recala el bloque entero al centro original. */
    const centroOriginal = (cajas[0].b.left + cajas[cajas.length - 1].b.right) / 2;
    const movimientos = cajas.map(() => 0);
    let cursorDerecho = null;
    for (let i = 0; i < cajas.length; i++) {
        const caja = cajas[i];
        if (cursorDerecho === null) { cursorDerecho = caja.b.right; continue; }
        const faltante = cursorDerecho + gap - caja.b.left;
        if (Math.abs(faltante) > 0.01) {
            movimientos[i] = faltante;
            cursorDerecho += gap + caja.b.width;
        } else {
            cursorDerecho = caja.b.right;
        }
    }
    const izquierdaIdeal = cajas[0].b.left;
    const ultima = cajas[cajas.length - 1];
    const derechaIdeal = ultima.b.left + movimientos[movimientos.length - 1] + ultima.b.width;
    const delta = centroOriginal - (izquierdaIdeal + derechaIdeal) / 2;
    for (let i = 0; i < cajas.length; i++) {
        const total = movimientos[i] + delta;
        if (Math.abs(total) > 0.01) moverConDeltaMundo(cajas[i].p, total, 0);
    }
    paper.view.update();
    return cajas.map(c => c.p);
}

/* Agrupa los contornos de un CompoundPath en LETRAS. Dentro del compuesto
   una "O" son dos lazos (cono del contorno externo y hueco); el hueco
   siempre se solapa en horizontal con su letra, y las letras vecinas no
   se tocan salvo en script muy enlazado. Recorrido por bordes ordenados:
   todo contorno que empiece antes de cerrarse el racimo actual le pertenece. */
function racimosDeContornos(compuesto) {
    const lazos = [];
    for (const c of (compuesto.children || [])) {
        const b = c.bounds ? c.bounds.clone() : null;
        if (b && b.width > 0 && b.height > 0) lazos.push({ c, b });
    }
    if (!lazos.length) return [];
    lazos.sort((a, b) => a.b.left - b.b.left);
    const racimos = [];
    for (const lazo of lazos) {
        const ultimo = racimos[racimos.length - 1];
        if (ultimo && lazo.b.left < ultimo.b.right) {
            ultimo.contornos.push(lazo.c);
            const minx = Math.min(ultimo.b.left, lazo.b.left);
            const miny = Math.min(ultimo.b.top, lazo.b.top);
            const maxx = Math.max(ultimo.b.right, lazo.b.right);
            const maxy = Math.max(ultimo.b.bottom, lazo.b.bottom);
            ultimo.b = new paper.Rectangle(minx, miny, maxx - minx, maxy - miny);
        } else {
            racimos.push({ contornos: [lazo.c], b: lazo.b.clone() });
        }
    }
    return racimos;
}

function distribuirLetrasVector(owner, gap, opts) {
    /* Solo para texto vectorizado: un vector cualquiera (un hueso, un corazon,
       aro) no tiene "letras" que separar, y separar sus contornos los
       desarmaria. No pasa nada y no se avisa: la barra sigue viva para el
       texto justo al lado. */
    if (!owner.data?.isTextVector) return null;
    const letras = [];
    if (owner.className === "CompoundPath") {
        /* Los lazos miden en el marco del compuesto; para que el hueco pedido
           sean pixeles de Mundo (el compuesto puede estar escalado), cada
           racimo se sube a mundo con la matriz completa del compuesto. En
           mundos con escala 2, un hueco 30 de barra pasa a ser 30 de lienzo,
           no 60. */
        for (const r of racimosDeContornos(owner)) {
            const a = owner.localToGlobal(new paper.Point(r.b.left, r.b.top));
            const c = owner.localToGlobal(new paper.Point(r.b.right, r.b.bottom));
            const minx = Math.min(a.x, c.x), maxx = Math.max(a.x, c.x);
            const miny = Math.min(a.y, c.y), maxy = Math.max(a.y, c.y);
            letras.push({ contornos: r.contornos, b: new paper.Rectangle(minx, miny, maxx - minx, maxy - miny) });
        }
    } else if (owner.children && owner.children.length) {
        for (const hijo of owner.children) {
            if (!hijo.bounds) continue;
            if (hijo.data && (hijo.data.isSelectionBox || hijo.data.isBendGuide ||
                hijo.data.isHandle || hijo.data.isUnderlineLine)) continue;
            const b = boundsEnMundo(hijo);
            if (b && b.width > 0 && b.height > 0) letras.push({ contornos: [hijo], b });
        }
    }
    if (letras.length < 2) return null;
    if (!opts.skipHistory && typeof window.saveHistory === 'function') window.saveHistory();
    letras.sort((a, b) => a.b.left - b.b.left);
    /* El CENTRO del texto vectorizado no se corre (mismo canon que el texto
       vivo): se computan los desplazamientos y despues se recalca todo al
       centro de tinta original. */
    const centroOriginal = (letras[0].b.left + letras[letras.length - 1].b.right) / 2;
    const movimientos = letras.map(() => 0);
    let cursorDerecho = null;
    for (let i = 0; i < letras.length; i++) {
        const letra = letras[i];
        if (cursorDerecho === null) { cursorDerecho = letra.b.right; continue; }
        const faltante = cursorDerecho + gap - letra.b.left;
        if (Math.abs(faltante) > 0.01) {
            movimientos[i] = faltante;
            cursorDerecho += gap + letra.b.width;
        } else {
            cursorDerecho = letra.b.right;
        }
    }
    const izquierdaIdeal = letras[0].b.left;
    const ultima = letras[letras.length - 1];
    const derechaIdeal = ultima.b.left + movimientos[movimientos.length - 1] + ultima.b.width;
    const delta = centroOriginal - (izquierdaIdeal + derechaIdeal) / 2;
    for (let i = 0; i < letras.length; i++) {
        const total = movimientos[i] + delta;
        if (Math.abs(total) <= 0.01) continue;
        /* Los contornos viven en el espacio del compuesto: el delta mundo
           se convierte a ese marco con la matriz del compuesto. En el caso
           Grupo cada "contorno" es el hijo entero, y moverConDeltaMundo ya
           resuelve la conversion por su cuenta. */
        if (letras[i].contornos.length === 1 && letras[i].contornos[0] instanceof paper.Item) {
            moverConDeltaMundo(letras[i].contornos[0], total, 0);
        } else {
            const p0 = owner.globalToLocal(new paper.Point(0, 0));
            const p1 = owner.globalToLocal(new paper.Point(total, 0));
            const local = new paper.Point(p1.x - p0.x, 0);
            for (const c of letras[i].contornos) c.translate(local);
        }
    }
    /* We moved contornos EN SITIO: el sello geomBase del vector (si lo
       arrastraba del weld) queda caduco. Se re-estampa con la geometría
       actual para que el hit-test y el CSG posterior sigan leyendo la forma
       real (mismo patrón de imageTracer: stamping = clone sin insertar). */
    try {
        if (owner.data && owner.data.geomBase) {
            const viejo = owner.data.geomBase;
            owner.data.geomBase = owner.clone({ insert: false });
            if (viejo) { try { viejo.remove(); } catch (e2) {} }
        }
    } catch (_) {}
    paper.view.update();
    return letras;
}

/**
 *
 * Un CompoundPath se abre: de el salen sus Paths hijos, que son los lazos. Un
 * Group se recorre: sus hijos pueden ser CompoundPath (un glifo) y se abren
 * tambien. Sin esto, el clasificador de huecos recibe una letra por lazo y no ve
 * los contadores internos de A, O, P, R, B ni D.
 */
function flattenGlyphContours(node, out = []) {
    if (!node) return out;
    /* Las guias de curvado (eje del tirador y linea base arqueada) son overlay:
       NO son contornos de glifo. Sin este filtro, al vectorizar un texto curvo
       la linea superpuesta al texto se clasificaba como si fuera un agujero. */
    if (node.data && (node.data.isBendGuide || node.data.isHandle)) return out;
    if (node.className === "CompoundPath") {
        Array.from(node.children || []).forEach(child => flattenGlyphContours(child, out));
        return out;
    }
    if (node.className === "Path") {
        out.push(node);
        return out;
    }
    Array.from(node.children || []).forEach(child => flattenGlyphContours(child, out));
    return out;
}

function findTextTarget(item) {
    const owner = getPublicOwner(item);
    if (!owner || isMockupOrMask(owner)) return null;
    /* R31: el texto de un grupo subrayado NO es "publico" (el wrapper de
       contencion publica al grupo, y getPublicOwner del PointText interno da
       null), asi que el barrido de hijos de abajo lo salteaba y soldar no
       encontraba el texto donde el cliente lo ve. */
    if (owner.data?.isUnderlinedGroup) return textoEditableDe(owner);
    if (owner instanceof paper.PointText || owner.data?.isCurvedGroup || owner.data?.isSpacedGroup) return owner;
    if (owner.children) {
        for (const child of owner.children) {
            const publicChild = getPublicOwner(child);
            if (publicChild && publicChild !== owner && !isMockupOrMask(publicChild)) {
                const found = findTextTarget(publicChild);
                if (found) return found;
            }
        }
    }
    return null;
}

/* weldText por el carril: vectorizar mientras un rebuild vuela corrompia la
   seleccion (el vector quedaba huerfano de seleccion). El carril distingue el
   tipo de trabajo: curva o soldadura. */
export function weldText(item) {
    return new Promise((resolver) => {
        curvaCola.push({ soldar: true, item, espera: [resolver] });
        bombearCarril();
    });
}

async function weldTextRun(item) {
    const describe = (value) => value ? {
        className: value.className || value.constructor?.name || null,
        id: value.id ?? null,
        label: value.data?.label ?? null,
        clipGroup: !!value.data?.clipGroup,
        isTextVector: !!value.data?.isTextVector,
        isCurvedGroup: !!value.data?.isCurvedGroup,
        isSpacedGroup: !!value.data?.isSpacedGroup,
        parentClass: value.parent?.className || value.parent?.constructor?.name || null
    } : null;
    const diag = window._ekkoTextVectorDiag = {
        phase: "weldText:start",
        item: describe(item),
        selectedItem: describe(window.selectedItem),
        selectedItems: Array.isArray(window.selectedItems) ? window.selectedItems.map(describe) : [],
        target: null,
        fontFamily: null,
        resolution: null,
        acceptedTarget: false,
        convertedClass: null,
        resultClass: null,
        returnValue: null,
        geometry: null
    };
    if (!item || item.data?.locked) {
        diag.phase = "weldText:rejected-item";
        diag.returnValue = null;
        return null;
    }
    if (typeof window.saveHistory === 'function') window.saveHistory();

    let target = findTextTarget(item);
    if (!target && item && (item.data?.isCurvedGroup || item.data?.isSpacedGroup)) target = item;
    diag.target = describe(target);
    diag.fontFamily = target?.fontFamily || null;
    diag.acceptedTarget = !!(target && (
        target instanceof paper.PointText ||
        target.data?.isCurvedGroup ||
        target.data?.isSpacedGroup
    ));

    if (!diag.acceptedTarget) {
        diag.phase = "weldText:rejected-target";
        diag.returnValue = null;
        return null;
    }

    const pathGroup = target.clone({ insert: false });
    // Paper.js no ofrece contornos para PointText. La ruta OpenType genera
    // CompoundPath real y conserva los contornos internos de los glifos.
    let converted = null;
    let referenceBounds = null;
    try {
        if (target instanceof paper.PointText && document.fonts?.load) {
            try {
                await document.fonts.load(`${Number(target.fontSize) || 42}px "${target.fontFamily}"`, target.content || "");
                paper.view.update();
                // Referencia visual después de cargar la familia real.
                referenceBounds = target.bounds.clone();
            } catch (fontError) {
                // La geometría vectorial se genera con OpenType y no debe
                // fallar solamente porque la fuente CSS todavía no terminó de
                // cargar o no está disponible para el renderer del navegador.
                diag.fontLoadWarning = String(fontError?.message || fontError);
            }
        }

        converted = target instanceof paper.PointText
            ? await textToCompoundPath(target)
            : pathGroup;
    } catch (error) {
        diag.phase = "weldText:font-load-failed";
        diag.error = String(error?.message || error);
        try { pathGroup.remove(); } catch (e) {}
        diag.returnValue = null;
        return null;
    }
    diag.resolution = window._ekkoFontResolution || null;
    diag.phase = "weldText:converted";
    diag.convertedClass = converted?.className || converted?.constructor?.name || null;
    /* Las guias de curvado (eje, linea base, linea de radio) son OVERLAY de
       edicion: viven como hijas del grupo curvado pero NO son geometria. Si
       viajan al resultado, la normalizacion de estilo de mas abajo (fillRule +
       fill negro + stroke null sobre el grupo, que Paper propaga a los hijos)
       repinta la guia abierta del arco: un path abierto con fill se cierra
       implicito y rellena la region de la cuerda. MEDIDO: un disco negro solido
       bajo el texto, que ademas contaminaba bounds, hit-test y export.
       El exportador ya las purga por isHandle; aca se hace lo mismo. */
    if (converted && converted.children) {
        Array.from(converted.children).forEach(child => {
            if (child?.data?.isBendGuide === true) {
                try { child.remove(); } catch (_) {}
            }
        });
    }
    /* FIX 6 (P2.5/r25p): TEXTO ESPACIADO -> VECTOR.
       Un grupo espaciado guarda sus letras como PointText, no como contornos.
       flattenGlyphContours solo recorre Path/CompoundPath, asi que el weld
       llegaba con 0 contornos y moria en "missing-contour-semantics": el boton
       Texto a Vector no hacia NADA sobre un texto espaciado (medido en
       diag-r25m E: glifos=0, owner seguia siendo Group#479 isSpacedGroup).
       Aca cada PointText del clon se vectoriza EN SU MISMO LUGAR antes de
       clasificar: textToCompoundPath devuelve la geometria anclada en
       textItem.point (espacio local del grupo) con matriz identidad, y la
       matriz propia de la letra se aplica UNA sola vez, igual que el flujo
       del PointText suelto. */
    if (converted && !(target instanceof paper.PointText)) {
        const textos = [];
        const recolectarTextos = (nodo) => {
            for (const child of Array.from(nodo.children || [])) {
                if (child?.data?.isBendGuide || child?.data?.isHandle) continue;
                if (child.className === "PointText") textos.push(child);
                else if (child.children) recolectarTextos(child);
            }
        };
        recolectarTextos(converted);
        for (const texto of textos) {
            let glifo = null;
            try {
                glifo = await textToCompoundPath(texto);
            } catch (_) { glifo = null; }
            if (!glifo) continue;
            glifo.applyMatrix = false;
            glifo.matrix = texto.matrix ? texto.matrix.clone() : new paper.Matrix();
            const padre = texto.parent;
            if (!padre) { try { glifo.remove(); } catch (_) {} continue; }
            const idx = padre.children.indexOf(texto);
            padre.insertChild(idx, glifo);
            try { texto.remove(); } catch (_) {}
        }
    }
    const usable = converted?.children?.length
        ? Array.from(converted.children).filter(Boolean)
        : (converted ? [converted] : []);
    if (!usable.length) {
        diag.phase = "weldText:no-usable-geometry";
        try { pathGroup.remove(); } catch (e) {}
        try { converted?.remove?.(); } catch (e) {}
        diag.returnValue = null;
        return null;
    }

    // Nunca unir los subtrazados del CompoundPath: unite() convierte los
    // contornos internos de A/O/P/R en sólidos y rellena sus huecos.
    // La topología evenodd del CompoundPath es la autoridad geométrica.
    const resultPath = converted.clone({ insert: false });
    resultPath.fillRule = "evenodd";
    resultPath.fillColor = target.fillColor || new paper.Color(0);
    resultPath.strokeColor = null;
    resultPath.strokeWidth = 0;
    // geomBase is the canonical hit-test/CSG geometry. It must be captured
    // only after the final world calibration below; taking it before scale /
    // translation leaves pointer selection and the visible owner divergent.

    const parent = target.parent;
    if (parent) {
        const index = parent.children.indexOf(target);
        parent.insertChild(index, resultPath);
        // PointText's transform belongs to the public owner. Apply it once to
        // the new owner; fontToPath intentionally returned identity-local data.
        if (target.matrix && resultPath.matrix) resultPath.matrix = target.matrix.clone();
    }

    /* CALIBRACION REPARADA (fix "el texto se distorsiona al vectorizar").
       El bug: target.bounds del PointText mide la CAJA METRICA (asc + desc,
       alto fijo por fontSize, p.ej. 204 px @170 sea cual sea la letra),
       mientras que el trazo OpenType mide la TINTA real del glifo. El
       codigo anterior escalaba X e Y POR SEPARADO (sx, sy) para calzar la
       tinta en esa caja: estiraba la letra en Y y la comprimia en X
       (script: la S crecia ~13% de alto y perdia ~10% de ancho; 'gj' ~24%).
       La forma de la letra es sagrada para grabado: ya NO se escala nada.
       La posicion SI se mantiene: el render OpenType sale en coords locales
       con el ancla duplicada (glifo en 0,0 + matriz del target), y se
       alinea el centro de TINTA del trazo con el centro de TINTA del
       texto dibujado, medido con canvas measureText (actualBoundingBox*),
       que es la tinta real y no la caja metrica. Asia quoi: el vector
       queda exactamente donde estaba la letra, con su proporcion exacta. */
    const beforeNormalize = resultPath.bounds.clone();
    let inkCenterGlobal = null;
    /* NORMALIZACION DE TINTA SOLO PARA PointText REAL (P2.5/r25m).

       Para un grupo curvado/espaciado (target NO es PointText) el measureText
       mide target.content = undefined -> mide "" -> centro local (0,0), y el
       translate posterior RE-CENTRABA el grupo entero al origen del canvas:
       era el "desplazamiento de la seleccion" del Soldar Texto. La union de
       hijos es inmutable, asi que el grupo se movia entero (owner _tx/_ty
       [0,-46] -> [0.401,-52.516] medido en diag-r25m). Ahora: si el target
       no es PointText, la geometria ya es correcta y NO se traslada nada. */
    const esPointTextReal = target instanceof paper.PointText;
    if (esPointTextReal) try {
        const c2d = document.createElement('canvas').getContext('2d');
        if (c2d && typeof c2d.measureText === 'function') {
            const j = String(target.justification || 'left');
            c2d.textAlign = (j === 'center' || j === 'middle') ? 'center' : (j === 'right' ? 'right' : 'left');
            const pesoTexto = target.fontWeight ? (target.fontWeight + ' ') : '';
            c2d.font = pesoTexto + (Number(target.fontSize) || 42) + 'px "' + target.fontFamily + '"';
            const mInk = c2d.measureText(target.content || '');
            if (mInk && mInk.actualBoundingBoxAscent !== undefined) {
                const anchoInk = (mInk.actualBoundingBoxRight + mInk.actualBoundingBoxLeft) || 0;
                const altoInk = (mInk.actualBoundingBoxAscent + mInk.actualBoundingBoxDescent);
                const desplazX = anchoInk ? (mInk.actualBoundingBoxRight - mInk.actualBoundingBoxLeft) / 2 : 0;
                /* El ancla del basline es el ORIGEN local (0,0) del PointText:
                   paper expresa target.point EN GLOBAL y ademas la matriz del
                   item ya la lleva, asi que usar target.point + localToGlobal
                   duplicaba el offset (+400,+300 en el caso de prueba) y el
                   translate se volvia no-op contra el centro actual. */
                const centroInkLocal = new paper.Point(
                    desplazX,
                    -mInk.actualBoundingBoxAscent + altoInk / 2
                );
                inkCenterGlobal = target.localToGlobal(centroInkLocal);
            }
        }
    } catch (inkErr) { inkCenterGlobal = null; }
    if (inkCenterGlobal && beforeNormalize.width > 0 && beforeNormalize.height > 0) {
        const globalDelta = inkCenterGlobal.subtract(resultPath.bounds.center);
        const ownerParent = resultPath.parent;
        if (ownerParent?.globalToLocal && resultPath.localToGlobal) {
            const globalOrigin = resultPath.localToGlobal(new paper.Point(0, 0));
            const globalMoved = globalOrigin.add(globalDelta);
            const localOrigin = ownerParent.globalToLocal(globalOrigin);
            const localMoved = ownerParent.globalToLocal(globalMoved);
            resultPath.translate(localMoved.subtract(localOrigin));
        } else {
            resultPath.translate(globalDelta);
        }
        diag.geometry = {
            before: { width: beforeNormalize.width, height: beforeNormalize.height },
            after: { width: resultPath.bounds.width, height: resultPath.bounds.height },
            inkCenter: { x: inkCenterGlobal.x, y: inkCenterGlobal.y }
        };
    } else {
        diag.geometry = {
            before: { width: beforeNormalize.width, height: beforeNormalize.height },
            inkCenter: null
        };
    }
    // Snapshot the calibrated geometry in the same local space as the public
    // owner.  Cloning now preserves rotation/scale/position for frame and
    // hit-test consumers; the snapshot itself is intentionally identity-local.
    const calibratedBase = resultPath.clone({ insert: false });
    calibratedBase.fillRule = "evenodd";
    const baseMatrix = calibratedBase.matrix?.clone?.();
    calibratedBase.applyMatrix = false;
    calibratedBase.matrix = new paper.Matrix();
    if (baseMatrix && !baseMatrix.isIdentity()) calibratedBase.transform(baseMatrix);
    calibratedBase.applyMatrix = false;
    calibratedBase.matrix = new paper.Matrix();
    resultPath.data.geomBase = calibratedBase;
    resultPath.data.fillRule = "evenodd";
    // Never infer "all contours after index zero are holes". That fallback
    // turns the outer contour of the second glyph in OO into a false hole.
    /* LA LISTA DE CONTORNOS SE APLANA UN NIVEL.

       buildContourRelations trabaja con CONTORNOS: cada path que le pasan es
       un lazo, y decide si es solido o hueco comparandolo con los demás por
       contencion y area.

       Para texto plano el owner vectorizado es un CompoundPath cuyos hijos ya
       son los contornos, asi que children sirve. Para texto CURVO el owner es
       un grupo de CompoundPath, uno por glifo, y cada glifo es un lazo con su
       propio relleno. Si se le pasa esa lista, el clasificador ve "la letra R"
       como un unico contorno sin huecos: nada lo contiene, da profundidad 0, y
       TODOS salen como solido. MEDIDO: "PRUEBA" curvado devolvia 0 huecos, y P
       y R llegaban al laser como manchas llenas.

       Por eso la lista se aplana: de cada CompoundPath salen sus hijos Path, que
       si son los contornos reales. El glifo exterior y su contador quedan como
       dos lazos, y el contador cae dentro del exterior por contencion, que es
       exactamente como se clasifica el texto plano. */
    const contourPaths = flattenGlyphContours(resultPath);
    let contourRecords = Array.isArray(converted.data?.contours)
        ? converted.data.contours.map((record, index) => ({ ...record, contourIndex: record.contourIndex ?? index }))
        : null;
    if (!contourRecords?.length && contourPaths.length) {
        const classified = buildContourRelations(contourPaths, { fillRule: "evenodd" });
        contourRecords = classified.nodes.map(node => {
            const record = {
                ...node.contourRecord,
                contourIndex: node.index,
                contourDepth: node.depth,
                originalIsHole: node.isHole,
                contourRole: node.isHole ? "hole" : "outer",
                fillRule: "evenodd"
            };
            applyContourRecord(node.path, record);
            setSemanticKind(node.path, node.isHole ? VECTOR_KIND.HOLE : VECTOR_KIND.SOLID);
            return record;
        });
    }
    if (!contourRecords?.length) {
        diag.phase = "weldText:missing-contour-semantics";
        try { resultPath.remove(); } catch (_) {}
        try { converted.remove(); } catch (_) {}
        try { pathGroup.remove(); } catch (_) {}
        diag.returnValue = null;
        return null;
    }
    resultPath.data.contours = contourRecords;
    // La identidad semántica se estampa después de calibrar la geometría y
    // antes de publicarla. Nunca se publica un vector a medio registrar.
    setSemanticKind(resultPath, VECTOR_KIND.SOLID);
    stampDesignItem(resultPath, {
        source: "text-vector",
        role: "letter",
        isTextVector: true,
        isFusionReceptor: true,
        hasInternalHoles: true
    });
    
    
    /* R23 (queja del dueño): el vector resultante se publicaba SIN label y la
       info de seleccion lo nombraba "Objeto", igual que cualquier forma — el
       cliente no veia que aquello era su texto convertido. nodeEditor.js ya usa
       "Texto Convertido" para la misma idea; nadie compara label === "Texto"
       (grep verificado), asi que el rótulo es seguro. Si el clon heredo un
       label propio se respeta. */
    resultPath.data = { ...(resultPath.data || {}), source: "text-vector", role: "letter",
        label: (resultPath.data && resultPath.data.label) || "Texto Convertido",
        isTextVector: true, isFusionReceptor: true, hasInternalHoles: true,
        fillRule: "evenodd", geomBase: resultPath.data.geomBase };
    /* Un vector es geometria FINAL, no texto editable: se borran las marcas de
       texto curvado/espaciado que venian por el spread del clon.
       MEDIDO: al vectorizar un texto curvo, el resultado conservaba
       isCurvedGroup:true. Con eso el motor de capacidades lo clasificaba como
       TEXT (ofrecia herramientas de texto sobre un vector), el tirador se
       dibujaba sobre el vector, y "Curvar Texto" lo reemplazaba por texto
       regenerado via restoreFlatText, destruyendo el vector (y con el,
       cualquier edicion de nodos que tuviera). data.textString SI se conserva:
       es metadata del origen, no una orden. */
    delete resultPath.data.isCurvedGroup;
    delete resultPath.data.isSpacedGroup;
    delete resultPath.data.curvature;
    delete resultPath.data.radius;
    delete resultPath.data.hspace;
    delete resultPath.data.bendAngle;
    delete resultPath.data.bendRadius;
    delete resultPath.data.bendSign;
    delete resultPath.data.bendLength;
    delete resultPath.data.bendAnchorLocal;
    delete resultPath.data.bendAnchorParent;
    delete resultPath.data.rotateLetters;

    // Si el PointText original vivía dentro de un wrapper de contención,
    // actualizar el owner público antes de eliminar el objeto original.
    const containmentWrapper = target.parent?.data?.clipGroup === true
        ? target.parent
        : null;

    if (containmentWrapper) {
        resultPath.data = {
            ...(resultPath.data || {}),
            publicOwner: true,
            ownerId: resultPath.id
        };

        containmentWrapper.data = {
            ...(containmentWrapper.data || {}),
            publicOwner: resultPath,
            publicOwnerId: resultPath.id,
            transformOwnerId: resultPath.id
        };
    }


    
    target.remove();
    try { converted.remove(); } catch (e) {}
    try { pathGroup.remove(); } catch (e) {}

    // La conversión fue invocada sobre la selección pública; siempre debe
    // publicar el nuevo vector, aunque el target sea un hijo de clipGroup.
    if (typeof window.selectItem === "function") {
        window.selectItem(resultPath);
        // La selección central puede resolver wrappers históricos. El owner
        // recién creado es el CompoundPath y debe quedar publicado como tal.
        if (window.selectedItem !== resultPath && typeof window.commitSelection === "function") {
            window.commitSelection(resultPath, [resultPath]);
            window.updateContextualMenu?.(resultPath);
        }
    } else {
        window.commitSelection?.(resultPath, [resultPath]);
    }
    window.updateSelectionBox?.(resultPath);
    window.refreshEKKOSharedCommands?.();
    diag.phase = "weldText:success";
    diag.resultClass = resultPath.className || resultPath.constructor?.name || null;
    diag.returnValue = describe(resultPath);
    paper.view.update();
    return resultPath;
}

/**
 * Texto -> vector. weldText carga la fuente antes de convertir, asi que el
 * resultado es una PROMESA: quien necesite el owner nuevo (por ejemplo
 * Contorno, que recien vectoriza y despues engrosa) debe esperar el retorno.
 * La firma async lo declara; antes mongooseaba un Promise y los llamadores
 * que usan el valor de retorno creian estar trabajando con un objeto Paper.
 */
export async function convertTextToVector(item = null) {
    /* R19E-T2V: el botón llega SIN argumento y la selección suele ser MIXTA
       (texto + imagen, justo el flujo previo a una fusión). Antes se tomaba
       window.selectedItem o el ULTIMO de selectedItems: si el último tocado
       era la imagen, weldText recibía un Raster, rechazaba el objetivo y
       devolvía null EN SILENCIO — el botón "no hacía nada". Ahora se busca
       un objetivo de texto REAL entre los seleccionados (PointText, curvado
       o espaciado) antes de caer al comportamiento antiguo, y si la
       conversión falla se AVISA en vez de callarse. */
    const esObjetivoTexto = (it) => !!(it && !(it.data?.locked) &&
        (it.className === 'PointText' || it.data?.isCurvedGroup || it.data?.isSpacedGroup));
    let selected = item;
    if (!selected || !esObjetivoTexto(selected)) {
        const lista = Array.isArray(window.selectedItems) ? window.selectedItems : [];
        selected = lista.find(esObjetivoTexto)
            || window.selectedItem
            || (lista.length ? lista[lista.length - 1] : null);
    }
    window._ekkoTextVectorDispatch = {
        selected: selected ? {
            className: selected.className || selected.constructor?.name || null,
            label: selected.data?.label ?? null,
            clipGroup: !!selected.data?.clipGroup,
            childCount: selected.children?.length ?? 0
        } : null,
        at: Date.now()
    };
    const resultado = await weldText(selected);
    if (!resultado) {
        notice("No se pudo convertir el texto a vector. Revisa que haya un texto seleccionado y que su tipografía tenga archivo vectorial (TTF/OTF).", { kind: "warn" });
    }
    return resultado;
}

export function toggleBold(item) {
    const owner = resolveTextTarget(item);
    if (!owner) return;
    if (typeof window.saveHistory === 'function') window.saveHistory();
    const current = (owner.className === "PointText" ? owner.fontWeight : owner.data?.fontWeight) || "normal";
    setFontAttribute(owner, "fontWeight", current === "bold" ? "normal" : "bold");
}

export function toggleItalic(item) {
    const owner = resolveTextTarget(item);
    if (!owner) return;
    if (typeof window.saveHistory === 'function') window.saveHistory();
    const current = (owner.className === "PointText" ? owner.fontStyle : owner.data?.fontStyle) || "normal";
    setFontAttribute(owner, "fontStyle", current === "italic" ? "normal" : "italic");
}

/* La linea del subrayado es GEOMETRIA, no un trazo.

   Antes era un Path.Line con strokeWidth 2 / paper.view.zoom. Eso hacia
   dos cosas malas a la vez: el grosor cambiaba cada vez que el cliente
   hacia zoom, de modo que el SVG grabado no era determinista; y en el
   laser un trazo es una linea de corte, no un subrayado grabado. El
   grosor ademas era FIJO en 2 unidades, asi que un texto de 12 y otro
   de 200 salian con el mismo rayado.

   Ahora es un rectangulo relleno, con grosor y separacion
   proporcionales al cuerpo.

   R23 (reclamo del dueño 2026-11-19): la linea se apoyaba en
   bounds.bottom, que en Paper.js trae el descenso COMPLETO (las colas
   de g p q y). Con cuerpo 48 eso dejaba la linea a ~16px de la linea
   base (33% del cuerpo) y el subrayado flotaba lejos del texto, nada
   que ver con como subraya un editor de texto. Ahora se apoya en la
   LINEA BASE (target.point.y en un PointText) con un aire chico y
   proporcional al cuerpo: pegado al texto sin tocarlo, es lo que
   el dueño espera.

   R30: extrada de toggleUnderline para que transformCase (mayúsculas/
   minúsculas/titular) pueda REHACER la linea sobre los bounds nuevos
   sin duplicar la matemática ni apagar y prender el subrayado. */
function pintarLineaSubrayado(group, target) {
    if (!group || !target) return null;
    const vieja = group.children && group.children.find(c => c.data?.isUnderlineLine);
    if (vieja) vieja.remove();
    const bounds = target.bounds;
    const size = textFontSize(target) || 42;
    const grosor = Math.max(0.4, size * 0.055);
    const baseline = (target.className === "PointText"
        && target.point && Number.isFinite(target.point.y))
        ? target.point.y
        : bounds.bottom - size * 0.30;
    const top = baseline + size * 0.08;
    const underlineLine = new paper.Path.Rectangle({
        rectangle: new paper.Rectangle(bounds.left, top, bounds.width, grosor),
        fillColor: target.fillColor || target.strokeColor || new paper.Color(0),
        strokeColor: null,
        strokeWidth: 0
    });
    underlineLine.data = { isUnderlineLine: true, isUnderlineGeometry: true };
    group.addChild(underlineLine);
    return underlineLine;
}

export function toggleUnderline(item) {
    /* Un grupo YA subrayado se quita antes de resolver el texto de adentro.
       Si se buscara primero el PointText hijo, el comando volveria a subrayar
       POR DENTRO en vez de sacar el subrayado de afuera, y cada pulsacion
       anidaba un grupo nuevo. El orden importa: primero se pregunta si ya esta
       subrayado, despues se resuelve el texto. */
    const owner = getPublicOwner(item) || item;
    if (!owner || owner.data?.locked) return;
    if (typeof window.saveHistory === 'function') window.saveHistory();

    const target = (owner instanceof paper.Group && owner.data?.isUnderlinedGroup)
        ? owner
        : resolveTextTarget(owner);
    if (!target) return;

    /* R34 (REGLA DEL DUEÑO: "si el texto todavia es texto y no vector debe
       poder aplicar todos los botones"): subrayar texto curvado o espaciado
       AHORA SE APLICA. El veto era de R31, cuando ningun rebuild repintaba
       la linea y el grupo quedaba con una linea vieja apuntando a geometria
       que ya no existia. Hoy TODOS los caminos de reconstruccion rehacen la
       linea sobre la geometria nueva: setFontAttribute (negrita/cursiva/
       cuerpo), applyFontFamily (fuente), transformCase (mayusculas),
       applyTextSpacing (espaciado, desde R31) y applyTextCurve (curvar,
       R34). La linea sigue siendo geometria hermana del grupo subrayado. */

    if (target instanceof paper.Group && target.data?.isUnderlinedGroup) {
        const line = target.children.find(c => c.data?.isUnderlineLine);
        const originalText = target.children.find(c => c !== line);
        if (originalText && line) {
            const parent = target.parent;
            const index = parent.children.indexOf(target);
            parent.insertChild(index, originalText);
            line.remove();
            target.remove();
            if (window.selectedItem === item || window.selectedItem === target) {
                window.commitSelection?.(originalText, [originalText]);
                window.updateSelectionBox(originalText);
            }
        }
    } else {
        /* La linea del subrayado es GEOMETRIA, no un trazo: la dibuja
           pintarLineaSubrayado (misma matemática R23 que usa transformCase
           para rehacer la linea sobre los bounds nuevos). */
        const group = new paper.Group();
        group.data = { ...target.data, isUnderlinedGroup: true };
        const parent = target.parent;
        if (parent) {
            const index = parent.children.indexOf(target);
            parent.insertChild(index, group);
        }
        group.addChild(target);
        pintarLineaSubrayado(group, target);

        if (window.selectedItem === item || window.selectedItem === target) {
            window.commitSelection?.(group, [group]);
            window.updateSelectionBox(group);
        }
    }
    paper.view.update();
}

/* ================================================================== */
/* R30 · CASE COMO EN WORD (fila 3 del hogar TIPOGRAFÍA)               */
/* ================================================================== */

/** Convierte el string al modo pedido. "titular" = cada palabra con
    mayúscula inicial (respeta lo que ya va después de una apóstrofe). */
function cambiarModoDeTexto(txt, modo) {
    if (modo === "mayusculas") return txt.toUpperCase();
    if (modo === "minusculas") return txt.toLowerCase();
    if (modo === "titular") {
        return txt.toLowerCase().replace(/(^|[\s\u2014\u2013\-—/·.,;:()¿¡"']+)(\p{L})/gu,
            (m, sep, letra) => sep + letra.toUpperCase());
    }
    return txt;
}

/**
 * Aplica MAYÚSCULAS / minúsculas / Cada Palabra Al Texto Seleccionado.
 *
 * Funciona en las 4 formas de texto que existen en el lienzo:
 *   · PointText plano          -> se cambia .content
 *   · grupo curvado            -> se cambia data.textString y se reconstruye
 *   · grupo espaciado          -> igual (rebuild desde el string)
 *   · grupo subrayado          -> se transforma el PointText de adentro y se
 *                                 REHACE la linea sobre los bounds nuevos
 *                                 (sin duplicar el subrayado)
 *
 * El cambio es UN SOLO paso de historial (saveHistory antes), como cualquier
 * otro botón de la cinta.
 */
export function transformCase(item, modo) {
    const owner = resolveTextTarget(item);
    if (!owner || owner.data?.locked) return false;

    const obtenerTexto = () => {
        if (owner.className === "PointText") return String(owner.content ?? "");
        if (owner.data?.textString != null) return String(owner.data.textString);
        /* Grupo subrayado SIN textString (su data copia la del PointText):
           el string vive en el hijo plano. */
        const flat = owner.children?.find(c => c.className === "PointText");
        return String(flat?.content ?? "");
    };
    const original = obtenerTexto();
    const nuevo = cambiarModoDeTexto(original, modo);
    if (nuevo === original) return false;   // ya estaba en ese modo: nada que hacer

    if (typeof window.saveHistory === "function") window.saveHistory();

    if (owner.className === "PointText") {
        owner.content = nuevo;
        /* Un PointText SUBRAYADO vive adentro de su grupo (según venga
           resolveTextTarget): se repinta la linea sobre los bounds nuevos y
           la caja de seleccion mide el GRUPO, igual que toggleUnderline. */
        const grupo = owner.parent?.data?.isUnderlinedGroup ? owner.parent : null;
        if (grupo) pintarLineaSubrayado(grupo, owner);
        paper.view.update();
        window.updateSelectionBox?.(grupo || owner);
        return true;
    }

    owner.data.textString = nuevo;

    if (owner.data?.isUnderlinedGroup) {
        /* El texto de adentro cambia de tamaño (mayúsculas son más anchas):
           primero se reconstruye el PointText y después se REHACE la linea
           sobre los bounds nuevos, sin duplicarla. */
        const flat = owner.children?.find(c => c.className === "PointText");
        if (flat) flat.content = nuevo;
        pintarLineaSubrayado(owner, flat || owner);
        paper.view.update();
        window.updateSelectionBox?.(owner);
        return true;
    }

    if (owner.data?.isSpacedGroup || owner.data?.isCurvedGroup || owner.data?.curvature) {
        /* Reconstruye desde data.textString, que ya lleva el string nuevo. */
        const reconstruido = rebuildEKKOTextOwner(owner, {});
        const aplicar = (final) => {
            if (!final) return;
            if (window.selectedItem === owner || window.selectedItem === final) {
                window.commitSelection?.(final, [final]);
            }
            window.updateSelectionBox?.(final);
            paper.view.update();
        };
        if (reconstruido && typeof reconstruido.then === "function") {
            reconstruido.then(aplicar);
        } else {
            aplicar(reconstruido);
        }
        return true;
    }

    paper.view.update();
    window.updateSelectionBox?.(owner);
    return true;
}
