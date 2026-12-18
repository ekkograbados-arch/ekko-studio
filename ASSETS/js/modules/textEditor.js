/* =========================================================================
Módulo: ASSETS/js/modules/textEditor.js (Editor de texto WYSIWYG - v2)
Ruta de reemplazo: ASSETS/js/modules/textEditor.js
Descripción: Editor de texto inline interactivo para el canvas (WYSIWYG).
Sincroniza perfectamente la caja de edición (textarea) con la caja de selección
celeste de Paper.js y el cursor caret en tiempo real.
========================================================================= */

import { applyTextCurve } from "./canvas-pro/textToolbar.js";
import { interactionOwner } from "./canvas-pro/interactionOwner.js";

function containsTextItem(owner, textItem) {
    if (!owner || !textItem) return false;
    if (owner === textItem) return true;
    return !!owner.children?.some(child => containsTextItem(child, textItem));
}

function resolveTextEditorOwner(textItem) {
    if (!textItem) return null;
    const selected = window.selectedItem || null;
    if (selected && containsTextItem(selected, textItem)) return selected;
    if (textItem.parent?.data?.clipGroup) return textItem.parent;
    return textItem;
}

function publishTextEditorState(mode, textItem, content) {
    const owner = resolveTextEditorOwner(textItem);
    const data = owner?.data || {};
    window.EKKO_TEXT_EDITOR_STATE = {
        mode,
        content: content == null ? "" : String(content),
        owner: owner ? {
            id: owner.id ?? null,
            className: owner.className || owner.constructor?.name || null,
            label: data.label ?? null,
            fusionId: data.fusionId ?? null,
            isSmartFusion: data.isSmartFusion === true,
            isTextVector: data.isTextVector === true,
            isClipGroup: data.clipGroup === true
        } : null,
        itemId: textItem.id ?? null,
        updatedAt: new Date().toISOString()
    };
}

