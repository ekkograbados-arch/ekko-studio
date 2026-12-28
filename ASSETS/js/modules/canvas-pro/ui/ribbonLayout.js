/* =========================================================================
   EKKO STUDIO — RIBBON LAYOUT (Ronda 15 · panel superior tipo CAD)

   Maqueta el panel superior según la maqueta v3 APROBADA por el dueño
   (maqueta-cinta-cad.html): hogares con TÍTULO ABAJO, altura uniforme,
   botones grandes (icono arriba, nombre abajo) en CREAR y botones chicos
   (icono + nombre) apilados en columnas de 3 en el resto. Flechas de
   desborde a nivel de BANDA COMPLETA, nunca adentro de un hogar.

   IMPORTANTE: no se recrea ningún botón. Se MOVEN los nodos del DOM, así
   que se conservan id, onclick, data-ekko-command y data-fusion-btn.

   De dónde salen los botones:
     - #topBar (los originales) -> hogares según toolbarManifest.GROUPS.
     - .size-control-group de #contextual-toolbar -> hogar TAMAÑO
       (los campos duplicados objFontSize/objCurveRadius/... van a un
       reservorio OCULTO: hay módulos que los leen y escriben, no se
       pueden borrar).
     - #ctxTextControls -> campos del hogar TIPOGRAFÍA (selector de fuente,
       tamaño) y Soldar Texto, que pasa al hogar CONVERSIÓN. Los campos de
       Curvar/Espaciar y Girar letras esperan en #ekkoTextPanelParking hasta
       que commandParameters.js los monta en su panel.
     - #btnCtxFlipH/#btnCtxFlipV -> hogar ORGANIZAR (Voltear H / Voltear V),
       etiquetados flipH/flipV para que el manifiesto los gobierne.
     - #pro-layout-toolbar (banda reservorio oculta) -> se ADOPTAN solo los
       que no duplican a uno de #topBar: Centrar H/V/total, Distribuir H/V
       y Cotas. Alinear-direcciones y capas quedan allá: la cinta ya tiene
       Alinear (genérico) y Subir/Bajar/Frente/Fondo propios.

   Este módulo NO decide visibilidad de botones (eso es ribbonRenderer);
   solo decide DÓNDE están, oculta el hogar que quedó sin nada visible y
   pinta las flechas de banda.
   ========================================================================= */

import { GROUPS, BY_LEGACY } from "./toolbarManifest.js";

const RESERVORIO_ID = "ekkoRibbonReservorio";
const PARKING_TEXTO_ID = "ekkoTextPanelParking";
const CLASE_FLECHA = "ekko-banda-flecha";
const NODOS_PANEL_TEXTO = [
  "ctxTextCurvature", "ctxCurveRadius", "ctxTextSpacingSlider",
  "ctxTextSpacing", "btnCtxRotateLetters", "ekkoBendPopup"
];

/** Botones sin manifiesto que igual pertenecen a un hogar por su oficio.
 *  Quedó VACÍO: todos los botones del panel superior están bajo contrato. */
const FORCE_GROUP = Object.freeze({});

/* Campos duplicados de la caja de selección que viven dentro de
   .size-control-group pero NO son del hogar Tamaño (son de Tipografía y
   Curvar). Los módulos (rotationController, textToolbar, contextualMenu)
   los leen por id: van a un reservorio oculto, nunca se eliminan. */
const CAMPOS_DUPLICADOS = ["objFontSize", "objCurveRadius", "objBendAngleVal", "objTextSpacingSlider", "objTextSpacing"];

/* Orden de nodos dentro de cada hogar. Se re-aplica en cada sync, así que
   el orden queda estable aunque la adopción corra muchas veces.
   R27: `tamano` NO figura — todos sus controles quedan anidados dentro de
   .size-control-group (la grilla de 3 columnas), así que el hogar no tiene
   hijos sueltos que reordenar y este bucle no debe tocarlo. */
const ORDEN_HOGARES = {
  portapapeles: ['[data-fusion-btn="delete"]', '[data-fusion-btn="duplicate"]',
                 '[data-fusion-btn="copy"]',   '[data-fusion-btn="paste"]',
                 '[data-fusion-btn="exportSel"]'],
  organizar:    ['[data-fusion-btn="align"]',   '[data-fusion-btn="group"]',
                 '[data-fusion-btn="ungroup"]', '[data-fusion-btn="distribute"]',
                 '[data-fusion-btn="centerH"]', '[data-fusion-btn="centerV"]',
                 '[data-fusion-btn="centerBoth"]',
                 '[data-fusion-btn="flipH"]',   '[data-fusion-btn="flipV"]',
                 '[data-fusion-btn="bringForward"]', '[data-fusion-btn="sendBackward"]',
                 '[data-fusion-btn="toFront"]', '[data-fusion-btn="toBack"]'],
  /* R27: el orden ES la grilla (2 columnas). Se agrupan por afinidad para
     que cada fila tenga sentido y la columna 1 no crezca de más:
     zoom con su atajo 100%, reglas con guías, cotas sola. */
  lienzo:       ['[data-fusion-btn="zoom"]', '[data-fusion-btn="zoomReset"]',
                 '[data-fusion-btn="rulers"]', '[data-fusion-btn="guides"]',
                 '[data-fusion-btn="measurements"]'],
  imagen:       ['[data-fusion-btn="removeBg"]', '[data-fusion-btn="editCutout"]'],
  trazar:       ['[data-fusion-btn="outline"]', '[data-fusion-btn="traceImage"]',
                 '[data-fusion-btn="textToVector"]', '[data-fusion-btn="ctxWeld"]'],
  vector:       ['[data-fusion-btn="editNodes"]', '[data-fusion-btn="cutSegment"]',
                 '[data-fusion-btn="decomposeVector"]', '[data-fusion-btn="audit"]',
                 '[data-fusion-btn="ctxDeleteNode"]', '[data-fusion-btn="ctxExitNodeEdit"]'],
  fusion:       ['[data-fusion-btn="fusion"]', '[data-fusion-btn="unfusion"]',
                 '[data-fusion-btn="editFusionImage"]'],
  huecos:       ['[data-fusion-btn="calado"]', '[data-fusion-btn="rellenar"]',
                 '[data-fusion-btn="solidHole"]'],
  booleanas:    ['[data-fusion-btn="booleanUnion"]', '[data-fusion-btn="booleanSubtract"]',
                 '[data-fusion-btn="booleanIntersect"]', '[data-fusion-btn="booleanDifference"]'],
  texto:        ['[data-fusion-btn="campoFuente"]', '[data-fusion-btn="campoTamanoFuente"]',
                 '[data-fusion-btn="ctxBold"]', '[data-fusion-btn="ctxItalic"]',
                 '[data-fusion-btn="ctxUnderline"]',
                 /* R30: los tres de case van DESPUÉS de Subrayado para que
                    la grilla de 3 filas caiga en el orden pedido — sin
                    listarlo acá, los botones nuevos quedaban como "otros"
                    y este bucle los dejaba PRIMERO (fila case arriba de
                    Fuente/Tamaño, medido en runtime). */
                 '[data-fusion-btn="ctxCaseUpper"]', '[data-fusion-btn="ctxCaseLower"]',
                 '[data-fusion-btn="ctxCaseTitle"]'],
  /* R33 · P3: el orden ES la fila (nombre → barra → caja). Los selectores
     apuntan a las FILAS, no a los botones: los botones ahora viven
     adentro de la fila y ":scope >" ya no los veria. */
  curvar:       ['[data-ekko-fila="curvar"]', '[data-ekko-fila="espaciar"]']
};

