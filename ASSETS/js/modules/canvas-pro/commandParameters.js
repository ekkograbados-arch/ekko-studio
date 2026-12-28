/* =========================================================================
   EKKO STUDIO — NIVEL 2: PARAMETROS POR COMANDO

   El panel tiene dos niveles:
     1. QUE herramientas se despliegan  -> capabilities.js + panelCoordinator.js
     2. QUE parametros se pueden cambiar -> este archivo

   Como se comporta un boton principal:
     - Herramienta SIN parametros: el clic ejecuta y ya. "Eliminar" no tiene
       nada que configurar.
     - Herramienta CON parametros: el clic ejecuta con el valor actual Y
       despliega la tira de parametros, para que el cliente vea y ajuste lo
       que se acaba de aplicar. Si solo quiere el valor por defecto, le basta
       un clic y nunca tiene que abrir la tira.

   Cada control tiene TRES formas de ajustarse, como en cualquier editor
   profesional: arrastre, escritura directa y rueda del raton.

   Este archivo NO reimplementa ninguna accion: solo dibuja los controles y
   llama al callback que declare el registro PARAM_SPECS.
   ========================================================================= */

import { getPublicOwner } from "./designGeometry.js";

/**
 * Registro de parametros por herramienta.
 *   aplicar(valor)  -> se llama al soltar / confirmar / rueda
 *   claveCfg(id)    -> nombre de la propiedad real en BackgroundRemover.config
 */