export function startTextEditing(textItem) {
    if (!textItem) return;
    interactionOwner.claim("text-edit", { owner: "textEditor" });
    const old = document.getElementById("ekko-text-editor");
    if (old) old.remove();
    const canvas = document.getElementById("editorCanvas");
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();

    const originalContent = textItem.content;

    // 1. Ocultar el texto original en el canvas para evitar el molesto solapamiento ("doble recuadro")
    textItem.visible = false;
    paper.view.update();

    // 2. Crear el área de escritura (textarea) flotante
    const area = document.createElement("textarea");
    area.id = "ekko-text-editor";
    area.value = textItem.content === "Texto" ? "" : textItem.content; // Si es el placeholder, iniciamos limpio
    publishTextEditorState("editing", textItem, area.value);

    // 3. Función interna para sincronizar posición, tamaño y caret con los bounds reales del lienzo
    function syncEditorSizeAndPosition() {
        /* Lienzo medido FRESCO: con un rect capturado al abrir la sesion, el
           vigilante de zoom sincronizaba respecto a la pantalla de antes si
           la ventana o un panel se movieron mientras se editaba. */
        const rect = canvas.getBoundingClientRect();
        const zoom = paper.view.zoom;
        const bounds = textItem.bounds;
        
        // Obtener dimensiones reales escaladas con el zoom actual
        const textWidth = bounds.width * zoom;
        const textHeight = bounds.height * zoom;
        const viewTopLeft = paper.view.projectToView(bounds.topLeft);

        // Obtener la escala real del elemento (considerando transformaciones o grupos acumulados)
        let scaleY = 1;
        if (textItem.globalMatrix && textItem.globalMatrix.scaling) {
            scaleY = Math.abs(textItem.globalMatrix.scaling.y);
        } else if (textItem.matrix && textItem.matrix.scaling) {
            scaleY = Math.abs(textItem.matrix.scaling.y);
        }
        const actualFontSize = textItem.fontSize * scaleY * zoom;

        // Posicionar el textarea de forma idéntica a los bounds de Paper.js
        area.style.position = "absolute";
        area.style.left = (rect.left + window.scrollX + viewTopLeft.x) + "px";
        area.style.top = (rect.top + window.scrollY + viewTopLeft.y) + "px";
        area.style.width = Math.max(textWidth + 8, 50) + "px"; // Margen de seguridad para evitar desbordes de cursor
        area.style.height = (textHeight + 4) + "px";
        
        // Estilización de fuentes y alineación
        area.style.fontFamily = textItem.fontFamily;
        area.style.fontSize = actualFontSize + "px";
        area.style.fontWeight = textItem.fontWeight || "normal";
        area.style.fontStyle = textItem.fontStyle || "normal";
        area.style.color = textItem.fillColor ? textItem.fillColor.toCSS(true) : "#000000";
        area.style.textAlign = textItem.justification || "center";
        
        // Centrado vertical exacto para que el caret coincida con el centro de los nodos de selección
        area.style.lineHeight = (textHeight / actualFontSize) || "1";
    }

    // 4. Estilos base del editor invisible (WYSIWYG)
    area.style.padding = "0px";
    area.style.margin = "0px";
    area.style.border = "none";
    area.style.background = "transparent";
    area.style.outline = "none";
    area.style.resize = "none";
    area.style.overflow = "hidden";
    area.style.whiteSpace = "pre"; // Preserva saltos de línea sin auto-ajustes forzados
    area.style.boxSizing = "border-box";
    area.style.zIndex = "9000"; /* Por debajo de la barra emergente (20000000
       en contextualMenu.js) y de los paneles: mientras se escribe cerca del
       borde superior el textarea JAMAS tapa la barra. Sigue por encima del
       lienzo y de la geometria de seleccion, que es lo que necesita. */

    // Inicializar posición y tamaño
    syncEditorSizeAndPosition();

    // Añadir al DOM, enfocar y seleccionar
    document.body.appendChild(area);
    area.focus();
    area.select();

    let closed = false;
    /* SESION SUSPENDIDA = EL CLIENTE ESTA MANOJANDO LA CAJA.
       Mientras escribe, el textarea tiene el foco y el texto en el canvas
       esta oculto (para no ver doble recuadro). Pero el cliente necesita
       agrandar el texto con los tiradores o arrastrarlo SIN aceptar la
       edicion, y despues seguir escribiendo. Antes cualquier mousedown
       fuera del textarea cerraba la sesion: agarrar un tirador aceptaba el
       texto a la fuerza y ya no se podia seguir editando.
       La sesion ahora se SUSPENDE (no se cierra): el texto se muestra, el
       textarea se esconde y el lienzo recibe el puntero. Al soltar, si el
       puntero se movio (arrastre/escala) la sesion se reanuda con el caret
       donde estaba; si fue un simple CLIC, la sesion se cierra y la pieza
       queda seleccionada (R28: un texto nunca queda inalcanzable). Es
       conmutativo: da lo mismo escribir y luego escalar que escalar y luego
       escribir. */
    let suspended = false;
    let caretStart = 0;
    let caretEnd = 0;
    /* Posicion del puntero al SUSPENDER (R28): al soltar se compara con la
       posicion final para distinguir un CLIC de un ARRASTRE real. Clin:
         - sin movimiento  -> la sesion se CIERRA (finish) y el mismo clic
           deja la pieza seleccionada: nunca queda un texto inalcanzable.
         - con movimiento  -> la sesion se REANUDA y se sigue escribiendo
           (contrato R26: transformar sin aceptar la edicion). */
    let suspX = null;
    let suspY = null;
    /* R28 · EL GESTO CANCELADO NO PUEDE MORIR A MEDIO CAMINO.
       Si el pointerdown se cancela (un tirador queda bajo la barra
       emergente y handleOutsideClick hace preventDefault para que la barra
       no se lleve el gesto), el navegador SUPRIME TODA la familia mouse de
       ese gesto: no hay mousedown, mousemove ni mouseup nativos. Paper.js
       solo escucha mouse, asi que el down sintetico arrancaba la
       transformacion pero nada podia terminarla — rotationActive/resizeActive
       quedaban clavados, la transaccion siguió abierta y la sesion de texto
       nunca reanudaba (texto helado: "no puedo seleccionarlo ni arrastrarlo
       ni editarlo"). gestoCancelado avisa al traductor (ver mas abajo) para
       que cada pointer* del gesto se traduzca a su gemelo mouse. */
    let gestoCancelado = false;
    /* R28 · ¿EL MOUSEUP REAL YA LLEGÓ? Si el cliente hizo un CLIC y el
       navegador entrego el up ANTES de que reexpedirAlLienzo despachara su
       down sintetico, paper quedaria con un mousedown sin su mouseup:
       window.dragging se queda clavado y el SIGUIENTE movimiento
       teletransporta la pieza hacia el cursor (medido en matriz C: un clic
       en vacio movia el texto 841px). Con esta marca, el down sintetico se
       cierra con su up par en el mismo despacho. */
    let upRealVisto = false;

    function mostrarTextoEnCanvas() {
        textItem.visible = true;
        area.style.display = "none";
        try { paper.view.update(); } catch (_) {}
    }

    function mostrarTextarea() {
        textItem.visible = false;
        area.style.display = "";
        syncEditorSizeAndPosition();
        try { paper.view.update(); } catch (_) {}
    }

    function suspend(e) {
        if (closed || suspended) return;
        suspended = true;
        suspX = (e && typeof e.clientX === "number") ? e.clientX : null;
        suspY = (e && typeof e.clientY === "number") ? e.clientY : null;
        caretStart = area.selectionStart ?? 0;
        caretEnd = area.selectionEnd ?? caretStart;
        publishTextEditorState("transforming", textItem, area.value);
        /* CEDER EL PUNTERO AL LIENZO.
           Mientras el dueño de la interaccion es "text-edit", selection.js
           hace `canHandle("select")` -> false y IGNORA el mousedown: los
           tiradores no responden. Hay que liberar el modo para que la caja
           de seleccion vuelva a tomar el puntero. La sesion de edicion no
           se pierde: vive en este closure, no en interactionOwner. */
        try { interactionOwner.release("text-edit"); } catch (_) {}
        mostrarTextoEnCanvas();
    }

    function resume() {
        if (closed || !suspended) return;
        suspended = false;
        /* Reclamar de nuevo: sin esto, cualquier tecla o herramienta seguira
           creyendo que manda la seleccion y el textarea quedaria a medio usar. */
        try { interactionOwner.claim("text-edit", { owner: "textEditor" }); } catch (_) {}
        publishTextEditorState("editing", textItem, area.value);
        /* Enfocar un textarea ENORME (texto escalado sobre un mockup grande)
           hace que el navegador desplace la pagina para mostrar el caret: el
           lienzo se movia solo al soltar el tirador y parecia que la caja
           "saltaba". La vista se restaura acto seguido. */
        const scrollX = window.scrollX;
        const scrollY = window.scrollY;
        mostrarTextarea();
        area.focus();
        try { area.setSelectionRange(caretStart, caretEnd); } catch (_) {}
        if (window.scrollX !== scrollX || window.scrollY !== scrollY) {
            window.scrollTo(scrollX, scrollY);
        }
    }

    /* El puntero esta SOBRE la pieza o sobre su caja de seleccion?
       Se usa bounds y no hitTest porque mientras se escribe el texto esta
       invisible, y hitTest sobre un item invisible no responde. Bounds si
       sigue valiendo: la geometria no desaparece, solo no se dibuja. */
    function punteroSobreLaPieza(punto) {
        const tol = 12 / (paper.view?.zoom || 1);
        const candidatos = [window.selectedItem, textItem].filter(Boolean);
        for (const it of candidatos) {
            try {
                const b = it.bounds;
                if (b && b.expand(tol).contains(punto)) return true;
            } catch (_) {}
        }
        try {
            if (window.selectionBoxGroup && window.selectionBoxGroup.hitTest(punto)) return true;
        } catch (_) {}
        return false;
    }

    function puntoDelEvento(e) {
        const r = canvas.getBoundingClientRect();
        return paper.view.viewToProject(new paper.Point(e.clientX - r.left, e.clientY - r.top));
    }

    function finish(save = true) {
        if (closed) return;
        closed = true;
        interactionOwner.release("text-edit");
        publishTextEditorState(save ? "confirmed" : "cancelled", textItem, save ? area.value.trim() : originalContent);
        
        // Remover los detectores de clics externos globales (mismo orden de fases)
        if (typeof removerCaptura === 'function') removerCaptura();
        document.removeEventListener("mouseup", handleCanvasMouseUp);
        if (save) {
            const val = area.value.trim();
            if (val === "") {
                // Si el texto queda vacío, eliminamos el objeto
                if (textItem.parent && textItem.parent.data?.clipGroup) {
                    textItem.parent.remove();
                } else {
                    textItem.remove();
                }
                if (typeof window.deselectItem === 'function') {
                    window.deselectItem();
                }
            } else {
                textItem.content = val;
                textItem.visible = true; // Hacerlo visible de nuevo

                // Actualizar curvatura si aplica, o simplemente actualizar la caja de selección
                if (textItem.data?.isCurvedGroup || textItem.data?.curvature) {
                    const curvature = textItem.data.curvature || 0;
                    applyTextCurve(textItem.parent && textItem.parent.data?.clipGroup ? textItem.parent : textItem, curvature);
                } else {
                    if (typeof window.updateSelectionBox === 'function') {
                        window.updateSelectionBox(textItem.parent && textItem.parent.data?.clipGroup ? textItem.parent : textItem);
                    }
                }
            }
        } else {
            // Cancelar con Escape: restaurar original
            textItem.content = originalContent;
            textItem.visible = true;
            if (typeof window.updateSelectionBox === 'function') {
                window.updateSelectionBox(textItem.parent && textItem.parent.data?.clipGroup ? textItem.parent : textItem);
            }
        }

        if (area.parentNode) {
            area.parentNode.removeChild(area);
        }
        /* Enganche para quien edita un grupo curvado/espaciado por la via de un
           PointText temporal: guarda el texto y sale sin esperar el rebuild. */
        if (textItem.data?.isTempEditorMock || textItem.data?.editHostOwnerId) {
            if (typeof window.textEditOnComplete === 'function') {
                window.textEditOnComplete(textItem, save);
            }
        }
        paper.view.update();
    }

    // 5. Escuchar eventos de entrada de texto (Input) para redimensionar en caliente
    area.addEventListener("input", () => {
        textItem.content = area.value;
        publishTextEditorState("editing", textItem, area.value);
        paper.view.update(); // Forzar a Paper.js a recalcular la geometría de los bounds
        
        // Recalcular tamaño de textarea y actualizar caja de selección celeste en tiempo real
        syncEditorSizeAndPosition();
        if (typeof window.updateSelectionBox === 'function') {
            window.updateSelectionBox(textItem.parent && textItem.parent.data?.clipGroup ? textItem.parent : textItem);
        }
    });

    // Enviar con Enter (sin Shift), agregar salto de línea con Shift+Enter
    area.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            finish(true);
        }
        if (e.key === "Escape") {
            e.preventDefault();
            finish(false);
        }
    });

        /* EL BLUR NO CIERRA LA SESION, SOLO LA SUSPENDE.
           Esconder el textarea (al agarrar un tirador) dispara blur
           automaticamente. Si ahi se cerrara, el tirador aceptaria el texto
           por la fuerza. El blur solo avisa: el cierre lo decide el
           mousedown de abajo. */
    area.addEventListener("blur", () => {
        if (closed || suspended) return;
        /* Blur sin suspension = el foco se fue a un panel de la interfaz
           (cinta, sidebar). Ahi si se acepta, como en la mayoria de los
           editores de texto. */
        finish(true);
    });

    /* =========================================================================
       ZOOM CON LA SESION VIVA
       -------------------------------------------------------------------------
       Las letras que se ven mientras se escribe son del TEXTAREA (el texto del
       lienzo esta oculto). La caja de seleccion es geometria del lienzo en
       coordenadas mundiales: al hacer zoom se acomoda sola. El textarea NO: su
       posicion y su alto/fecha se calcularon una vez, asi que despues del zoom
       las letras quedaban en la pantalla de antes y separadas de la caja.
       MEDIDO: con zoom x1.2 el cuadrado bajo unos 50px y el texto quedo arriba.

       Tres piezas:
        1. RUEDA sobre el textarea -> ahora hace zoom igual que en el lienzo
           (se re-expide al canvas, que es el dueno del control de zoom
           del editor). Antes el textarea se comia la rueda: ni zoom ni caret.
        2. VIGILANTE por frame: si el zoom de la vista o el rectangulo del
           lienzo cambiaron, re-sincroniza posicion/tamano del textarea. Cubre
           rueda sobre el lienzo, Ctrl+rueda desde el textarea, y el deslizar
           de paneles que muevan el canvas.
        3. CURSOR DE TRANSFORMACION sobre el textarea: el cambio de cursor vive
           en selectTool.onMouseMove del lienzo, que no corre mientras el
           puntero esta sobre el textarea. Con esto, pasar por encima de un
           tirador mientras se escribe muestra el mismo cursor que en la caja.
       ========================================================================= */

    /* 1. La rueda sobre las letras ya no muere: zoom con el mismo gesto. */
    area.addEventListener("wheel", (e) => {
        if (closed) return;
        e.preventDefault();
        e.stopPropagation();
        /* offsetX/offsetY son relativos al TARGET: al re-expedir sobre el
           canvas quedan relativos al lienzo, que es lo que espera el control
           de zoom relativo al cursor. */
        canvas.dispatchEvent(new WheelEvent("wheel", {
            bubbles: true, cancelable: true,
            clientX: e.clientX, clientY: e.clientY,
            deltaX: e.deltaX, deltaY: e.deltaY, deltaZ: e.deltaZ, deltaMode: e.deltaMode
        }));
    }, { passive: false });

    /* 2. Vigilante: el zoom (o un lienzo que corrio) re-acomoda el textarea. */
    let ultimoZoom = paper.view ? paper.view.zoom : 1;
    let ultimoRect = canvas.getBoundingClientRect();
    const vigilancia = () => {
        if (closed) return;
        try {
            if (suspended) {
                /* Sin textarea visible no hay nada que acomodar; solo se
                   actualizan las referencias para no falsar el proximo mundo. */
                ultimoZoom = paper.view ? paper.view.zoom : ultimoZoom;
            } else {
                const v = paper.view ? paper.view.zoom : ultimoZoom;
                const r = canvas.getBoundingClientRect();
                const movio = Math.abs(r.left - ultimoRect.left) > 0.5
                    || Math.abs(r.top - ultimoRect.top) > 0.5
                    || Math.abs(r.width - ultimoRect.width) > 0.5
                    || Math.abs(r.height - ultimoRect.height) > 0.5;
                if (v !== ultimoZoom || movio) {
                    ultimoZoom = v;
                    ultimoRect = r;
                    syncEditorSizeAndPosition();
                } else {
                    ultimoRect = r;
                }
            }
        } catch (_) {}
        requestAnimationFrame(vigilancia);
    };
    requestAnimationFrame(vigilancia);

    /* 3. Cursor de transformacion: misma logica que el pasaje a traves, para
       que el cursor que se muestra prometa EXACTAMENTE lo que el clic hara.
       Orden: tirador de curvatura -> tiradores/borde de caja -> caret. */
    area.addEventListener("pointermove", (e) => {
        if (closed || suspended) return;
        let cur = "text";
        try {
            const punto = puntoDelEvento(e);
            if (window.EKKO_TEXT_BEND && typeof window.EKKO_TEXT_BEND.hitTest === "function" && window.EKKO_TEXT_BEND.hitTest(punto)) {
                cur = "ns-resize";
            } else {
                const golpe = window.selectionBoxGroup && window.selectionBoxGroup.hitTest(punto, {
                    fill: true, stroke: true, segments: true,
                    tolerance: 10 / (paper.view?.zoom || 1)
                });
                if (golpe) {
                    const d = golpe.item.data || {};
                    const mapa = { rot: "grab", tl: "nwse-resize", br: "nwse-resize", tr: "nesw-resize", bl: "nesw-resize", t: "ns-resize", b: "ns-resize", l: "ew-resize", r: "ew-resize" };
                    cur = d.isHandle ? (mapa[d.handleType] || "move") : "move";
                }
            }
        } catch (_) {}
        area.style.cursor = cur;
    });

    /* Detector de clics externos global.
       Cinco destinos, cinco caminos distintos:
         - sobre el textarea con clic IZQUIERDO (R28): se SUSPENDE y se
           re-expide al lienzo, igual que un tirador. Antes solo se salvaban
           los tiradores/borde y el resto del textarea se comia el clic
           (solo acomodaba el caret): con la sesion viva el texto era
           inalcanzable — ni clic ni arrastre ni doble clic llegaban al
           lienzo ("no puedo volver a seleccionarlo ni arrastrarlo ni
           editarlo"). Al soltar, un clic cierra la sesion y deja la pieza
           seleccionada; un arrastre la reanuda (ver handleCanvasMouseUp).
           El boton derecho conserva el pasaje a traves sobre tiradores.
         - sobre un FONDO de panel (no un control) con un tirador debajo ->
           pasaje a traves IGUAL que arriba: la barra emergente puede quedar
           fisicamente encima de un tirador (texto cerca del borde superior,
           sello medido en produccion 2026-10-24: tirador TL bajo la barra no
           se podia arrastrar MIENTRAS parpadeaba el caret; el clic del
           cliente caia en la barra y cortaba la sesion). Un clic sobre un
           CONTROL del panel (boton, campo, slider) NO se roba: es intencion
           de usar el panel, no de transformar.
         - sobre el lienzo, sobre la pieza o su caja -> SUSPENDE; al soltar,
           CLIC (<=4px) = cierra la sesion y deja la pieza seleccionada,
           ARRASTRE = reanuda y se sigue escribiendo (R28 + contrato R26)
         - sobre el lienzo vacio -> acepta y listo
         - sobre un panel de la interfaz -> acepta */
    const reexpedirAlLienzo = (e) => {
        /* El evento original salio de la interfaz: el lienzo nunca lo vio.
           Se re-dispacha el PAR pointer+mouse del gesto. POR QUE EL PAR:
           paper.js 0.12.17 elige su familia de eventos UNA VEZ al arrancar,
           segun navigator.pointerEnabled: donde existe, escucha SOLO
           pointerdown/move/up; en los navegadores modernos (Chrome, Edge,
           Firefox: pointerEnabled no existe desde hace anos) escucha SOLO
           mousedown/move/up. MEDIDO en produccion 2026-10-26 (canario en
           View._handleMouseEvent): con pointerEnabled=false, pointerdown
           pelado = silencio, mousedown pelado = procesa. Enviar los dos no
           duplica el gesto: la familia que no corresponde muere en el
           registro de paper. */
        setTimeout(() => {
            if (closed || !suspended) return;
            const gesto = /down/.test(e.type) ? "down" : (/up/.test(e.type) ? "up" : "move");
            const datos = { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY, button: e.button ?? 0, buttons: gesto === "up" ? 0 : 1 };
            const expedir = (g) => {
                const d = g === gesto ? datos : { ...datos, buttons: g === "up" ? 0 : 1 };
                canvas.dispatchEvent(new PointerEvent("pointer" + g, { ...d, pointerId: e.pointerId ?? 1, pointerType: e.pointerType ?? "mouse", isPrimary: e.isPrimary ?? true }));
                canvas.dispatchEvent(new MouseEvent("mouse" + g, d));
            };
            /* La marca se LEE ANTES de expedir: el propio pointerdown
               sintetico que acaba de salir vuelve a pasar por
               handleOutsideClick en captura. */
            const yaSubioElUp = upRealVisto;
            expedir(gesto);
            /* R28 · EL PAR DEL GESTO SE CIERRA SI EL UP REAL YA PASO.
               Un clic puede soltar el mouseup antes de que este down
               sintetico se despache (ambos son timeouts y el navegador
               entrego el up en el mismo latido). En ese caso se despacha el
               up gemelo junto con el down: paper recibe un clic completo y
               nunca queda con window.dragging clavado — que era lo que
               hacia que el siguiente clic teletransportara la pieza. */
            if (gesto === "down" && yaSubioElUp) expedir("up");
        }, 0);
    };
    /* ¿El nodo tocado es un control de la interfaz (boton, campo, slider)?
       Un clic sobre un CONTROL es intencion de usar el panel; un clic sobre
       el fondo de un panel puede estar tapando un tirador. */
    const esControlDeInterfaz = (nodo) => {
        while (nodo && nodo !== document.body) {
            const tag = (nodo.tagName || "").toLowerCase();
            if (tag === "button" || tag === "input" || tag === "select" || tag === "label" || tag === "a" || tag === "option") return true;
            if (nodo.getAttribute && nodo.getAttribute("role") === "button") return true;
            nodo = nodo.parentElement;
        }
        return false;
    };
    const handleOutsideClick = (e) => {
        /* R28: al nacer un gesto REAL se limpian las marcas del anterior.
           Antes de cualquier rama — el guard de abajo corta si la sesion ya
           esta suspendida, y las marcas tienen que reflejar EL gesto de ESTE
           pointerdown, no el precedente. isTrusted es la linea: los
           pointerdown SINTETICOS que reexpedirAlLienzo despacha al lienzo
           (y que vuelven a pasar por aqui en captura) no inician nada — si
           limpiaran las marcas, gestoCancelado moriria antes del primer
           move y el traductor nunca arrancaria. */
        if (e.type === "pointerdown" && e.isTrusted) {
            gestoCancelado = false;
            upRealVisto = false;
        }
        if (closed || suspended) return;
        if (e.target === area) {
            /* R28 · EL CLIC SOBRE LAS LETRAS YA NO SE COME.
               El textarea tapa el texto mientras la sesion esta viva: un clic
               encima solo acomodaba el caret y NUNCA llegaba al lienzo, asi
               que el cliente quedaba sin salida — el texto oculto, la sesion
               viva, y ni clic ni arrastre ni doble clic hacian nada visible
               ("no puedo volver a seleccionarlo ni arrastrarlo ni editarlo").
               Ahora el clic izquierdo se SUSPENDE y se re-expide al lienzo,
               igual que un tirador: el gesto SELECCIONA la pieza (o la
               arrastra), y al soltar sin haber transformado nada la sesion
               se CIERRA (handleCanvasMouseUp). Arrastrar o escalar sigue
               reanudando la sesion para seguir escribiendo (contrato R26).
               El botón derecho conserva el comportamiento viejo: solo el
               pasaje a traves sobre un tirador de la caja. */
            if (!e.button) {
                suspend(e);
                reexpedirAlLienzo(e);
                return;
            }
            try {
                /* ¿El punto cae sobre la caja de seleccion (borde o tiradores)?
                   hitTest del grupo de caja; el interior del rectangulo no
                   marca porque no tiene relleno, pero los tiradores si
                   (blanco con borde). */
                const punto = puntoDelEvento(e);
                const golpe = window.selectionBoxGroup && window.selectionBoxGroup.hitTest(punto, {
                    fill: true, stroke: true, segments: true,
                    tolerance: 10 / (paper.view?.zoom || 1)
                });
                if (golpe) {
                    suspend(e);
                    reexpedirAlLienzo(e);
                }
            } catch (_) {}
            return;
        }
        if (e.target !== canvas) {
            /* FONDO DE PANEL CON TIRADOR DEBAJO -> pasaje a traves.
               Solo si NO es un control interactivo: si camino sobre un boton
               o un campo, el cliente quiso usar el panel, y ahi no se roba el
               clic. Solo tiradores (isHandle), no el borde completo: asi un
               boton cerca del borde de la caja conserva su funcion normal. */
            if (!esControlDeInterfaz(e.target)) {
                try {
                    const punto = puntoDelEvento(e);
                    const golpe = window.selectionBoxGroup && window.selectionBoxGroup.hitTest(punto, {
                        fill: true, stroke: true, segments: true,
                        tolerance: 10 / (paper.view?.zoom || 1),
                        match: (hit) => Boolean(hit && hit.item && hit.item.data && hit.item.data.isHandle)
                    });
                    if (golpe) {
                        /* La barra NO ve este clic: si el fondo del panel
                           mueve la barra al arrastrar (contextualMenu.js lo
                           hace), moveria la barra en vez de escalar el texto.
                           stopPropagation es lo que logra eso; preventDefault
                           es lo que mataba el gesto (R28): al cancelar el
                           pointerdown el navegador suprime la familia mouse
                           completa y paper nunca veia el mouseup. Marca
                           gestoCancelado para que el traductor le entregue a
                           paper los moves y el up en su familia. */
                        e.preventDefault();
                        e.stopPropagation();
                        gestoCancelado = true;
                        suspend(e);
                        reexpedirAlLienzo(e);
                        return;
                    }
                } catch (_) {}
            }
        }
        if (e.target === canvas) {
            try {
                if (punteroSobreLaPieza(puntoDelEvento(e))) {
                    /* R28: el mismo clic que suspende la sesion la CIERRA
                       al soltar si no hubo arrastre (handleCanvasMouseUp):
                       clic sobre la pieza = seleccionar y salir de edicion.
                       Con arrastre real se reanuda y se sigue escribiendo. */
                    suspend(e);
                    return;
                }
            } catch (_) {}
        }
        finish(true);
    };

    // Retrasar el registro ligeramente para evitar que el doble clic que abrió el editor lo cierre de inmediato
    /* EL ORDEN DE LAS FASES NO ES CAPRICHO, ES EL CERROJO.
       - pointerdown y mousedown en CAPTURA: corren ANTES de los listeners
         del lienzo. paper.js 0.12.x prefiere Pointer Events, y el navegador
         dispara `pointerdown` ANTES que `mousedown`: si la suspension
         escuchara solo mousedown, selection.js consultaria el modo
         (linea 877) ANTES de que se libere "text-edit" y el tirador nunca
         se agarra. Se escuchan los dos tipos; suspend() es idempotente.
       - mouseup en BURBUJA: corre DESPUES del onMouseUp de selection.js
         (linea 1235 vuelve a exigir `canHandle("select")`). Si reanudara
         la sesion antes, el escalado no terminaria de cerrar (ni historial
         ni banderas ni caja). Respetando el orden, cada motor recibe el
         evento en el estado que necesita. */
    const registrarCaptura = () => {
        document.addEventListener("pointerdown", handleOutsideClick, true);
        document.addEventListener("mousedown", handleOutsideClick, true);
    };
    setTimeout(() => {
        registrarCaptura();
        /* EL PUNTERO CRUZA PANELES DURANTE EL ARRASTRE SUSPENDIDO.
           El tirador queda debajo de la barra: el gesto nace sobre la barra y
           el puntero sigue por su encima. Los moves que quedan sobre la barra
           nunca llegan al lienzo y el escalado se congelaria hasta volver.
           Con la sesion suspendida y una transformacion activa, cada move
           desde cualquier elemento NO lienzo se re-expide al lienzo; el up
           tambien, para que el gesto termine bien aunque se suelte sobre el
           panel. ESPEJO tipo-por-tipo (pointer entra -> pointer sale, mouse
           entra -> mouse sale): el navegador envida pointermove Y mousemove
           del mismo gesto, y paper solo procesa UNA de las dos familias
           (ver reexpedirAlLienzo), asi que sale un paso por frame. */
        const arrastreEnCurso = () => Boolean(window.resizeActive || window.dragging || window.rotationActive);
        const reexpedirPunteroDuranteArrastre = (e) => {
            if (closed || !suspended || !arrastreEnCurso()) return;
            if (e.target === canvas) return;
            const gesto = /down/.test(e.type) ? "down" : (/up/.test(e.type) ? "up" : "move");
            const datos = { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY, button: e.button ?? 0, buttons: gesto === "up" ? 0 : (e.buttons ?? 1) };
            if (String(e.type).indexOf("pointer") === 0) {
                canvas.dispatchEvent(new PointerEvent(e.type, { ...datos, pointerId: e.pointerId ?? 1, pointerType: e.pointerType ?? "mouse", isPrimary: e.isPrimary ?? true }));
            } else {
                canvas.dispatchEvent(new MouseEvent(e.type, datos));
            }
        };
        document.addEventListener("pointermove", reexpedirPunteroDuranteArrastre, true);
        document.addEventListener("mousemove", reexpedirPunteroDuranteArrastre, true);
        document.addEventListener("pointerup", reexpedirPunteroDuranteArrastre, true);
        document.addEventListener("mouseup", reexpedirPunteroDuranteArrastre, true);
        /* R28 · TRADUCTOR DEL GESTO CANCELADO.
           Cuando el pointerdown fue cancelado (tirador bajo la barra), el
           navegador no emite NI UN evento mouse para ese gesto: los
           pointermove/pointerup siguen llegando, pero paper solo escucha
           mouse. Sin esto el down sintetico arrancaba la transformacion y
           nada podia terminarla (rot/resize clavados, transaccion abierta,
           sesion de texto zombi). Mientras gestoCancelado dure, cada
           pointer* se traduce a su gemelo mouse SOBRE EL LIENZO: paper ve
           el gesto completo y handleCanvasMouseUp recibe su up y reanuda o
           cierra la sesion. El gemelo despachado no re-entra (es de familia
           mouse y el traductor solo toca pointer*), y apunta al lienzo, asi
           que reexpedirPunteroDuranteArrastre lo ignora (target===canvas). */
        const traducirGestoCancelado = (e) => {
            if (closed || !gestoCancelado) return;
            if (String(e.type).indexOf("pointer") !== 0) return;
            const gesto = /down/.test(e.type) ? "down" : (/up/.test(e.type) ? "up" : "move");
            const datos = { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY, button: e.button ?? 0, buttons: gesto === "up" ? 0 : (e.buttons ?? 1) };
            canvas.dispatchEvent(new MouseEvent("mouse" + gesto, datos));
        };
        document.addEventListener("pointermove", traducirGestoCancelado, true);
        document.addEventListener("pointerup", traducirGestoCancelado, true);
        /* mouseup en CAPTURA ademas del de burbuja: si un panel corta la
           propagacion del mouseup, la reanudacion no se pierde. */
        document.addEventListener("mouseup", handleCanvasMouseUp, true);
        document.addEventListener("mouseup", handleCanvasMouseUp);
    }, 50);

    /* AL SOLTAR EL PUNTERO: CLIC = CERRAR, ARRASTRE = SEGUIR ESCRIBIENDO (R28).
       El tirador o el arrastre ya hicieron su trabajo. Si el puntero NO se
       movio respecto de donde se suspendio (umbral 4px), el gesto fue un
       CLIC: la sesion se CIERRA con finish(true) y la pieza queda
       seleccionada por ese mismo clic — asi nunca queda un texto
       inalcanzable tras arrastrarlo a una esquina. Si el puntero se movio
       (tirador, cuerpo, rotacion) la sesion se REANUDA con el caret donde
       estaba, como hasta ahora (contrato R26: transformar sin aceptar la
       edicion y despues seguir escribiendo). Si la posicion no se pudo
       medir, se reanuda por seguridad (comportamiento viejo).
       El cierre/reanudacion se difiere a un timeout para que selection.js
       termine su mouseUp primero (mismo orden de fases de siempre). */
    const handleCanvasMouseUp = (e) => {
        if (closed || !suspended) return;
        /* R28: este up (el real o su gemelo traducido) cierra las marcas
           del gesto — reexpedirAlLienzo ya no necesita emparejar y el
           traductor deja de traducir hasta el proximo pointerdown. */
        upRealVisto = true;
        gestoCancelado = false;
        const medible = suspX != null && suspY != null
            && e && typeof e.clientX === "number" && typeof e.clientY === "number";
        const seMovio = !medible
            || Math.abs(e.clientX - suspX) > 4
            || Math.abs(e.clientY - suspY) > 4;
        setTimeout(() => {
            if (closed) return;
            if (seMovio) resume();
            else finish(true);
        }, 0);
    };
}

// Registrar globalmente para asegurar visibilidad en modules/selection.js
window.startTextEditing = startTextEditing;