/* Icono dos-tonos del sprite para reemplazar el <i> de FontAwesome en los
   botones adoptados. Los que no están en el sprite no se tocan. */
const SWAP_ICONOS = {
  proBtnCenterH:            { icono: "ekko-centrar-h",   texto: "Centrar H" },
  proBtnCenterV:            { icono: "ekko-centrar-v",   texto: "Centrar V" },
  proBtnCenterBoth:         { icono: "ekko-centrar",     texto: "Centrar total" },
  proBtnDistributeH:        { icono: "ekko-distribuir-h", texto: "Distribuir H" },
  proBtnDistributeV:        { icono: "ekko-distribuir-v", texto: "Distribuir V" },
  proBtnToggleMeasurements: { icono: "ekko-cotas",       texto: "Cotas" },
  btnCtxFlipH:              { icono: "ekko-voltear",     texto: "Voltear H" },
  btnCtxFlipV:              { icono: "ekko-voltear-v",   texto: "Voltear V" },
  btnCtxBold:               { icono: "ekko-negrita" },
  btnCtxItalic:             { icono: "ekko-cursiva" },
  btnCtxUnderline:          { icono: "ekko-subrayado" },
  btnCtxWeld:               { icono: "ekko-soldar" },
  btnCtxRotateLetters:      { icono: "ekko-rotar" },
  btnCtxDeleteNode:         { icono: "ekko-eliminar" },
  btnSizeLockContext:       { icono: "ekko-candado" },
  btnCtxDelete:             { icono: "ekko-eliminar" },
  btnCtxDuplicate:          { icono: "ekko-duplicar" },
  btnCtxToFront:            { icono: "ekko-frente",   texto: "Al frente" },
  btnCtxForward:            { icono: "ekko-subir" },
  btnCtxBackward:           { icono: "ekko-bajar" },
  btnCtxToBack:             { icono: "ekko-fondo",    texto: "Al fondo" }
};

let layout = null;
let medicionFlechas = 0;
let observadorFlechas = null;

/* ------------------------------------------------------------------ */
/* RESERVORIO OCULTO de campos que otros módulos siguen usando         */
/* ------------------------------------------------------------------ */
function asegurarReservorio() {
  let r = document.getElementById(RESERVORIO_ID);
  if (r) return r;
  r = document.createElement("div");
  r.id = RESERVORIO_ID;
  r.setAttribute("aria-hidden", "true");
  /* Nada de display:none: los inputs de un contenedor oculto son medibles
     pero algunos navegadores les reducen el layout; queda fuera de pantalla
     y con tamaño real para que las librerías que lo leen no se confundan. */
  r.style.cssText = "position:absolute;left:-9999px;top:0;width:0;height:0;overflow:hidden;";
  const ancla = document.getElementById("contextual-toolbar") || document.body;
  ancla.appendChild(r);
  return r;
}

function asegurarParkingTexto() {
  let p = document.getElementById(PARKING_TEXTO_ID);
  if (p) return p;
  p = document.createElement("div");
  p.id = PARKING_TEXTO_ID;
  p.className = "ekko-text-panel-parking";
  p.setAttribute("aria-hidden", "true");
  p.setAttribute("inert", "");
  p.style.cssText = "position:absolute;left:-9999px;top:0;width:0;height:0;overflow:hidden;visibility:hidden;";
  document.body.appendChild(p);
  return p;
}

function aparcarNodoPanelTexto(node) {
  /* R33 · P3: si el nodo ya vive DENTRO de la cinta (fila del hogar
     Curvar y espaciar), no se lo puede llevar al parking: ahi esta su
     lugar visible. Solo se aparca lo que este suelto en el panel de
     seleccion o en la superficie de parametros. */
  if (!node || node.closest("#ekkoParamSurface") || node.closest("#contextual-toolbar") || node.closest("#topBar")) return;
  const parking = asegurarParkingTexto();
  if (node.parentElement !== parking) parking.appendChild(node);
}