export const PARAM_SPECS = Object.freeze({
    curvar: {
        etiqueta: "Curvar",
        personalizado: true,
        alAbrir: owner => window.EKKO_TEXT_BEND?.enterMode?.(owner) === true,
        alCerrar: () => window.EKKO_TEXT_BEND?.exitMode?.()
    },
    espaciar: {
        etiqueta: "Espaciar",
        personalizado: true,
        alAbrir: owner => window.EKKO_TEXT_BEND?.enterMode?.(owner) === true,
        alCerrar: () => window.EKKO_TEXT_BEND?.exitMode?.()
    },

    /* QUITAR FONDO: `inline: true` porque sus tres valores (Borde, Suavizar,
       Halo) se dibujan DENTRO de la interfaz, no en el popover de arriba.
       Medido con el popover abierto: era una caja [8,124,329,188] flotando
       sobre el lienzo, y el cliente la leia como "otra ventana igual a la de
       Editar Fondo" cuando son dos herramientas distintas.

       `inline` = la declaracion sigue viva aca (unico lugar donde existen los
       valores y su escala) y recorteParams.js la MONTA en el nivel 2 de la
       cinta y en la barra emergente. Al clickear Quitar Fondo ya no se abre
       nada: la tira aparece con el recorte, porque es el mismo objeto
       seleccionado. */
    removeBg: {
        etiqueta: "Quitar Fondo",
        inline: true,
        parametros: [
            {
                id: "borde",
                etiqueta: "Borde",
                ayuda: "Cuanto se conserva del sujeto. Sube para no comerte el pelo fino; baja para un recorte mas cerrado.",
                tipo: "range", min: 0, max: 100, paso: 1,
                claveCfg: "BORDE",
                disponible: () => !!(window.EKKO && window.EKKO.BackgroundRemover)
            },
            {
                id: "suavizado",
                etiqueta: "Suavizar",
                ayuda: "Pule el contorno para que no tenga dientes de sierra, sin difuminarlo. Poco = copia el modelo; mucho = contorno redondeado y limpio.",
                tipo: "range", min: 0, max: 100, paso: 1,
                claveCfg: "SUAVIZADO",
                disponible: () => !!(window.EKKO && window.EKKO.BackgroundRemover)
            },
            {
                // El id es `defringe` porque esa es la clave que acepta
                // BackgroundRemover.ajustarBorde por `alAplicar`. "Halo" es lo
                // que lee el cliente: el defecto se llama asi en el taller.
                id: "defringe",
                etiqueta: "Halo",
                ayuda: "Saca el color del fondo viejo que quedó mezclado en el borde. No mueve la silueta: cambia el color de esa franja, para que no quede filete gris al poner otro fondo ni al grabar.",
                tipo: "range", min: 0, max: 100, paso: 1,
                claveCfg: "DEFRINGE",
                disponible: () => !!(window.EKKO && window.EKKO.BackgroundRemover)
            }
        ],
        acciones: [
            {
                id: "deshacer", etiqueta: "Restaurar original",
                ejecutar: () => window.EKKO?.BackgroundRemover?.deshacer()
            }
        ],
        alAplicar: (clave, valor) => {
            const api = window.EKKO?.BackgroundRemover;
            if (!api) return;
            api.ajustarBorde(clave, valor / 100);
        }
    },

    /* ------------------------------------------------------------------
       EDITAR FONDO: DELIBERADAMENTE SIN ENTRADA AQUI.

       Es OTRA herramienta que Quitar Fondo y tiene su propia ventana
       (#ventana-editar-fondo, el pincel de retoque sobre la mascara). Ahi
       una ventana SI es correcta: se esta pintando encima del recorte.

       Antes hubo un bloque `editCutout` en este archivo y fue un error: al
       pulsar "Editar Fondo" se abra ADEMAS la barra de parametros de arriba,
       con los mismos comandos que ya tenia la ventana. MEDIDO en el
       navegador, con la app servida en local y pulsando el boton de verdad:
       dos superficies con "Editar Recorte" a la vez, una arriba y otra
       abajo. Eso es lo que el cliente venia reportando como
       "no interactua como se esperaria".

       Sin entrada aqui, el boton no abre ningun popover: sus controles viven
       en su ventana. Y sus deslizadores de Borde/Halo escriben la MISMA
       EKKO.BackgroundRemover.config que lee la tira del nivel 2, o sea que
       las dos superficies no pueden discrepar.
       ------------------------------------------------------------------ */

    /* ------------------------------------------------------------------
       CONTORNO = una linea sobre el BORDE EXTERIOR de la pieza, y nada de
       lo de adentro. Un clic y ya esta aplicada; este panel es solo para
       ajustarla despues. Trazar es OTRA herramienta y no comparte nada con
       esta.

       La clave es `outline` porque es lo que dice el atributo
       data-fusion-btn del boton: el panel se busca por ahi, no por el
       nombre del comando. Con `contorno` el panel nunca encontraba nada.

       Los `domId` no son cosmeticos: contorno.js lee estos ids con
       getElementById para construir la linea. Por eso el control no puede
       desincronizarse del motor.
       ------------------------------------------------------------------ */
    outline: {
        etiqueta: "Contorno",
        parametros: [
            {
                id: "grosor", grupo: "Valores", etiqueta: "Grosor de línea",
                ayuda: "Grosor de la línea del borde. Con 1 sale una línea delgada, como en los programas de dibujo técnico.",
                tipo: "range", min: 1, max: 40, paso: 1,
                sufijo: "px", domId: "ctxOutlineWidth",
                valorActual: 1,
                disponible: () => typeof window.aplicarContorno === "function"
            },
            {
                id: "radio", grupo: "Valores", etiqueta: "Separación del borde",
                ayuda: "A qué distancia del borde de la pieza va la línea. Con 0 está pegada al borde; con Posición «Centro», 0 la cruza por mitad y cada punto que sube la aleja esa distancia. Es una separación medida, no un redondeo de esquinas.",
                tipo: "range", min: 0, max: 60, paso: 1,
                sufijo: "px", domId: "ctxOutlineRadius",
                valorActual: 0,
                disponible: () => typeof window.aplicarContorno === "function"
            },
            {
                id: "suavidad", grupo: "Valores", etiqueta: "Suavidad",
                ayuda: "Suaviza los dientes que deja el calco sobre la imagen. Más suave, contorno más limpio.",
                tipo: "range", min: 0, max: 10, paso: 1,
                sufijo: "", domId: "ctxOutlineSmoothing",
                valorActual: 0,
                disponible: () => typeof window.aplicarContorno === "function"
            },
            {
                id: "alcance", grupo: "Alcance", etiqueta: "",
                ayuda: "Qué parte de la silueta se contornea. Borde + huecos rodea la figura y también sus agujeros internos; Solo borde ignora los agujeros; Solo huecos deja únicamente los contornos internos.",
                tipo: "segmentos", domId: "ctxOutlineScope",
                valorActual: "all",
                opciones: [
                    { valor: "all", etiqueta: "Borde + huecos", ayuda: "El contorno completo: el borde externo y también los bordes de los huecos." },
                    { valor: "outer", etiqueta: "Solo borde", ayuda: "Únicamente el borde externo de la figura, sin entrar en los huecos." },
                    { valor: "holes", etiqueta: "Solo huecos", ayuda: "Únicamente los contornos internos: huecos e islas." }
                ],
                disponible: () => typeof window.aplicarContorno === "function"
            },
            {
                id: "aplicarA", grupo: "Alcance", etiqueta: "",
                ayuda: "Con varios objetos seleccionados (o un grupo): un solo contorno alrededor de toda la silueta, o un contorno por cada pieza. Funciona igual con imágenes: «Todo junto» une las siluetas recortadas y dibuja un solo borde.",
                tipo: "segmentos", domId: "ctxOutlineApply",
                valorActual: "together",
                opciones: [
                    { valor: "together", etiqueta: "Todo junto", ayuda: "Un solo contorno alrededor de la silueta de toda la selección." },
                    { valor: "pieces", etiqueta: "Por pieza", ayuda: "Un contorno individual por cada objeto seleccionado." }
                ],
                // Con una sola pieza "Todo junto" y "Por pieza" dibujan lo
                // mismo: el boton era ruido y hacia dudar al cliente. El
                // recuento lo da el motor (Grupo desarmado, Banda devuelta a
                // sus piezas), asi que panel y motor no pueden discrepar.
                disponible: () => typeof window.aplicarContorno === "function" &&
                    (typeof window.EKKO?.contornoPiezas === "function"
                        ? window.EKKO.contornoPiezas() > 1
                        : true)
            },
            {
                id: "posicion", grupo: "Posición", etiqueta: "",
                ayuda: "De qué lado del borde va la línea.",
                tipo: "segmentos", domId: "ctxOutlineSide",
                valorActual: "center",
                opciones: [
                    { valor: "center", etiqueta: "Centro", ayuda: "La línea se apoya justo sobre el borde." },
                    { valor: "outside", etiqueta: "Exterior", ayuda: "La línea sale para afuera del objeto." },
                    { valor: "inside", etiqueta: "Interior", ayuda: "La línea entra hacia adentro del objeto." }
                ],
                disponible: () => typeof window.aplicarContorno === "function"
            }
        ],
        acciones: [
            { id: "rehacer", etiqueta: "Volver a aplicar", ejecutar: () => window.aplicarContorno?.() }
        ],
        // Cada cambio rehace el contorno con el valor nuevo. El motor se
        // encarga de no crear uno duplicado: si ya existe, lo rehace.
        // Durante el arrastre llega {preview:true}: el motor pinta un trazo
        // barato y NO reconstruye la banda; al soltar llega "final" y recibe
        // la geometria real.
        // Con esto el panel se pinta con lo que HAY EN ESCENA: si la banda de
        // la pieza seleccionada es de 8 px, el control muestra 8 px, no el valor
        // escrito en el registro. Sin esta linea el panel mentia y el cliente
        // movia un control creyendo que ajustaba su borde de 8 px.
        estado: () => {
            const c = window.EKKO?.contornoEstado?.();
            if (!c) return null;
            return { grosor: c.width, radio: c.radius, suavidad: c.smoothing,
                     alcance: c.scope, aplicarA: c.apply, posicion: c.side };
        },
        alAplicar: (clave, valor, opciones) =>
            window.EKKO?.contornoVivo?.(opciones?.preview ? "preview" : "final")
    },

    /* ------------------------------------------------------------------
       TRAZAR = calcar el objeto ENTERO: borde por fuera y detalle por
       adentro, con lineas y siluetas cerradas. Es OTRA herramienta, no
       Contorno: Contorno solo dibuja la linea del borde exterior.
       Por eso aca NO hay grosor, ni posicion, ni "solo exterior": todo
       eso es Contorno y vive en su propio panel.

       Un clic previsualiza el calco en magenta; "Aplicar trazado" lo
       entrega como vector. Cada control rehace la vista en vivo.

       Modos: Color separa la imagen en regiones de color y entrega cada
       una como pieza rellena (la calcomania); Lineas calca por bandas de
       gris; Croquis usa umbral adaptativo (firmas, manuscritos); Silueta
       entrega una sola pieza con todo lo opaco y sus huecos. Los controles
       Niveles y Ruido aplican a todos; Detalle solo a Lineas y Croquis.
       ------------------------------------------------------------------ */
    traceImage: {
        etiqueta: "Trazar",
        parametros: [
            {
                id: "modo", grupo: "Modo", etiqueta: "",
                ayuda: "Color: regiones rellenas (calcomanía). Líneas: calco por bandas de gris. Croquis: firmas con luz dispareja. Silueta: una sola pieza con todo lo opaco.",
                tipo: "segmentos", domId: "traceModo",
                valorActual: "color",
                opciones: [
                    { valor: "color", etiqueta: "Color", ayuda: "Separa la imagen en regiones de color y entrega cada una rellena, con el anidado correcto. La calcomanía." },
                    { valor: "lineas", etiqueta: "Líneas", ayuda: "Calca por bandas de gris, como lápiz. Para fotos e imágenes normales." },
                    { valor: "croquis", etiqueta: "Croquis", ayuda: "Umbral adaptativo local. Para firmas o manuscritos en papel." },
                    { valor: "silueta", etiqueta: "Silueta", ayuda: "Una sola pieza con todo lo opaco y sus huecos. Para pegatinas y plantillas." }
                ],
                disponible: () => typeof window.traceRaster === "function"
            },
            {
                id: "niveles", grupo: "Trazado", etiqueta: "Niveles",
                ayuda: "Cuántos colores separa el trazo (en Líneas: cuántas bandas de gris). Más niveles, más detalle; menos niveles, más limpio.",
                tipo: "range", min: 2, max: 8, paso: 1,
                sufijo: "", domId: "traceNiveles",
                valorActual: 4,
                disponible: () => typeof window.traceRaster === "function"
            },
            {
                id: "ruido", grupo: "Trazado", etiqueta: "Ruido",
                ayuda: "Limpia motas y granulado. 0 conserva cada píxel; 1 ya quita las manchas chicas; 3 limpia más fuerte (puede comer detalle fino).",
                tipo: "range", min: 0, max: 3, paso: 1,
                sufijo: "", domId: "traceRuido",
                valorActual: 1,
                disponible: () => typeof window.traceRaster === "function"
            },
            {
                id: "detalle", grupo: "Trazado", etiqueta: "Detalle",
                ayuda: "Solo afecta Líneas y Croquis: hasta qué gris se calca. Sube para traer más dibujo interno; baja para quedarte con lo esencial.",
                tipo: "range", min: 0, max: 255, paso: 1,
                sufijo: "", domId: "traceUmbral",
                valorActual: 128,
                disponible: () => typeof window.traceRaster === "function"
            },
            {
                id: "suavidad", grupo: "Trazado", etiqueta: "Suavidad",
                ayuda: "Limpia los dientes del calco. Más suave, líneas más limpias; menos suave, más fiel al píxel.",
                tipo: "range", min: 0, max: 100, paso: 1,
                sufijo: "", domId: "traceSuavidad",
                valorActual: 75,
                disponible: () => typeof window.traceRaster === "function"
            }
        ],
        acciones: [
            { id: "aplicar", etiqueta: "Aplicar trazado", ejecutar: () => window.EKKO?.confirmarTrazo?.() },
            { id: "descartar", etiqueta: "Descartar", ejecutar: () => window.EKKO?.cancelarTrazo?.() }
        ],
        // Cada cambio rehace la vista previa con los valores nuevos.
        alAplicar: () => window.EKKO?.trazoVivo?.()
    }
});