/* ------------------------------------------------------------------ */
/* R33 · P3 — FILAS DEL HOGAR "Curvar y espaciar"                      */
/* Cada nombre lleva su CAJA NUMERICA + su BARRA DESLIZABLE a la vista, */
/* sin tener que clicar nada (pedido literal del dueño). Los nodos son   */
/* los MISMOS del panel de parametros: si la banda no puede mostrarlos   */
/* (modo compacto), el clic en Curvar/Espaciar abre el hogar DERECHO con */
/* estos mismos nodos y, al cerrar, commandParameters los devuelve a su  */
/* fila (registra el origen al montar).                                 */
/* ------------------------------------------------------------------ */
const FILAS_CURVAR = [
  { fila: "curvar",   boton: "btnTopTextCurve",
    nodos: ["ctxTextCurvature", "ctxCurveRadius", "btnCtxRotateLetters"] },
  { fila: "espaciar", boton: "btnTopTextSpacing",
    nodos: ["ctxTextSpacingSlider", "ctxTextSpacing"] }
];

function armarFilasCurvar() {
  const home = layout && layout.groups.get("curvar");
  if (!home || !home.body || !home.el.isConnected) return;
  FILAS_CURVAR.forEach(def => {
    let fila = home.body.querySelector(':scope > [data-ekko-fila="' + def.fila + '"]');
    if (!fila) {
      fila = document.createElement("div");
      fila.className = "ekko-curvar-fila";
      fila.dataset.ekkoFila = def.fila;
      home.body.appendChild(fila);
    }
    const meter = id => {
      const nodo = document.getElementById(id);
      if (!nodo || nodo.parentElement === fila) return;
      /* La CAJA numerica vive dentro de su <label> ("Radio ..."): se mueve
         la pastilla entera; el input suelto romperia la etiqueta. */
      const pastilla = (nodo.tagName === "INPUT" && nodo.closest("label.toolbar-number-label"))
        ? nodo.closest("label") : nodo;
      if (pastilla.parentElement !== fila) fila.appendChild(pastilla);
    };
    meter(def.boton);
    def.nodos.forEach(meter);
  });
}

/* ------------------------------------------------------------------ */
/* HOGAR CAD                                                           */
/* ------------------------------------------------------------------ */
function makeGroup(def) {
  const el = document.createElement("div");
  el.className = "ekko-ribbon-group";
  el.dataset.group = def.key;
  if (def.modo) el.dataset.modo = def.modo;

  const body = document.createElement("div");
  body.className = "ekko-ribbon-group-body";

  const head = document.createElement("div");
  head.className = "ekko-ribbon-group-head";
  head.setAttribute("role", "button");
  head.setAttribute("tabindex", "0");
  head.setAttribute("aria-expanded", "true");
  head.title = `Plegar / desplegar el hogar ${def.label}`;

  const title = document.createElement("span");
  title.className = "ekko-ribbon-group-title";
  title.textContent = def.label;
  head.appendChild(title);

  // Cuerpo primero, título después: el TÍTULO QUEDA ABAJO (maqueta CAD).
  el.appendChild(body);
  el.appendChild(head);

  const toggle = () => {
    const collapsed = el.classList.toggle("is-collapsed");
    head.setAttribute("aria-expanded", collapsed ? "false" : "true");
  };
  head.addEventListener("click", toggle);
  head.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggle(); }
  });

  return { el, body, head, def };
}

/** ¿Este nodo es un contenedor de botones o un botón suelto? */
function nodesOf(child) {
  if (child.matches && child.matches("button")) return [child];
  if (child.querySelectorAll) return [...child.querySelectorAll("button")];
  return [];
}

/* ------------------------------------------------------------------ */
/* BOTONES NUEVOS (solo los que no existen en ningún DOM)              */
/* ------------------------------------------------------------------ */
function crearBoton(legacy, etiqueta, iconoId, onclickAttr) {
  if (document.querySelector(`#topBar [data-fusion-btn="${legacy}"]`)) return null;
  const b = document.createElement("button");
  b.className = "btn-action";
  b.dataset.fusionBtn = legacy;
  b.title = etiqueta;
  b.setAttribute("aria-label", etiqueta);
  /* Normalización del id del símbolo: algunos callers ya pasan el id COMPLETO
     ("ekko-copiar"); anteponer "ekko-" daba "ekko-ekko-copiar" y el <use> no
     encontraba el símbolo (botón sin icono). */
  const idSimbolo = String(iconoId || "").replace(/^ekko-/, "");
  b.innerHTML =
    `<svg class="ekko-ic" aria-hidden="true"><use href="${SPRITE_V}ekko-${idSimbolo}"></use></svg> ${etiqueta}`;
  if (onclickAttr) b.setAttribute("onclick", onclickAttr);
  return b;
}

/* ------------------------------------------------------------------ */
/* ADOPCIÓN (idempotente: corre en cada sync)                          */
/* ------------------------------------------------------------------ */
function etiquetar(btn, legacy) {
  if (!btn) return;
  /* SE FORZA el valor: panelCommandBridge etiqueta los proBtn con mapas
     gruesos (proBtnCenterH -> "align") y pisaría el nombre fino del hogar. */
  btn.dataset.fusionBtn = legacy;
}

function ponerIcono(btn, iconoId) {
  if (!btn || !iconoId) return;
  if (btn.querySelector("svg.ekko-ic")) return; // ya tiene icono del sprite
  const i = btn.querySelector("i");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "ekko-ic");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = `<use href="${SPRITE_V}${iconoId}"></use>`;
  if (i) { i.replaceWith(svg); return; }
  /* Sin <i> (el candado de la caja trae un glifo de texto): se reemplaza
     el contenido por el icono del sprite. */
  btn.textContent = "";
  btn.appendChild(svg);
}

/* Etiqueta visible para boton solo-icono (R25): el dueño pidio que las
   cajas mudas no existan. Solo agrega si el boton NO tiene texto, para no
   duplicar lo que el HTML ya trae. */
function etiquetaVisible(btn, texto) {
  if (!btn || !texto || btn.textContent.trim()) return;
  const t = document.createElement("span");
  t.className = "ekko-btn-txt";
  t.textContent = texto;
  btn.appendChild(t);
}