const ID_SUPERFICIE = "ekkoParamSurface";
const ID_PARKING_TEXTO = "ekkoTextPanelParking";
const NODOS_PERSONALIZADOS = Object.freeze({
    curvar: ["ctxTextCurvature", "ctxCurveRadius", "btnCtxRotateLetters"],
    espaciar: ["ctxTextSpacingSlider", "ctxTextSpacing"]
});
let superficie = null;
let comandoAbierto = null;
let nodosPersonalizadosMontados = [];

function el(id) { return document.getElementById(id); }

function ownerActual() {
    const raw = window.selectedItem ||
        (Array.isArray(window.selectedItems) && window.selectedItems.length
            ? window.selectedItems[0]
            : null);
    if (!raw) return null;
    return raw.data?.clipGroup ? (getPublicOwner(raw) || raw) : raw;
}

function parkingTexto() {
    let parking = el(ID_PARKING_TEXTO);
    if (parking) return parking;
    parking = document.createElement("div");
    parking.id = ID_PARKING_TEXTO;
    parking.className = "ekko-text-panel-parking";
    parking.setAttribute("aria-hidden", "true");
    parking.setAttribute("inert", "");
    parking.style.cssText = "position:absolute;left:-9999px;top:0;width:0;height:0;overflow:hidden;visibility:hidden;";
    document.body.appendChild(parking);
    return parking;
}

function desmontarPanelPersonalizado() {
    if (!nodosPersonalizadosMontados.length) return;
    const parking = parkingTexto();
    nodosPersonalizadosMontados.forEach(node => {
        if (!node || !superficie?.contains(node)) return;
        /* R33 · P3: el nodo puede venir de una FILA de la cinta (los
           controles de Curvar/Espaciar viven a la vista en su hogar). Si se
           devolviera siempre al parking, al cerrar cualquier panel los
           controles inline desaparecerian del hogar para siempre. El
           ORIGEN registrado al montar manda; el parking es el respaldo. */
        const origen = node.__ekkoOrigen;
        const destino = (origen && origen.isConnected) ? origen : parking;
        destino.appendChild(node);
    });
    nodosPersonalizadosMontados = [];
}

function montarNodoPersonalizado(contenedor, id) {
    const node = el(id);
    if (!node) return null;
    if (node.tagName === "BUTTON") node.classList.add("btn-action");
    /* De donde salio (fila de la cinta o parking): ahi vuelve al cerrar. */
    if (!node.__ekkoOrigen || node.__ekkoOrigen === parkingTexto()) {
        node.__ekkoOrigen = node.parentElement || parkingTexto();
    }
    contenedor.appendChild(node);
    nodosPersonalizadosMontados.push(node);
    return node;
}

function pintarPersonalizado(comando, cont) {
    cont.classList.add("is-texto");
    const controles = document.createElement("div");
    controles.className = "ekko-param-texto-controles";
    cont.appendChild(controles);

    if (comando === "curvar") {
        NODOS_PERSONALIZADOS.curvar.forEach(id => montarNodoPersonalizado(controles, id));
        const lecturaSlot = document.createElement("span");
        lecturaSlot.className = "ekko-text-readout-slot";
        cont.appendChild(lecturaSlot);
        const lectura = window.EKKO_TEXT_BEND?.asegurarLectura?.();
        if (lectura) {
            lecturaSlot.appendChild(lectura);
            nodosPersonalizadosMontados.push(lectura);
            window.EKKO_TEXT_BEND?.syncInputs?.();
        }
        return;
    }

    NODOS_PERSONALIZADOS.espaciar.forEach(id => montarNodoPersonalizado(controles, id));
}

function asegurarSuperficie() {
    if (superficie && superficie.isConnected) return superficie;
    const barra = el("contextual-toolbar");
    if (!barra) return null;

    superficie = document.createElement("div");
    superficie.id = ID_SUPERFICIE;
    superficie.className = "ekko-param-surface";
    superficie.setAttribute("role", "group");
    superficie.style.display = "none";
    barra.insertAdjacentElement("afterend", superficie);
    return superficie;
}

/** Valor que tiene AHORA la pieza que se esta editando, si el comando lo
   sabe. Manda sobre el valor escrito en el registro (que es un cero cosmico). */
function semilla(comando, spec) {
    try {
        const e = PARAM_SPECS[comando]?.estado?.();
        if (!e || !Object.prototype.hasOwnProperty.call(e, spec.id)) return null;
        const v = e[spec.id];
        if (typeof v === "number" && Number.isFinite(v)) return v;
        if (typeof v === "string" && v) return v;
    } catch (_) {}
    return null;
}

/* ------------------------------------------------------------------
   Aplicacion coalescente.

   Recomponer el recorte son millones de pixeles. Si se llamara en cada
   `input` del raton la interfaz se congelaria y el control pareceria
   muerto: eso es exactamente lo que pasaba antes. Se aplica UNA vez por
   animacion, al soltar, al confirmar el numero y al parar la rueda.

   Esta exportado porque los controles inline del nivel 2
   (recorteParams.js) usan ESTA misma coalescencia: si cada superficie
   tuviera la suya, la cinta y el popover podrian comportarse distinto con el
   mismo deslizador.
   ------------------------------------------------------------------ */
export function crearAplicador(spec, comando) {
    let pendiente = null;

    // El valor vive AQUI, dentro del aplicador. Antes apply() leia una
    // variable que solo existia en otro ambito: lanzaba ReferenceError y el
    // catch lo silenciaba, de modo que mover el control no hacia NADA y
    // parecia un boton muerto.
    let valor = 0;

    const aplicar = (opciones = null) => {
        // Aplicar cancela el tick de preview pendiente: el resultado FINAL
        // manda y ningun preview viejo puede pisarlo despues.
        if (pendiente) { cancelAnimationFrame(pendiente); pendiente = null; }
        try { PARAM_SPECS[comando]?.alAplicar?.(spec.id, valor, opciones); }
        catch (e) {
            // Se avisa en rojo: un fallo aqui significa que el control va a
            // parecer muerto, y no puede volver a esconderse en silencio.
            console.error("[EKKO] no se pudo aplicar el parametro", spec.id, e);
        }
    };

    const pedir = () => {
        if (pendiente) return;
        // Durante el arrastre el tick es PREVIEW: barato y repetible, una
        // sola vez por fotograma. El resultado FINAL llega por aplicarAhora
        // (al soltar, al confirmar el numero o al parar la rueda) y cancela
        // el preview pendiente.
        pendiente = requestAnimationFrame(() => aplicar({ preview: true }));
    };

    return {
        pedir,
        aplicarAhora: () => aplicar(null),
        setValor: v => { valor = v; },
        obtener: () => valor
    };
}