/* Cache-busting del sprite (R18): los <use> con href fijo heredan la copia
   del navegador; si el sprite se actualizó (candado, rotar…), el cliente
   seguía viendo el VIEJO y los íconos nuevos salían vacíos. La versión se
   sube a mano cuando cambie el sprite. R29: v=21 — ekko-candado-abierto
   con el arco levantado (hueco claro) para que se vea el estado libre.
   R30: v=22 — 3 símbolos nuevos de CASE (ekko-mayusculas/minusculas/
   titular, texto AA/aa/Aa) para la fila 3 del hogar TIPOGRAFÍA. */
const SPRITE_V = "ASSETS/ui/ekko-icons.svg?v=22#";

function adoptar() {
  if (!layout) return;
  const g = key => layout.groups.get(key);

  NODOS_PANEL_TEXTO.forEach(id => aparcarNodoPanelTexto(document.getElementById(id)));
  /* R33 · P3: filas [nombre | barra | caja] del hogar Curvar y espaciar.
     Va DESPUES de aparcar: recien entonces los nodos estan libres para
     entrar a su fila. */
  armarFilasCurvar();

  const mover = (node, key, contenedor) => {
    if (!node) return;
    /* `contenedor` permite anidar un nodo dentro de OTRO nodo ya adoptado
       (R27: los botones de escala viven dentro de la grilla .size-control-group,
       no como hijos sueltos del hogar). Sin contenedor, va al cuerpo del hogar. */
    const destino = contenedor || (g(key) && g(key).body);
    if (!destino) return;
    /* CHROME UNIFORME (queja: "hay hogares que tienen textos e iconos pero
       no botones"). Los botones adoptados llegan con la clase .toolbar-btn
       del panel de selección, que NO está en la lista de selectores del
       vidrio esmerilado de ekko-espacio.css (ahí solo entran
       #topBar .btn-action y #contextual-toolbar .toolbar-btn): en la cinta
       quedaban pelados, sin borde ni fondo, pareciendo texto suelto. Al
       entrar al hogar se les agrega .btn-action, así heredan el mismo chip
       de vidrio que los botones nativos de la cinta. Los grupos y campos
       (div/span) no se tocan: solo BOTONES. */
    if (node.tagName === "BUTTON") node.classList.add("btn-action");
    if (node.parentElement !== destino) destino.appendChild(node);
  };

  /* --- 1. CAJA DE SELECCIÓN -> hogar TAMAÑO ------------------------- */
  const sizeGroup = document.querySelector("#contextual-toolbar .size-control-group");
  if (sizeGroup) {
    if (!sizeGroup.dataset.ekkoAdoptado) {
      sizeGroup.dataset.ekkoAdoptado = "1";
      etiquetar(sizeGroup, "size");
      const reservorio = asegurarReservorio();
      [...sizeGroup.children].forEach(node => {
        const propio = node.id && CAMPOS_DUPLICADOS.includes(node.id);
        const interno = node.querySelector && CAMPOS_DUPLICADOS.some(id => node.querySelector("#" + id));
        if (propio || interno) reservorio.appendChild(node);
      });
      const candado = document.getElementById("btnSizeLockContext");
      if (candado) ponerIcono(candado, "ekko-candado");
    }
    mover(sizeGroup, "tamano");
  }

  /* --- 2. TIPOGRAFÍA (desde #ctxTextControls) ------------------------ */
  const envolver = (node, legacy) => {
    if (!node) return null;
    if (node.parentElement && node.parentElement.dataset.fusionBtn === legacy) {
      return node.parentElement; // ya envuelto
    }
    const span = document.createElement("span");
    span.className = "ekko-ribbon-campo";
    span.dataset.fusionBtn = legacy;
    node.replaceWith(span);
    span.appendChild(node);
    return span;
  };
  const fuente = document.getElementById("ctxFontSelector");
  if (fuente) envolver(fuente, "campoFuenteNativo"); // queda donde está: es display:none
  /* R19-3: el selector REAL de fuente es el dropdown custom (trigger +
     lista); sin adoptarlo, el hogar TIPOGRAFÍA quedaba con una caja
     invisible y sin manera de elegir tipografía. La lista se ancla al body
     al abrirse (contextualMenu.js:431), así que sobrevive al traslado.

     R30 · TERCER DESTINO: cascadeToolbar (cajaCamposDeTexto) puede subir
     el dropdown a #ekkoCamposTexto ANTES de que la cinta lo adopte; sin
     este fallback la celda Fuente no aparecía en el hogar. Se busca en los
     tres hogares posibles — el que lo tenga, lo suelta a la cinta. */
  const fuenteDropdown = document.querySelector("#ctxTextControls .custom-font-dropdown") ||
                         document.querySelector("#contextual-toolbar .custom-font-dropdown") ||
                         document.querySelector("#ekkoCamposTexto .custom-font-dropdown");
  if (fuenteDropdown) {
    const campo = envolver(fuenteDropdown, "campoFuente");
    mover(campo, "texto");
    /* R30: etiqueta estática "Fuente" a la izquierda de la celda — misma
       pastilla-etiqueta que "Tamaño", para que la fila 1 lea simétrica
       [Fuente | nombre▾] [Tamaño | caja]. El nombre real de la tipografía
       lo pinta el trigger (.selected-font-trigger span) al seleccionar
       texto (contextualMenu.js:1249). IDEMPOTENTE: sync() corre en cada
       render, la etiqueta se crea solo si aún no está. */
    if (!campo.querySelector(":scope > .ekko-campo-etiqueta")) {
      const lblFuente = document.createElement("span");
      lblFuente.className = "ekko-campo-etiqueta";
      lblFuente.textContent = "Fuente";
      campo.insertBefore(lblFuente, fuenteDropdown);
    }
  }
  const tamFuente = document.getElementById("ctxFontSize");
  if (tamFuente) {
    /* R30: misma pastilla-etiqueta que Alto/Ancho del hogar TAMAÑO —
       "Tamaño" a la izquierda de la celda y la caja a la derecha
       (space-between), para que el concepto sea el mismo en todos los
       hogares: texto + caja numérica en la misma celda.

       IDEMPOTENTE (sync() corre en CADA render del renderer): primero se
       pregunta si el input ya está dentro de la etiqueta; recién ahí se
       crea. Sin esta guarda, la segunda pasada envolvía el label de nuevo
       y la celda salía anidada dos veces. */
    let lbl = tamFuente.parentElement;
    if (!lbl || !lbl.classList.contains("toolbar-number-label")) {
      lbl = document.createElement("label");
      lbl.className = "toolbar-number-label";
      lbl.title = "Tamaño de fuente en puntos";
      lbl.textContent = "Tamaño";
      tamFuente.replaceWith(lbl);
      lbl.appendChild(tamFuente);
    }
    mover(envolver(lbl, "campoTamanoFuente"), "texto");
  }
  /* --- 3. VOLTEAR H/V (desde #ctxImageControls) y nodos ------------- */
  ["btnCtxFlipH", "btnCtxFlipV"].forEach(id => {
    const b = document.getElementById(id);
    if (!b) return;
    etiquetar(b, id === "btnCtxFlipH" ? "flipH" : "flipV");
    const swap = SWAP_ICONOS[id];
    if (swap) ponerIcono(b, swap.icono);
    /* R25 (reclamo del dueño): SWAP_ICONOS ya declaraba "Voltear H/V" pero
       ESTE camino solo cambiaba el icono y la etiqueta declarada se perdia:
       el boton quedaba como caja muda de 28px. Se pinta el texto igual que
       en adoptarEmergente (Al frente / Al fondo). */
    if (swap) etiquetaVisible(b, swap.texto);
    if (b.parentElement && b.parentElement.closest("#contextual-toolbar")) mover(b, "organizar");
  });
  ["btnCtxDeleteNode", "btnCtxExitNodeEdit"].forEach(id => {
    const b = document.getElementById(id);
    if (b && b.parentElement && b.parentElement.closest("#contextual-toolbar")) mover(b, "vector");
  });
  /* R30 · HOGAR TIPOGRAFÍA EN 3 FILAS (pedido del dueño 18/12):
       fila 1 │ Fuente (2 columnas) │ Tamaño │
       fila 2 │ Negrita │ Cursiva │ Subrayado      ← con NOMBRE visible
       fila 3 │ AA │ aa │ Aa  (case como en Word)
     El orden del array ES el orden de la grilla: los botones de case van
     DESPUÉS de Subrayado para que la fila 3 quede al fondo. */
  ["btnCtxBold", "btnCtxItalic", "btnCtxUnderline",
   "btnCtxCaseUpper", "btnCtxCaseLower", "btnCtxCaseTitle",
   "btnCtxWeld", "btnCtxRotateLetters"].forEach(id => {
    const b = document.getElementById(id);
    if (!b) return;
    const swapIcono = SWAP_ICONOS[id];
    if (swapIcono) ponerIcono(b, swapIcono.icono);
    if (id === "btnCtxRotateLetters") return;
    if (b.parentElement && b.parentElement.closest("#contextual-toolbar")) {
      mover(b, id === "btnCtxWeld" ? "trazar" : "texto");
    }
    /* Nombre visible en la fila 2 (mismo concepto que Agrandar/Achicar). */
    if (id === "btnCtxBold") etiquetaVisible(b, "Negrita");
    if (id === "btnCtxItalic") etiquetaVisible(b, "Cursiva");
    if (id === "btnCtxUnderline") etiquetaVisible(b, "Subrayado");
    /* R30 · fila 3 CASE estilo Word: cada etiqueta se escribe EN EL CASO que
       produce (MAYÚSCULAS pasa el texto a mayúsculas, minúsculas a
       minúsculas, Cada Palabra a título). El comentario completo va en el
       title (gris, al pasar el mouse) por si el nombre no entra. */
    if (id === "btnCtxCaseUpper") etiquetaVisible(b, "MAYÚSCULAS");
    if (id === "btnCtxCaseLower") etiquetaVisible(b, "minúsculas");
    if (id === "btnCtxCaseTitle") etiquetaVisible(b, "Cada Palabra");
  });

  /* --- 4. BANDA RESERVORIO (#pro-layout-toolbar) -------------------- */
  const bandaPro = document.getElementById("pro-layout-toolbar");
  if (bandaPro) {
    const porId = id => bandaPro.querySelector("#" + id);
    const adoptarPro = (id, legacy, key) => {
      const b = porId(id);
      if (!b) return;
      etiquetar(b, legacy);
      const swap = SWAP_ICONOS[id];
      if (swap) ponerIcono(b, swap.icono);
      mover(b, key);
    };
    adoptarPro("proBtnCenterH", "centerH", "organizar");
    adoptarPro("proBtnCenterV", "centerV", "organizar");
    adoptarPro("proBtnCenterBoth", "centerBoth", "organizar");
    adoptarPro("proBtnDistributeH", "distribute", "organizar");
    adoptarPro("proBtnDistributeV", "distribute", "organizar");
    adoptarPro("proBtnToggleMeasurements", "measurements", "lienzo");
    /* Zoom 100% ya EXISTE en la banda (trae el lector de % y su propio
       onclick): se adopta tal cual, sin tocar su icono ni su etiqueta. */
    adoptarPro("pro-zoom-reset", "zoomReset", "lienzo");
    /* proBtnAlign* (6 direcciones) y proBtnCapa* quedan en el reservorio:
       la cinta ya trae Alinear genérico y Subir/Bajar/Frente/Fondo. */
  }

  /* --- 5. BOTONES NUEVOS: Copiar y Pegar --------------------------- */
  const copiar = crearBoton("copy", "Copiar", "ekko-copiar", "window.copySelected?.()");
  if (copiar) mover(copiar, "portapapeles");
  const pegar = crearBoton("paste", "Pegar", "ekko-pegar", "window.pasteSelected?.()");
  if (pegar) mover(pegar, "portapapeles");

  /* --- 7. BARRA EMERGENTE -> PANEL SUPERIOR (R18) ------------------
     El dueño: "en el panel superior deberían aparecer TODOS los controles
     que figuran en la barra emergente". Estos vivían SOLO ahí flotando
     sobre el lienzo. Los que la cinta ya tenía (Fusionar, Editar Nodos,
     Booleanas, Contorno…) quedan donde están: misma función, cero duplicados. */
  const adoptarEmergente = (id, legacy, key, contenedor) => {
    const b = document.getElementById(id);
    if (!b) return;
    etiquetar(b, legacy);
    const swap = SWAP_ICONOS[id];
    if (swap) ponerIcono(b, swap.icono);
    /* R19-3: botón solo-icono con etiqueta declarada (Al frente / Al fondo):
       en la cinta CAD los de capa llevan texto, igual que sus hermanos
       Subir/Bajar, para que no sean cajas mudas. */
    if (swap) etiquetaVisible(b, swap.texto);
    /* Exportar: el atajo vive en el title, no en la etiqueta visible. */
    if (id === "btnCtxExportSel") {
      const atajo = /\(Ctrl\+Shift\+C\)/.test(b.textContent);
      if (atajo) {
        [...b.childNodes].forEach(n => {
          if (n.nodeType === 3 && n.textContent.includes("(Ctrl+Shift+C)")) {
            n.textContent = n.textContent.replace(/\s*\(Ctrl\+Shift\+C\)\s*/g, " ").replace(/\s+/g, " ");
          }
        });
      }
      if (!b.title || !/Ctrl\+Shift\+C/.test(b.title)) b.title = "Exportar selección (Ctrl+Shift+C)";
    }
    mover(b, key, contenedor);
  };
  adoptarEmergente("btnCtxDelete", "delete", "portapapeles");
  adoptarEmergente("btnCtxDuplicate", "duplicate", "portapapeles");
  adoptarEmergente("btnCtxExportSel", "exportSel", "portapapeles");
  /* Escalar -/+ son operaciones de TAMAÑO: comparten su puerta (gris con
     motivo sin selección, mismo tooltip).
     R27 (dueño, estilo LightBurn): la escala y "Igualar" se ANIDAN dentro
     de la grilla de la caja de selección, no quedan como pastillas sueltas
     colgando del hogar. Así las tres filas del hogar Tamaño
     (Alto·Candado·Ancho / Rotación+barra / Agrandar·Igualar·Achicar)
     comparten las MISMAS columnas y se leen relacionadas. */
  const grillaTamano = () =>
    document.querySelector('#topBar .ekko-ribbon-group[data-group="tamano"] .size-control-group');
  const grilla = grillaTamano();
  /* Orden de la fila inferior: Agrandar · Igualar · Achicar. */
  adoptarEmergente("btnCtxScaleUp", "size", "tamano", grilla);
  adoptarEmergente("btnCtxEqualize", "equalize", "tamano", grilla);
  adoptarEmergente("btnCtxScaleDown", "size", "tamano", grilla);
  /* R25: -/+ de tamaño sin etiqueta (solo title). Con texto visible, igual
     que el resto del hogar Tamaño, para que no sean cajas mudas. */
  etiquetaVisible(document.getElementById("btnCtxScaleUp"), "Agrandar");
  etiquetaVisible(document.getElementById("btnCtxEqualize"), "Igualar");
  etiquetaVisible(document.getElementById("btnCtxScaleDown"), "Achicar");
  adoptarEmergente("btnCtxToFront", "toFront", "organizar");
  adoptarEmergente("btnCtxForward", "bringForward", "organizar");
  adoptarEmergente("btnCtxBackward", "sendBackward", "organizar");
  adoptarEmergente("btnCtxToBack", "toBack", "organizar");

  /* --- 6. ORDEN ESTABLE dentro de cada hogar ------------------------
     RE-APILAR un nodo lo saca y lo vuelve a poner aunque ya esté en su
     lugar, y eso RECORTA EL FOCO: sync corre en cada render, así que este
     bucle le robaba el foco al cliente en pleno tipeo de Ancho / Alto /
     Tamaño de fuente (el campo se quedaba en BODY y las teclas no
     llegaban: "no puedo cambiar el tamaño"). Ahora se arma la secuencia
     deseada y solo se toca el DOM si difiere; y si igualmente hubo que
     mover algo con un campo enfocado, se le devuelve el foco (y el cursor)
     al terminar. */
  const restaurarFoco = (foco) => {
    if (!foco || !document.contains(foco)) return;
    if (document.activeElement === foco) return;
    const ini = foco.selectionStart;
    const fin = foco.selectionEnd;
    try { foco.focus({ preventScroll: true }); } catch (_) { return; }
    if (ini != null && fin != null) {
      try { foco.setSelectionRange(ini, fin); } catch (_) { /* type=number no acepta */ }
    }
  };
  Object.entries(ORDEN_HOGARES).forEach(([key, selectores]) => {
    const home = g(key);
    if (!home) return;
    const cuerpo = home.body;
    const elegidos = [];
    selectores.forEach(sel => {
      cuerpo.querySelectorAll(":scope > " + sel).forEach(n => {
        const i = elegidos.indexOf(n);
        if (i >= 0) elegidos.splice(i, 1);   // un nodo que pega dos selectores va a la última
        elegidos.push(n);
      });
    });
    if (!elegidos.length) return;
    const actuales = [...cuerpo.children];
    const otros = actuales.filter(n => !elegidos.includes(n));
    const deseados = [...otros, ...elegidos];
    const yaOrdenado = deseados.length === actuales.length
      && deseados.every((n, i) => n === actuales[i]);
    if (yaOrdenado) return;                  // no se toca el DOM: nada de churn
    const foco = document.activeElement;
    const tocabaFoco = foco && cuerpo.contains(foco);
    elegidos.forEach(n => cuerpo.appendChild(n));
    if (tocabaFoco) restaurarFoco(foco);
  });
}