/* ------------------------------------------------------------------
   Botones segmentados (Centro / Exterior / Interior).

   No es un desplegable: se ven las tres opciones y se aprieta la que se
   quiere, como los grupos de la cinta. Menos clics y sin adivinar
   que hay algo escondido.

   La rueda tambien los recorre: es la misma idea que en los deslizadores,
   el cliente no necesita cobrar la otra mano para cambiar el valor.
   ------------------------------------------------------------------ */
function crearSegmentos(spec, comando) {
    const envoltorio = document.createElement("span");
    envoltorio.className = "ekko-param";

    const opciones = Array.isArray(spec.opciones) ? spec.opciones : [];
    if (!opciones.length) return envoltorio;

    const grupo = document.createElement("div");
    grupo.className = "ekko-seg";

    // El motor lee la eleccion con document.getElementById(domId).value, que
    // es lo que hacen los <select>. Un <div> no tiene .value, asi que el boton
    // se pintaba pero el motor seguia viendo "center". Este input oculto es el
    // que el motor lee; los botones solo lo actualizan. Por eso la eleccion se
    // ve Y se aplica, sin que el motor sepa que hay botones.
    let puente = null;
    if (spec.domId) {
        puente = document.createElement("input");
        puente.type = "hidden";
        puente.id = spec.domId;
        grupo.appendChild(puente);
    }
    // El valor REAL manda: si el motor ya tiene algo aplicado, el control se
    // muestra en ese valor y no en uno inventado.
    const delEstado = semilla(comando, spec);
    const inicial = String(
        opciones.some(o => String(o.valor) === String(delEstado)) ? delEstado
            : (spec.valorActual ?? opciones[0].valor ?? ""));
    let valor = inicial;

    const botones = opciones.map((op) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "ekko-seg-btn";
        b.textContent = op.etiqueta;
        if (op.ayuda) b.title = op.ayuda;
        b.dataset.valor = String(op.valor);
        b.addEventListener("click", () => { fijar(String(op.valor)); aplicador.aplicarAhora(); });
        grupo.appendChild(b);
        return b;
    });

    const fijar = (v) => {
        valor = v;
        // El aplicador guarda SU copia del valor: si no se la actualiza aqui,
        // el comando siempre recibia el valor inicial del control.
        aplicador?.setValor(v);
        if (puente) puente.value = v;
        botones.forEach((b) => b.classList.toggle("is-activo", b.dataset.valor === v));
    };

    const aplicador = crearAplicador(spec, comando);
    fijar(inicial);
    // El motor tambien necesita saber cual quedo elegido.
    aplicador.setValor(valor);

    grupo.addEventListener("wheel", (ev) => {
        ev.preventDefault();
        const i = opciones.findIndex((o) => String(o.valor) === valor);
        const paso = ev.deltaY > 0 ? 1 : -1;
        const siguiente = opciones[(i + paso + opciones.length) % opciones.length];
        fijar(String(siguiente.valor));
        aplicador.pedir();
        clearTimeout(grupo.__ruedaT);
        grupo.__ruedaT = setTimeout(() => aplicador.aplicarAhora(), 220);
    }, { passive: false });

    envoltorio.appendChild(grupo);
    return envoltorio;
}

function crearParametro(spec, comando) {
    if (spec.tipo === "segmentos") return crearSegmentos(spec, comando);

    const envoltorio = document.createElement("label");
    envoltorio.className = "ekko-param";

    const texto = document.createElement("span");
    texto.className = "ekko-param-label";
    texto.textContent = spec.etiqueta;

    const valor = document.createElement("span");
    valor.className = "ekko-param-value";

    // --- Campo numerico editable: el cliente escribe el valor directo ---
    const numero = document.createElement("input");
    numero.type = "number";
    numero.className = "ekko-param-number";
    numero.min = String(spec.min);
    numero.max = String(spec.max);
    numero.step = String(spec.paso);

    const rango = document.createElement("input");
    rango.type = "range";
    rango.min = String(spec.min);
    rango.max = String(spec.max);
    rango.step = String(spec.paso);
    rango.className = "ekko-param-input";
    rango.title = spec.ayuda || spec.etiqueta;
    numero.title = spec.ayuda || spec.etiqueta;

    // domId es el puente con el motor: contorno.js busca estos ids con
    // getElementById, asi el control y el motor no pueden separarse nunca.
    if (spec.domId) {
        rango.id = spec.domId;
        numero.id = spec.domId + "Num";
    }
    // Las unidades: un borde de fondo va en porcentaje; un grosor de linea no.
    // Sin esto se veria "12%" en algo que no es un porcentaje.
    const sufijo = spec.sufijo !== undefined ? spec.sufijo : "%";

    // El estado real del control manda sobre el declarado: si el motor ya
    // toco CFG, la barra no puede mostrar un numero inventado.
    const cfg = spec.leerCfg
        ? spec.leerCfg()
        : window.EKKO?.BackgroundRemover?.config?.[spec.claveCfg];
    const fraccion = typeof cfg === "number" ? cfg : 0.5;
    const delEstado = semilla(comando, spec);
    const valorActual = Number.isFinite(delEstado)
        ? delEstado
        : (spec.valorActual !== undefined
            ? spec.valorActual
            : Math.round(Math.max(spec.min, Math.min(spec.max, fraccion * 100))));

    const aplicador = crearAplicador(spec, comando);

    // pintar NO guarda el valor: se lo pasa al aplicador. Asi el control y el
    // motor nunca pueden discrepar.
    // La unidad se escribe UNA vez, al lado de la caja numerica. El numero ya
    // esta en la caja: repetirlo en la etiqueta era "1 px px", el defecto que
    // se veia en la tira.
    valor.textContent = sufijo;
    valor.hidden = !sufijo;

    const pintar = v => {
        const n = Math.max(spec.min, Math.min(spec.max, Math.round(v)));
        rango.value = String(n);
        numero.value = String(n);
        aplicador.setValor(n);
        return n;
    };

    pintar(valorActual);

    // 1) Arrastre: se aplica EN VIVO. Antes solo se aplicaba al soltar, y con un
    //    raton el evento `change` llega tarde o no llega: el cliente arrastraba
    //    y no veia nada hasta que soltaba, en un canvas que puede
    //    tardar en recomponerse. Ahora cada movimiento recompone (una sola vez
    //    por fotograma) y el recorte se ve seguir al dedo.
    rango.addEventListener("input", () => { pintar(Number(rango.value)); aplicador.pedir(); });
    rango.addEventListener("change", () => { pintar(Number(rango.value)); aplicador.aplicarAhora(); });

    // 2) Teclado: escribir el numero y confirmar.
    numero.addEventListener("input", () => {
        const v = Number(numero.value);
        if (!Number.isFinite(v)) return;
        pintar(v);
    });
    const confirmar = () => { pintar(Number(numero.value)); aplicador.aplicarAhora(); };
    numero.addEventListener("change", confirmar);
    numero.addEventListener("blur", confirmar);
    numero.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") { confirmar(); numero.blur(); ev.preventDefault(); }
    });

    // 3) Rueda del raton. preventDefault para que la pagina no scrollee.
    const rueda = (delta) => {
        const paso = Math.max(1, Number(spec.paso) || 1) * (Math.abs(delta) >= 100 ? 5 : 1);
        pintar(aplicador.obtener() + (delta > 0 ? -paso : paso));
        aplicador.pedir();
        // Retraso corto: si deja de girar, se aplica igual.
        clearTimeout(rango.__ruedaT);
        rango.__ruedaT = setTimeout(() => aplicador.aplicarAhora(), 220);
    };
    [rango, numero].forEach(ctrl => {
        ctrl.addEventListener("wheel", (ev) => { ev.preventDefault(); rueda(ev.deltaY); }, { passive: false });
    });

    envoltorio.append(texto, rango, numero, valor);
    return envoltorio;
}

const LLAVE_POSICION = "ekko.params.pos";

/** El panel NO es una ventana: se DOCKA debajo del panel superior y se lee
 *  como la expansion hacia abajo de la cinta (variante (b) aprobada: los
 *  controles aparecen solo cuando el cliente pulsa la herramienta).
 *  cascadeToolbar.js tiene ademas un observador que afina el ancla al boton
 *  exacto que abrio el panel; este lugar es el default del primer pintado y
 *  el fallback de los resize. El ancla real de la cinta nueva es #topBar:
 *  #contextual-toolbar quedo como vestigio display:none (rect 0x0) de la
 *  interfaz anterior y como ancla producia la esquina 0,0. */
function colocar(cont) {
    const ancho = cont.offsetWidth || 420;
    const barra = el("topBar");
    const r = barra ? barra.getBoundingClientRect() : null;
    let x = r ? r.left + r.width / 2 - ancho / 2 : (window.innerWidth - ancho) / 2;
    const y = r ? r.bottom + 4 : 90;
    // Siempre dentro de la ventana visible.
    x = Math.max(8, Math.min(window.innerWidth - ancho - 8, x));
    cont.style.left = Math.round(x) + "px";
    cont.style.top = Math.round(y) + "px";
}

function hacerArrastrable(cont) {
    const asa = cont.querySelector('.ekko-param-asa');
    if (!asa) return;

    let dx = 0, dy = 0, moviendo = false;

    const inicio = (ev) => {
        if (ev.target.closest('input, button, select, textarea')) return;
        const r = cont.getBoundingClientRect();
        const p = ev.touches ? ev.touches[0] : ev;
        dx = p.clientX - r.left;
        dy = p.clientY - r.top;
        moviendo = true;
        cont.classList.add('is-arrastrando');
        ev.preventDefault();
    };
    const mover = (ev) => {
        if (!moviendo) return;
        const p = ev.touches ? ev.touches[0] : ev;
        const x = p.clientX - dx, y = p.clientY - dy;
        const ancho = cont.offsetWidth, alto = cont.offsetHeight;
        cont.style.left = Math.round(Math.max(8, Math.min(window.innerWidth - ancho - 8, x))) + 'px';
        cont.style.top = Math.round(Math.max(8, Math.min(window.innerHeight - alto - 8, y))) + 'px';
        ev.preventDefault();
    };
    const fin = () => {
        if (!moviendo) return;
        moviendo = false;
        cont.classList.remove('is-arrastrando');
        try {
            localStorage.setItem(LLAVE_POSICION, JSON.stringify({
                x: parseFloat(cont.style.left) || 0,
                y: parseFloat(cont.style.top) || 0
            }));
        } catch (_) {}
    };

    asa.addEventListener('pointerdown', inicio);
    window.addEventListener('pointermove', mover);
    window.addEventListener('pointerup', fin);
    window.addEventListener('pointercancel', fin);
}

/* ------------------------------------------------------------------
   HOGAR DE BANDA (Ronda 15, maqueta CAD aprobada por el dueño).

   Regla del taller: una herramienta con parámetros es un HOGAR del panel
   superior, NO una ventana emergente. El clic en Contorno no abre una caja
   flotando sobre el lienzo: enciende el hogar PARÁMETROS dentro de la
   banda, junto a los demás hogares, con su título abajo. Se cierra al
   deseleccionar. ÚNICA excepción: Editar Fondo conserva su ventana propia
   (#ventana-editar-fondo), que vive en otro módulo.

   Si no hay banda (modo compacto, superficies de respaldo) la superficie
   flota como antes: nada se rompe hacia atrás.
   ------------------------------------------------------------------ */