/* ------------------------------------------------------------------ */
/* ARMADO (una sola vez)                                               */
/* ------------------------------------------------------------------ */
function build() {
  const top = document.getElementById("topBar");
  if (!top || top.dataset.ekkoRibbon === "1") return layout;

  const surface = document.getElementById("ekkoTopContextSurface");
  const body = document.createElement("div");
  body.className = "ekko-ribbon-body";

  const groups = new Map();
  GROUPS.forEach(def => {
    const made = makeGroup(def);
    groups.set(def.key, made);
  });

  const trailing = [];
  const originals = [...top.children].filter(el => el !== surface);

  originals.forEach((child, index) => {
    const buttons = nodesOf(child);
    if (!buttons.length) {
      // Sin botones: selectionInfo, controles de panel… van al final.
      trailing.push(child);
      return;
    }
    buttons.forEach(btn => {
      const legacy = btn.dataset.fusionBtn || btn.dataset.ekkoCommand || null;
      let key = FORCE_GROUP[btn.id] || (legacy && BY_LEGACY.has(legacy) ? BY_LEGACY.get(legacy).group : null);
      if (key && !btn.dataset.fusionBtn && legacy && BY_LEGACY.has(legacy)) {
        btn.dataset.fusionBtn = legacy;
      }
      if (!key) {
        // Solo el primer bloque original son botones de creación (Cargar,
        // Agregar Texto, QR). Lo demás sin manifiesto se queda suelto.
        key = (index === 0) ? "creacion" : null;
      }
      if (key && groups.has(key)) groups.get(key).body.appendChild(btn);
      else trailing.push(btn);
    });
  });

  GROUPS.forEach(def => body.appendChild(groups.get(def.key).el));
  trailing.forEach(node => body.appendChild(node));

  /* Envoltorio con las flechas de desborde de la BANDA ENTERA (maqueta v3):
     viven FUERA del scroller (.ekko-ribbon-body) para no desplazarse con el
     contenido, igual que #banda-wrap en la maqueta. Cada hogar aparece
     siempre completo; si el conjunto no entra en el ancho, la flecha
     correspondiente se enciende. */
  const wrap = document.createElement("div");
  wrap.className = "ekko-banda-wrap";
  wrap.appendChild(body);
  const flechas = [
    { lado: "izq", delta: -1 },
    { lado: "der", delta: 1 }
  ].map(f => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = CLASE_FLECHA + " " + f.lado;
    /* Sin title (reclamo del dueño: el comentario SOLO de estas flechas es
       innecesario). El aria-label no se ve: queda para lectores de pantalla. */
    b.setAttribute("aria-label", f.lado === "izq" ? "Hogares hacia la izquierda" : "Hogares hacia la derecha");
    b.textContent = f.lado === "izq" ? "\u2039" : "\u203A";
    /* DESPACIO CON HOVER (reclamo R18: "debe fluir y desplazarse despacio,
       no automáticamente") + CLIC QUE ACELERA (directivo del dueño R21:
       "debería ser con clic también ya que avanza muy lento"): con el
       puntero encima la banda corre sola a velocidad constante (~90 px por
       segundo), suave y sin saltos, hasta el tope o hasta que sale el
       cursor; con clic salta de inmediato un tramo del ancho visible
       (medido antes del fix: el clic NO movía el scroll y a 1519px
       quedaban 10 botones fuera del área, detrás de la flecha). */
    const PIXELES_POR_SEGUNDO = 90;
    let ritmo = null;
    const parar = () => { if (ritmo) { cancelAnimationFrame(ritmo); ritmo = null; } };
    b.addEventListener("mouseenter", () => {
      parar();
      let ultimo = performance.now();
      const paso = (ahora) => {
        /* El timestamp de rAF es el INICIO del frame y puede ser ANTERIOR al
           performance.now() capturado en este handler (que corre dentro del
           procesamiento del input del MISMO frame): dt saldría negativo y el
           primer paso retrocedería, quedando clavado en el tope (medido en
           el arnés: la › no avanzaba nunca con el puntero real). Se salta
           ese frame y el siguiente ya trae dt positivo. */
        const dt = Math.min(100, ahora - ultimo);
        ultimo = ahora;
        if (dt <= 0) { ritmo = requestAnimationFrame(paso); return; }
        const antes = body.scrollLeft;
        body.scrollLeft += f.delta * PIXELES_POR_SEGUNDO * dt / 1000;
        if (body.scrollLeft === antes) { parar(); return; } // llegó al tope
        ritmo = requestAnimationFrame(paso);
      };
      ritmo = requestAnimationFrame(paso);
    });
    b.addEventListener("mouseleave", parar);
    b.addEventListener("blur", parar);
    /* CLIC (directivo del dueño R21): acelera el recorrido. Un paso de ~60%
       del ancho visible por clic (mínimo 240px), con scroll suave para que
       no salte; el hover lento de arriba sigue intacto. En los topes el
       scroll se autocorta solo (scrollBy clamp), así que clic al final no
       rompe nada. */
    b.addEventListener("click", () => {
      const paso = Math.max(240, Math.round(body.clientWidth * 0.6));
      body.scrollBy({ left: f.delta * paso, behavior: "smooth" });
    });
    wrap.appendChild(b);
    return b;
  });

  // Arrastrar o rodar la banda también refresca las flechas.
  body.addEventListener("scroll", programarMedicionFlechas, { passive: true });

  top.appendChild(wrap);
  top.dataset.ekkoRibbon = "1";
  layout = { top, body, wrap, groups, flechas };
  if (typeof ResizeObserver === "function") {
    observadorFlechas = new ResizeObserver(programarMedicionFlechas);
    observadorFlechas.observe(body);
    observadorFlechas.observe(top);
  }
  sync();
  return layout;
}

function medirFlechas() {
  medicionFlechas = 0;
  const current = build();
  if (!current) return;
  const body = current.body;
  const overflow = body.scrollWidth > body.clientWidth + 2;
  const max = body.scrollWidth - body.clientWidth;
  const x = body.scrollLeft;
  current.flechas.forEach(b => {
    const lado = b.classList.contains("izq") ? "izq" : "der";
    const activa = overflow && (lado === "izq" ? x > 4 : x < max - 4);
    b.classList.toggle("activa", activa);
  });
}

function programarMedicionFlechas() {
  if (medicionFlechas) return;
  medicionFlechas = requestAnimationFrame(() => {
    medicionFlechas = requestAnimationFrame(medirFlechas);
  });
}

/* ------------------------------------------------------------------ */
/* SYNC (corre en cada render del renderer)                            */
/* ------------------------------------------------------------------ */
export function sync() {
  const current = build();
  if (!current) return;

  adoptar();

  /* Pestaña RESUELTA (la escribió el renderer en window.EKKO_RIBBON_STATE
     justo antes de llamar sync): la explícita del cliente, o la que detecta
     la selección. Sin estado aún, se asume INICIO. */
  const estado = window.EKKO_RIBBON_STATE || {};
  const tab = (estado.activeTab && estado.activeTab !== "auto")
    ? estado.activeTab : (estado.detectedTab || "base");

  /* HOGARES POR PESTAÑA (maqueta CAD, ver toolbarManifest L37-45).
     R22 (dueño): esto ANTES era solo un comentario — cada pestaña dejaba ver
     cualquier hogar que tuviera un botón vivo, así que Organizar/Portapapeles
     se colaban en Inicio a medio pintar (con botones faltantes). Ahora la
     pestaña decide QUÉ hogares se ven; cada hogar se pinta completo o no se
     pinta. */
  const HOGARES_POR_TAB = {
    base:     ["creacion"],
    edicion:  ["tamano", "organizar", "portapapeles", "lienzo"],
    /* R25: "recorte" (hogar dinámico de Borde/Suavizar/Halo) solo existe
       cuando hay un recorte de Quitar Fondo; "fusion" entra en image y
       multiple porque la única selección que la habilita (imagen+vector)
       cae en multiple, y en image el hogar queda bloqueado con motivo
       (familia P: visible y bloqueado, no desaparecido). */
    image:    ["tamano", "imagen", "recorte", "trazar", "fusion"],
    vector:   ["tamano", "vector", "fusion", "huecos", "booleanas", "trazar"],
    text:     ["tamano", "texto", "curvar", "trazar"],
    multiple: ["tamano", "organizar", "imagen", "recorte", "booleanas", "trazar", "fusion"]
  };

  /* INICIO = SOLO CREAR (reclamo del dueño, maqueta v3). La clase oculta
     por CSS los controles de panel que van al final del scroller (info de
     selección, plegado y "más herramientas"): no son hogares. */
  current.top.classList.toggle("ekko-tab-inicio", tab === "base");

  /* Título dinámico del hogar "trazar" (maqueta): "Trazar" en la pestaña
     Imagen, "Conversión" en el resto. */
  current.groups.forEach((g, key) => {
    const def = g.def;
    if (def && def.tituloPorTab) {
      const titulo = def.tituloPorTab[tab] || def.label;
      const span = g.head.querySelector(".ekko-ribbon-group-title");
      if (span && span.textContent !== titulo) span.textContent = titulo;
    }
  });

  /* Hogar sin botones visibles: desaparece del todo (cero huecos muertos).
     CREAR solo en INICIO (reclamo del dueño): en cualquier otra pestaña el
     hogar entero se va, sus botones no tienen manifiesto que los recorte. */
  current.groups.forEach(g => {
    if (!g.el.isConnected) return;
    /* Hogar dinámico (R25): su dueño es el módulo que lo llena
       (recorteParams pone data-ekkoVisible). El escaneo de botones no sirve
       acá: sin recorte la tira ni siquiera está montada, y con recorte los
       controles son inputs, no botones del manifiesto. */
    const visible = g.def.dinamico
      ? g.el.dataset.ekkoVisible === "true"
      : [...g.body.querySelectorAll("button, .ekko-ribbon-campo, .size-control-group")].some(n =>
          n.style.display !== "none" &&
          !n.classList.contains("ekko-command-hidden") &&
          !n.classList.contains("hidden") &&
          !n.closest('[data-fusion-btn].ekko-command-hidden')
        );
    /* R22 (dueño): la pestaña decide QUÉ hogares se ve — no solo "Crear en
       Inicio". Si la pestaña está en el mapa, solo se muestran sus hogares
       (los que quedan fuera se ocultan aunque tengan botones vivos: eso es
       lo que evita los hogares a medio pintar). Pestaña fuera del mapa ->
       comportamiento anterior por seguridad. */
    const permitidos = HOGARES_POR_TAB[tab];
    const enTab = permitidos ? permitidos.includes(g.def.key)
                             : ((g.def.key !== "creacion") || (tab === "base"));
    g.el.classList.toggle("is-empty", !visible || !enTab);
  });

  programarMedicionFlechas();
}

export function initRibbonLayout() {
  build();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => { try { initRibbonLayout(); } catch (e) { console.error("[EKKO RIBBON] layout", e); } }, { once: true });
  } else {
    try { initRibbonLayout(); } catch (e) { console.error("[EKKO RIBBON] layout", e); }
  }
}

if (typeof window !== "undefined") {
  window.EKKO_RIBBON_LAYOUT = Object.freeze({ sync, init: initRibbonLayout });
}