const GRUPO_PARAMS = "parametros";

function hogarDeBanda() {
    const body = document.querySelector("#topBar .ekko-ribbon-body");
    if (!body) return null;
    let g = body.querySelector('.ekko-ribbon-group[data-group="' + GRUPO_PARAMS + '"]');
    if (!g) {
        g = document.createElement("div");
        g.className = "ekko-ribbon-group";
        g.dataset.group = GRUPO_PARAMS;
        const cuerpo = document.createElement("div");
        cuerpo.className = "ekko-ribbon-group-body";
        const cabeza = document.createElement("div");
        cabeza.className = "ekko-ribbon-group-head";
        cabeza.setAttribute("aria-hidden", "true"); // informativo, no plegable
        const titulo = document.createElement("span");
        titulo.className = "ekko-ribbon-group-title";
        cabeza.appendChild(titulo);
        g.appendChild(cuerpo);
        g.appendChild(cabeza);
        // Antes de la info de selección: queda en la zona de hogares, no
        // arrastrado hasta el borde derecho por el margin-left:auto.
        body.insertBefore(g, body.querySelector("#selectionInfo"));
    }
    return g;
}

function pintar(comando, recentrar) {
    const spec = PARAM_SPECS[comando];
    if (!spec) return;

    const cont = asegurarSuperficie();
    if (!cont) return;

    desmontarPanelPersonalizado();
    cont.innerHTML = "";
    cont.dataset.comando = comando;
    cont.classList.remove('is-pegada', 'is-texto');

    // Asa: separa visualmente el panel de la barra, lo hace arrastrable y dice
    // QUE se esta ajustando, para que no se confunda con una toolbar mas.
    const asa = document.createElement("div");
    asa.className = "ekko-param-asa";
    asa.innerHTML = '<span aria-hidden="true">⠿</span><span>' + spec.etiqueta + '</span>';
    cont.appendChild(asa);

    if (spec.personalizado) {
        pintarPersonalizado(comando, cont);
    } else {
        const visibles = (spec.parametros || []).filter(p => !p.disponible || p.disponible());
        const conGrupos = visibles.some(p => p.grupo);

        if (conGrupos) {
            const orden = [];
            const porNombre = new Map();
            visibles.forEach(p => {
                const nombre = p.grupo || "";
                if (!porNombre.has(nombre)) {
                    const g = { nombre, controles: [] };
                    porNombre.set(nombre, g);
                    orden.push(g);
                }
                porNombre.get(nombre).controles.push(p);
            });

            orden.forEach(g => {
                const caja = document.createElement("div");
                caja.className = "ekko-param-grupo";
                if (g.nombre) {
                    const titulo = document.createElement("div");
                    titulo.className = "ekko-param-grupo-titulo";
                    titulo.textContent = g.nombre;
                    caja.appendChild(titulo);
                }
                const fila = document.createElement("div");
                fila.className = "ekko-param-fila";
                g.controles.forEach(p => fila.appendChild(crearParametro(p, comando)));
                caja.appendChild(fila);
                cont.appendChild(caja);
            });
        } else {
            visibles.forEach(p => cont.appendChild(crearParametro(p, comando)));
        }

        (spec.acciones || []).forEach(a => {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "ekko-param-action";
            b.textContent = a.etiqueta;
            b.addEventListener("click", () => {
                try { a.ejecutar(); } catch (e) { console.warn("[EKKO] accion", a.id, e); }
            });
            cont.appendChild(b);
        });
    }

    const cerrar = document.createElement("button");
    cerrar.type = "button";
    cerrar.className = "ekko-param-close";
    cerrar.title = "Cerrar";
    cerrar.setAttribute("aria-label", "Cerrar parametros");
    cerrar.textContent = "×";
    cerrar.addEventListener("click", () => cerrarParametros());
    cont.appendChild(cerrar);

    cont.style.display = "flex";

    // Ronda 15 (maqueta CAD): con banda presente, la superficie vive DENTRO
    // del hogar PARÁMETROS de la banda; sin banda flota como siempre.
    const hogar = hogarDeBanda();
    if (hogar) {
        hogar.querySelector(".ekko-ribbon-group-title").textContent = spec.etiqueta;
        hogar.querySelector(".ekko-ribbon-group-body").appendChild(cont);
        cont.classList.add("is-hogar");
        /* R33 · P1: MEDIDO, con el hogar Curvar abierto la banda tenia
           1326px de contenido en 1213px de ventana: el hogar derecho
           quedaba cortado y solo aparecia un chevron sin decir de que.
           La banda lo desplaza sola hasta dejarlo completo a la vista. */
        try { hogar.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch (_) {}
    } else {
        // Se mide primero con el panel ya en pantalla y luego se coloca: hace
        // falta conocer su ancho real para centrarlo bajo la cinta.
        colocar(cont);
    }
}

export function cerrarParametros() {
    const comando = comandoAbierto;
    const spec = PARAM_SPECS[comando];
    if (superficie) {
        desmontarPanelPersonalizado();
        superficie.style.display = "none";
        superficie.innerHTML = "";
        delete superficie.dataset.comando;
        // Ronda 15: si la superficie vive DENTRO del hogar de la banda, el hogar
        // queda vacio y manchando la banda: se remueve entero. La proxima
        // apertura lo vuelve a crear (hogarDeBanda) y la superficie se re-crea
        // sola en asegurarSuperficie.
        const hogar = superficie.closest('.ekko-ribbon-group[data-group="' + GRUPO_PARAMS + '"]');
        if (hogar) hogar.remove();
    }
    comandoAbierto = null;
    if (spec?.personalizado) spec.alCerrar?.();
    // Si el panel se cierra con un preview de contorno en pantalla (arrastre
    // interrumpido), el trazo magenta no puede quedarse flotando: se limpia.
    try { window.EKKO?.quitarPreviewContorno?.(); } catch (_) {}
}

/* R33 · P3: con los controles YA A LA VISTA en el hogar "Curvar y
   espaciar" (caja numerica + barra por nombre), abrir el hogar derecho
   moveria esos mismos nodos fuera del hogar y dejaria un hueco: el clic
   ENFOCA la caja numerica de ese nombre (y destella la fila) para que se
   vea cual es cual. Si los controles NO se ven (banda compacta, otra
   pestana), manda el camino viejo: hogar derecho con los mismos nodos. */
const FOCO_POR_COMANDO = Object.freeze({ curvar: "ctxCurveRadius", espaciar: "ctxTextSpacing" });

function enfocarControlEnBanda(comando) {
    const idFoco = FOCO_POR_COMANDO[comando];
    const caja = idFoco ? el(idFoco) : null;
    const barraId = comando === "curvar" ? "ctxTextCurvature" : "ctxTextSpacingSlider";
    const barra = el(barraId);
    if (!caja || !barra) return false;
    const visible = n => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(n).display !== "none"; };
    if (!visible(caja) || !visible(barra)) return false;
    try { caja.focus({ preventScroll: true }); } catch (_) {}
    try { caja.select?.(); } catch (_) {}
    const fila = caja.closest("[data-ekko-fila]") || barra.closest("[data-ekko-fila]");
    if (fila) {
        fila.classList.remove("ekko-fila-destello");
        void fila.offsetWidth;                 // reinicia la animacion
        fila.classList.add("ekko-fila-destello");
        setTimeout(() => fila.classList.remove("ekko-fila-destello"), 1200);
    }
    return true;
}

export function alternarParametros(comando) {
    const spec = PARAM_SPECS[comando];
    if (!spec || spec.inline) return;
    if (comandoAbierto === comando) { cerrarParametros(); return; }
    if (comandoAbierto) cerrarParametros();
    if (FOCO_POR_COMANDO[comando] && enfocarControlEnBanda(comando)) return;
    if (spec.personalizado) {
        const owner = ownerActual();
        if (!owner || spec.alAbrir?.(owner) !== true) return;
    }
    comandoAbierto = comando;
    pintar(comando, false);
}

/**
 * Se engancha en fase de captura y NO detiene el evento: el clic sigue
 * llegando al onclick o al data-ekko-command de siempre, asi que el comando
 * se ejecuta exactamente igual que antes de existir este archivo. Aqui solo
 * se anade el desplegable.
 */
export function initParametros() {
    document.addEventListener("click", (ev) => {
        const boton = ev.target.closest && ev.target.closest("[data-fusion-btn]");
        if (!boton) return;
        const comando = boton.dataset.fusionBtn;
        if (!PARAM_SPECS[comando]) return;
        setTimeout(() => alternarParametros(comando), 0);
    }, true);

    document.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape" && comandoAbierto) cerrarParametros();
    });

    // Si la ventana cambia de tamano, el panel se mantiene dentro: sin esto
    // se quedaria colgando fuera de la pantalla al rotar una tablet. Si vive
    // incrustada en el hogar de la banda no aplica: la banda la acomoda sola.
    window.addEventListener("resize", () => {
        if (superficie && superficie.style.display !== "none" && !superficie.classList.contains("is-hogar")) {
            colocar(superficie, false);
        }
    });

    // El panel se pinta con la seleccion que habia al abrirlo. Hay controles
    // cuyo disponible() depende de CUANTAS piezas hay (Aplicar a), asi que si
    // el cliente cambia la seleccion con el panel abierto hay que repintar; si
    // no, el boton aparece o desaparece con retraso y miente.
    // Ronda 15: la senal ANTES nunca se emitia (codigo muerto); ahora la
    // dispara commitSelectionContext. Y con el regla del dueño (maqueta CAD):
    // si no queda nada seleccionado, el hogar de parámetros SE CIERRA.
    document.addEventListener("ekko:seleccion-cambio", () => {
        if (!comandoAbierto) return;
        if (!window.selectedItems?.length && !window.selectedItem) {
            cerrarParametros();
            return;
        }
        if (PARAM_SPECS[comandoAbierto]?.personalizado) {
            const owner = ownerActual();
            if (!owner || !window.EKKO_TEXT_BEND?.isMode?.(owner)) {
                cerrarParametros();
                return;
            }
            setTimeout(() => {
                const actual = ownerActual();
                if (!comandoAbierto || !actual || !window.EKKO_TEXT_BEND?.isMode?.(actual)) {
                    cerrarParametros();
                    return;
                }
                window.EKKO_TEXT_BEND?.syncInputs?.();
            }, 0);
            return;
        }
        setTimeout(() => {
            if (comandoAbierto && superficie && superficie.style.display !== "none") {
                pintar(comandoAbierto, false);
            }
        }, 0);
    });

    Object.keys(PARAM_SPECS).forEach(comando => {
        // Un comando inline no ofrece "hay mas que configurar" porque no abre
        // ninguna ventana: su ▾ estaria mostrando un popover vacio.
        if (PARAM_SPECS[comando].inline) return;
        document.querySelectorAll(`[data-fusion-btn="${comando}"]`)
            .forEach(b => b.setAttribute("data-ekko-has-params", comando));
    });

    console.log("%c[EKKO PARAMS] Parametros por comando inicializados.", "color:#2563eb;font-weight:bold;");
}

if (typeof window !== "undefined") {
    window.EKKO_PARAMETROS = { PARAM_SPECS, abrir: alternarParametros, cerrar: cerrarParametros };
}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initParametros, { once: true });
} else {
    initParametros();
}
