import { semanticKind, VECTOR_KIND, isCutLine } from "./vectorSemantics.js";
import { getPublicOwner, isMockupOrMask, isContainmentWrapper } from "./designGeometry.js";

/* =========================================================================
   EKKO STUDIO — MOTOR DE CAPACIDADES (v1.0)

   Fuente UNICA de verdad para decidir que herramientas se muestran.

   Antes habia dos decididores que se pisaban entre si:
     - canvasControlsIntegration.resolveButtonSet()  (tabla de casos fijos)
     - panelCommandBridge.classifySelection()       (Calado/Rellenar sueltos)
   y getSelectionTypes() no distinguia un vector SOLIDO de un HUECO, por lo
   que Calar y Rellenar nunca se decidian bien.

   Aqui cada herramienta DECLARA que especies y que roles soporta, y la barra
   muestra un boton solo si TODOS los objetos seleccionados lo soportan.
   Es el mismo criterio de AutoCAD, Word y los editores comunes: nada de casos fijos.
   ========================================================================= */

/* =========================================================================
   ESPECIES: TRES, Y SOLO TRES.

   Lo que el cliente puede cargar en EKKO son vectores, imagenes y textos.
   Todo lo demas es una PROPIEDAD de uno de esos tres, no un tipo aparte:

     - Una linea de corte es un vector con isCutLine. Sigue siendo vector:
       por eso le sirven el contorno y las booleanas como a cualquier otro.
     - Una fusion es un vector que tiene una imagen adentro. Por eso sale
       en la pestana Vector, y a la vez ofrece "Quitar Fusion" y "Trazar".
     - Un grupo no es un tipo: es un envoltorio. Se clasifica por lo que
       TIENE ADENTRO, y si tiene mas de una cosa, primero hay que
       desagrupar para saber con que se esta trabajando.

   Antes existian LINE, GROUP y FUSION como especies propias. Eso obligaba
   al motor a adivinar que hacer con un grupo, y por eso un grupo mixto
   terminaba en la pestana "Varios", ofreciendo Union y Distribuir sobre un
   solo objeto apretado. Con tres especies eso no puede pasar: un grupo
   misto es un vector con imagen y texto adentro, y por definicion hay que
   abrirlo primero.

   NUNCA se decide por la etiqueta. Un QR no es "un QR": es un
   CompoundPath, o sea un vector, y se comporta como cualquier vector. Un
   objeto se identifica por su clase y sus propiedades geometricas, jamas
   por su nombre.
   ========================================================================= */
export const SPECIES = Object.freeze({
  RASTER: "raster",
  VECTOR: "vector",
  TEXT: "text",
  /* No es un tipo que el cliente pueda cargar. Es un grupo que tiene mas de
     una especie adentro: hay que desagruparlo antes de poder operarlo. */
  MIXED: "mixed"
});

/* PROPIEDADES de un vector. No son tipos: describen que le pasa a un vector,
   y por eso el motor las lee sin cambiarle la especie. */
export const PROPS = Object.freeze({
  /* Vector que tiene una imagen fusionada adentro. Sale en la pestana
     Vector y por eso ofrece Quitar Fusion y Trazar. */
  containsImage: "contieneImagen",
  /* Vector que es una linea de corte. Sigue siendo vector: por eso le
     sirven el contorno y las booleanas. */
  cutLine: "esLineaDeCorte"
});

export const ROLE = Object.freeze({
  SOLID: VECTOR_KIND.SOLID,
  HOLE: VECTOR_KIND.HOLE,
  CUTLINE: "cutline",
  NEUTRAL: "neutral"
});

const VECTOR_CLASSES = ["Path", "CompoundPath", "Shape", "PlacedSymbol", "SymbolItem"];

function ownerOf(item) {
  try { return getPublicOwner(item) || item; } catch (_) { return item; }
}

/**
 * ¿ESTA SELECCION LLEVA ARRIBA UN RECORTE hecho por Quitar Fondo?
 *
 * La marca `quitarFondoIA` la escribe backgroundRemover en el `data` del
 * RASTER vivo (no del envoltorio). `ownerOf` resuelve el envoltorio
 * publico, pero sobre un wrapper de contencion de mockup puede terminar
 * en el GRUPO que tiene el raster adentro, y leer `owner.data` directo
 * pierde la marca.
 *
 * El propio modulo ya resuelve este problema por su lado (resolverImagen,
 * imagenEnRetoque): aca se usa la MISMA idea para que la regla de la barra
 * y el comportamiento del modulo no discrepen. 2026-10-28.
 */
function llevaRecorte(entry) {
  if (!entry || typeof entry !== "object") return false;
  const esMarcado = it => !!(it && it.className === "Raster"
    && it.data && it.data.quitarFondoIA === true);
  if (esMarcado(entry.owner) || esMarcado(entry.item)) return true;
  /* Wrapper: el raster marcado vive adentro. Busqueda por niveles, igual
     que resolverImagen en backgroundRemover. */
  const raices = [entry.owner, entry.item].filter(r =>
    r && typeof r === "object" && Array.isArray(r.children));
  for (const raiz of raices) {
    const pila = [...raiz.children];
    while (pila.length) {
      const c = pila.shift();
      if (!c) continue;
      if (esMarcado(c)) return true;
      if (Array.isArray(c.children)) pila.push(...c.children);
    }
  }
  return false;
}

/**
 * Un objeto es CONTENEDOR si al apretar Descomponer se lo puede partir en
 * varias piezas y trabajar con cada una por separado.
 *
 * Solo los Group y las piezas que conservan el grupo de un SVG importado.
 * Un CompoundPath tiene hijos, pero son los TRAZOS que lo componen, no partes
 * sueltas: partirlo deja de darle sentido. Por eso un QR, una letra
 * vectorizada o una forma son una pieza y no se descomponen.
 */
function esContenedor(entry) {
  const owner = entry.owner;
  if (!owner) return false;
  if (owner.className === "Group") return true;
  if (entry.species !== SPECIES.VECTOR) return false;
  const data = owner.data || {};

  /* Resultado de una booleana (Union, Restar, Interseccion, Diferencia): la
     pieza nueva nace con contornos disjuntos que el dueño quiere poder
     separar y re-trabajar ("una vez que se crea la booleana no se puede
     volver a descomponer"). La marca la escribe performBooleanOperation, asi
     un QR o un trazado siguen siendo UNA pieza y no explotan en 120 partes.

     Va ANTES del freno de "ya descompuesta": si la booleana se hizo sobre
     piezas que ya habian pasado por Descomponer, el keeper HEREDA esa marca
     del operando, y el freno tapaba el booleanResult. El booleanResult es de
     la pieza NUEVA: siempre se puede volver a abrir. */
  if (owner.className === "CompoundPath" && data.booleanResult === true) {
    return true;
  }

  // Una pieza ya descompuesta no vuelve a contenedor.
  if (data.decomposedLayer === true) return false;

  // Grupo importado de un SVG: se abre en sus partes.
  if (data.svgSourceGroup || data.fromSvgImport || data.importedGroup) return true;

  /* Un objeto COMPUESTO se puede descomponer solo cuando sus contornos
     tienen la topologia guardada: el pipeline de texto a vector escribe
     data.contours con el rol de cada uno (outer / hole), asi que la pieza
     que sale sabe si era solido o de que color.

     Se mira el ORIGEN y no la sola presencia de contours: un QR tambien los
     tiene, pero sus 120 modulos separados no significan nada, y una
     conversion de imagen idem. Solo el texto vectorizado gana. */
  if (owner.className === "CompoundPath" && data.source === "text-vector") {
    return Array.isArray(data.contours) && data.contours.length > 0;
  }
  return false;
}

/** Un grupo es un envoltorio: cuenta que cosa de diseno tiene adentro. */
function contenidoDeGrupo(owner) {
  const especies = new Set();
  const visit = (node, dentroDeTexto) => {
    if (!node) return;
    const data = node.data || {};
    if (data.mockup || data.isMask || data.wasClipMask || node.clipMask ||
        data.isSelectionBox || data.isHandle || data.isMeasurement ||
        data.isSmartGuide || data.isNodeEditOverlay || data.isTracePreview) return;
    /* TEXTO: el dueño, su envoltorio (curvado/espaciado/subrayado) y la
       geometria de DECORACION que lo acompaña (el rectangulo del subrayado
       y los glifos ya horneados de un texto curvado). Sin esto, un texto
       subrayado o curvado salia mezclado TEXTO+VECTOR, species.size = 2, y
       el manifiesto escondia Negrita/Cursiva/Subrayado/Tipografia enteros
       ("los botones no funcionan o faltan"): no habia manera de sacar el
       subrayado ni de cambiar la fuente de un texto curvado. */
    const esTexto = data.isText === true || data.isCurvedGroup === true ||
        data.isSpacedGroup === true || data.isUnderlinedGroup === true ||
        data.isUnderlineLine === true || data.isUnderlineGeometry === true ||
        node.className === "PointText";
    if (esTexto) {
      especies.add(SPECIES.TEXT);
    } else if (node.className === "Raster") {
      especies.add(SPECIES.RASTER);
    } else if (VECTOR_CLASSES.includes(node.className)) {
      /* Lo que vive DENTRO de un envoltorio de texto es texto horneado,
         no un vector suelto: ver arriba. */
      especies.add(dentroDeTexto ? SPECIES.TEXT : SPECIES.VECTOR);
    }
    (node.children || []).forEach(h => visit(h, dentroDeTexto || esTexto));
  };
  visit(owner, false);
  return especies;
}

/**
 * Especie del objeto: VECTOR, RASTER o TEXT. Nada mas.
 *
 * Un grupo no tiene especie propia: se lee por lo que contiene. Si tiene
 * una sola cosa, es esa cosa. Si tiene varias, es un vector multiple y por
 * definicion hay que desagrupar antes de operar: por eso describeSelection
 * marca mezcla y la cinta ofrece solo "Desagrupar".
 *
 * Ni la fusion ni la linea de corte cambian la especie: son propiedades.
 */
export function speciesOf(item) {
  const owner = ownerOf(item);
  if (!owner) return null;
  const data = owner.data || {};
  if (data.isText || data.isCurvedGroup || data.isSpacedGroup || owner.className === "PointText") {
    return SPECIES.TEXT;
  }
  if (owner.className === "Raster") return SPECIES.RASTER;
  if (VECTOR_CLASSES.includes(owner.className)) return SPECIES.VECTOR;
  if (owner.className === "Group") {
    /* UNA FUSION ES UN VECTOR QUE TIENE UNA IMAGEN ADENTRO. No es un grupo
       mixto cualquiera: es una sola pieza compuesta, con su unico contorno
       (la mascara vectorial) y su relleno (la imagen). Por eso se reporta
       como vector, y por eso ofrece Quitar Fusion y Trazar. Sin esto, una
       fusion caia en la categoria de grupo mixto y no le ofrecia nada. */
    if (data.isSmartFusion) return SPECIES.VECTOR;

    const dentro = contenidoDeGrupo(owner);
    if (dentro.size === 1) return [...dentro][0];
    // Vacio: un Group sin contenido de diseno (un marco, por ejemplo) no es
    // una especie y no debe aparecer en la cinta. Si tiene varias cosas, se
    // reporta como mezcla y la cinta ofrece solo Desagrupar.
    if (dentro.size === 0) return null;
    return SPECIES.MIXED;
  }
  return null;
}

/** Papel fisico: lo que hace el laser con esta pieza. */
export function roleOf(item) {
  const owner = ownerOf(item);
  if (!owner) return ROLE.NEUTRAL;
  if (isCutLine(owner)) return ROLE.CUTLINE;
  try {
    const kind = semanticKind(owner);
    if (kind === VECTOR_KIND.HOLE) return ROLE.HOLE;
    if (kind === VECTOR_KIND.SOLID) return ROLE.SOLID;
  } catch (_) {}
  return ROLE.NEUTRAL;
}

/** Un grupo estructural aporta vectores si todos sus descendientes de diseno
 *  son vectores o lineas (sin imagen ni texto). Asi un SVG recien importado
 *  ofrece Descomponer aunque su raiz sea un Group. */
function groupHasOnlyVectorish(owner) {
  if (!owner || owner.className !== "Group") return false;
  let vectorish = 0;
  let invalido = false;
  const visit = node => {
    if (!node || invalido) return;
    const data = node.data || {};
    if (data.mockup || data.isMask || data.wasClipMask || node.clipMask ||
        data.isSelectionBox || data.isHandle || data.isMeasurement ||
        data.isSmartGuide || data.isNodeEditOverlay || data.isTracePreview) return;
    if (node.className === "Raster" || node.className === "PointText" ||
        data.isText || data.isCurvedGroup || data.isSpacedGroup) {
      // Una imagen o un texto adentro: primero Desagrupar, despues se
      // seleccionan los vectores sueltos y se descomponen.
      invalido = true;
      return;
    }
    if (["Path", "CompoundPath", "Shape"].includes(node.className)) vectorish++;
    (node.children || []).forEach(visit);
  };
  visit(owner);
  return !invalido && vectorish > 0;
}

export function isProductElement(item) {
  const owner = ownerOf(item);
  if (!owner) return true;
  try {
    if (isMockupOrMask(owner)) return true;
    if (isContainmentWrapper(owner)) return true;
  } catch (_) {}
  return owner === window.currentMockup || owner === window.clipMask;
}

/**
 * CUANTOS CONTORNOS DE CADA TIPO TRAE ADENTRO UN OBJETO.
 *
 * Un objeto compuesto puede ser solido y hueco AL MISMO TIEMPO: la O de una
 * letra es un contorno exterior y uno interior, dentro del mismo objeto.
 *
 * Preguntar solo "¿que rol tiene este objeto?" no alcanza, porque un objeto
 * solo puede responder una cosa. fontToPath.js ya etiqueta cada contorno
 * (outer / hole) y deja hasInternalHoles en el compuesto; aca se leen esos
 * datos para que el motor vea la topologia real.
 *
 * Un objeto sin contornos registrados cuenta por su propio rol, como antes:
 * un rectangulo es un solido, un circulo suelto puede ser un hueco.
 */
function contarContornos(entry) {
  const conteo = { solidos: 0, huecos: 0 };
  const owner = entry && entry.owner;
  if (!owner) return conteo;
  try {
    const data = owner.data || {};

    // CUTTER DE CALADO: la pieza entera ES un hueco. Sus sub-contornos son la
    // geometria del hueco (contorno por fuera + contorno por dentro), no
    // solidos nuevos; contarlos como solidos encendia hasSolid y apagaba
    // Rellenar justo para la pieza recien calada (regla hasHole && !hasSolid).
    if (data.isHole === true || data.isCalado === true) {
      return { solidos: 0, huecos: 1 };
    }

    // 1) el registro que deja el pipeline de texto a vector
    if (Array.isArray(data.contours) && data.contours.length) {
      for (const c of data.contours) {
        if (c.originalIsHole === true || c.isHole === true) conteo.huecos++;
        else conteo.solidos++;
      }
      return conteo;
    }

    // 2) si vino de otro lado, los sub-contornos pueden llevar la marca
    if (owner.className === "CompoundPath" && Array.isArray(owner.children)) {
      for (const c of owner.children) {
        const cd = (c && c.data) || {};
        if (cd.originalIsHole === true || cd.contourRole === "hole") conteo.huecos++;
        else conteo.solidos++;
      }
      return conteo;
    }
  } catch (_) {
    return { solidos: 0, huecos: 0 };
  }
  return conteo;
}

/** Desglose de una seleccion, listo para decidir. */
export function describeSelection(selection) {
  const list = (Array.isArray(selection) ? selection : [])
    .filter(Boolean)
    .map(item => {
      const owner = ownerOf(item);
      return {
        item,
        owner,
        species: speciesOf(item),
        role: roleOf(item)
      };
    })
    .filter(entry => entry.owner && entry.species && !isProductElement(entry.owner));

  const species = new Set(list.map(e => e.species));
  const roles = new Set(list.map(e => e.role));
  const solids = list.filter(e => e.role === ROLE.SOLID);
  const holes = list.filter(e => e.role === ROLE.HOLE);

  /* CONTORNOS INTERNOS. Un CompoundPath con 5 exteriores y 6 huecos es un
     objeto, pero TOPOLOGICAMENTE tiene 5 solidos y 6 huecos. Antes se contaba
     el rol del objeto y salia 1 solido 0 huecos, que escondia herramientas
     que si correspondian (invertir solidos y huecos, rellenar). */
  const conteos = list.map(contarContornos);
  const nSolidos = conteos.reduce((n, c) => n + c.solidos, 0);
  const nHuecos = conteos.reduce((n, c) => n + c.huecos, 0);
  /* Un objeto SIN contornos registrados conserva el conteo por su rol, para
     que un rectangulo suelto siga siendo 1 solido y no 0. */
  const solidosEfectivos = nSolidos > 0 ? nSolidos : solids.length;
  const huecosEfectivos = nHuecos > 0 ? nHuecos : holes.length;

  /* PROPIEDADES, no especies. Una fusion es un vector con una imagen
     adentro; una linea de corte es un vector. Ninguna de las dos cambia lo
     que el objeto es, solo lo que se le puede hacer. */
  const fusions = list.filter(e => esFusion(e.owner));
  const cutLines = list.filter(e => isCutLine(e.owner));

  return {
    list,
    count: list.length,
    species,
    roles,
    speciesCount: species.size,
    solids,
    holes,
    /* Los conteos con la topologia interna ya mirada. Los arreglos de arriba se
       dejan como estaban porque otras partes los leen por OBJETO. */
    solidosContados: solidosEfectivos,
    huecosContados: huecosEfectivos,
    fusions,
    cutLines,
    allSameSpecies: list.length > 0 && species.size <= 1,
    allSolid: list.length > 0 && huecosEfectivos === 0 && solidosEfectivos > 0,
    allHole: list.length > 0 && solidosEfectivos === 0 && huecosEfectivos > 0,
    hasSolid: solidosEfectivos > 0,
    hasHole: huecosEfectivos > 0,
    mixedRoles: solidosEfectivos > 0 && huecosEfectivos > 0,
    /* Un hueco que es un OBJETO suelto, no un contorno por dentro de otro.
       La diferencia importa: una letra con la O se cala bien (hay que cortar
       el contorno de afuera y el de adentro, y eso es justamente un calado),
       pero calar un objeto que SOLO es un hueco si que seria un absurdo.
       Por eso Calado mira esto y no hasHole. */
    hasHoleObject: holes.length > 0,
    hasSolidObject: solids.length > 0,
    /* Un grupo con varias especies adentro. Hay que desagruparlo antes de
       operar: no se le puede aplicar nada a "un vector con una imagen y un
       texto adentro" sin saber primero cual es cual. */
    hasMixed: list.some(e => e.species === SPECIES.MIXED),
    onlyVectorish: list.length > 0 && list.every(e => e.species === SPECIES.VECTOR)
  };
}

/** Un vector que tiene una imagen fusionada adentro. Sigue siendo vector. */
export function esFusion(owner) {
  const data = (owner && owner.data) || {};
  if (data.isSmartFusion) return true;
  // Un grupo con un Raster adentro tambien es una fusion, aunque no traiga la
  // marca: la imagen es el relleno y el vector es la mascara.
  if (!owner || owner.className !== "Group") return false;
  const dentro = contenidoDeGrupo(owner);
  return dentro.has(SPECIES.RASTER) && dentro.has(SPECIES.VECTOR);
}

const ALL_SPECIES = [SPECIES.RASTER, SPECIES.VECTOR, SPECIES.TEXT, SPECIES.MIXED];

/**
 * Declaracion de cada herramienta. `active` recibe el desglose de la
 * seleccion y devuelve true/false. Asi una regla compleja no queda escondida
 * en un if/else de barra.
 *
 * REGLAS DE SELECCION MULTIPLE (del cliente):
 *   - Un objeto -> todo lo de su tipo queda visible.
 *   - Varios del mismo tipo -> agrupar, alinear y distribuir SI; editar NO.
 *     Por eso las herramientas de edicion exigen count === 1.
 *   - Excepcion: QUITAR FONDO y EDITAR FONDO. MEDIDO (2026-10-29): con dos
 *     imagenes cargadas el boton de Quitar Fondo desaparecia (exigia
 *     count === 1) y no quedaba NINGUNA salida. No es una edicion geometrica
 *     sobre un conjunto: es la MISMA operacion repetida por capa, como en
 *     apps de retoque. Cada foto conserva su recorte y su sesion
 *     propios (marcas `quitarFondoIA` / `ekkoFondoClave` por item), asi que
 *     el lote no mezcla nada y cada una se puede editar despues sola, en el
 *     orden que el cliente quiera.
 *   - Fusionar -> SOLO si hay vector + imagen. Solo vectores o solo
 *     imagenes: no se fusiona. (La regla de `fusion` ya lo dice.)
 *   - Booleanas, descomponer, solidos/huecos y auditar son operaciones
 *     geometricas pensadas para varios objetos: quedan como estan.
 */
export const TOOLS = {
  // --- Siempre activas: sirven para cualquier objeto ---
  delete:      { label: "Eliminar",     always: true },
  duplicate:   { label: "Duplicar",     always: true },
  copy:        { label: "Copiar",       always: true },
  paste:       { label: "Pegar",        always: true },
  bringForward:{ label: "Subir capa",   always: true },
  sendBackward:{ label: "Bajar capa",   always: true },
  toFront:     { label: "Al frente",    always: true },
  toBack:      { label: "Al fondo",     always: true },
  rotate:      { label: "Rotar",        always: true },
  flip:        { label: "Voltear",      always: true },
  size:        { label: "Tamaño",       always: true },
  measurements:{ label: "Cotas",        always: true },
  align:       { label: "Alinear",      always: true },
  /* Ronda 15 (modelo CAD del dueño, maqueta v3 aprobada): Centrar en producto
     es una herramienta con nombre propio. El motor la declara `always` y la
     puerta fina (pedir seleccion) la pone el manifiesto con su `rule`. Asi
     los tres botones de centrar pueden verse APAGADOS con motivo en la
     pestana Edicion, como el resto de la cinta, en vez de desaparecer. */
  centrar:     { label: "Centrar",      always: true },
  distribute:  { label: "Distribuir",   active: s => s.count >= 2 },
  zoom:        { label: "Ajustar vista",always: true },
  rulers:      { label: "Reglas",       always: true },
  guides:      { label: "Guías",        always: true },

  // --- Estructural ---
  group:       { label: "Agrupar",      active: s => s.count >= 2 },
  /* Desagrupar se ofrece siempre que haya un grupo apretado, sea homogeneo o
     mixto. Un grupo mixto NO se puede operar: primero hay que abrirlo para
     ver que hay adentro, y despues recien cada parte con su tipo. */
  ungroup:     { label: "Desagrupar",
                 active: s => s.count > 0 && s.list.some(e => e.owner?.className === "Group") },

  // --- Descomposicion ---
  //     Descomponer significa SEPARAR UNA PIEZA EN VARIAS. Solo tiene
  //     sentido si el objeto seleccionado es un contenedor: un grupo, o una
  //     pieza que todavia conserve el grupo de origen de un SVG importado.
  //
  //     Un CompoundPath NO es un contenedor. Sus hijos son los trazos que lo
  //     componen, no partes que el cliente pueda tratar por separado: un QR,
  //     una letra vectorizada o una forma con curvas son una sola pieza.
  //     Por eso NO se ofrece Descomponer, aunque por dentro tenga 120
  //     rectangulos. No es un caso especial para el QR: es la misma regla
  //     para cualquier vector que ya es una pieza unica.
  //
  //     Un grupo mixto tampoco: primero hay que desagrupar.
  decomposeVector: {
    label: "Descomponer Vector",
    /* El keeper de una booleana HEREDA decomposedLayer del operando del que
       nacio (la pieza ya habia pasado por Descomponer). La excepcion
       booleanResult deja pasar la pieza NUEVA: "una vez que se crea la
       booleana no se puede volver a descomponer" era exactamente esto. */
    active: s => s.count > 0 && !s.hasMixed && s.list.every(esContenedor) &&
      s.list.some(e => e.owner?.data?.decomposedLayer !== true || e.owner?.data?.booleanResult === true)
  },

  // --- Roles solido/hueco (edicion de UN objeto: con varios se ocultan) ---
  calado: {
    label: "Calar",
    // Todo vector cerrado puede calarse. Solo se bloquea si hay un hueco que
    // sea un OBJETO suelto: calar un objeto que solo es un hueco seria un
    // absurdo. Un hueco por DENTRO (la apertura de una letra) NO bloquea:
    // cortar el contorno de afuera y el de adentro es justamente el calado.
    active: s => s.count === 1 && s.onlyVectorish && s.hasSolid && !s.hasHoleObject
  },
  rellenar: {
    label: "Rellenar",
    active: s => s.count === 1 && s.onlyVectorish && s.hasHole && !s.hasSolid
  },
  solidHole: {
    label: "Sólidos ⇄ Huecos",
    // Un clic intercambia los papeles: sólidos -> huecos y huecos -> sólidos,
    // también cuando la selección es uniforme (solo sólidos o solo huecos).
    // invertSelectionRoles ya resuelve cada item por su rol, el freno
    // exclusivo de mixedRoles dejaba el botón muerto para las selecciones
    // que el cliente realmente usa (ej: sueltas SARA caladas y querés
    // solidificarlas sin mezclar con un sólido).
    active: s => s.count > 0 && s.onlyVectorish
  },

  // --- Geometria (edicion de UN objeto: con varios se ocultan) ---
  editNodes: {
    label: "Editar Nodos",
    // Cualquier vector (sólido, hueco o fusionado) y cualquier línea.
    // Una imagen no tiene nodos, así que queda oculta.
    active: s => s.count === 1 && s.onlyVectorish
  },
  cutSegment: {
    label: "Tijera",
    // La TIJERA opera sobre UNO o MUCHOS trazos a la vez: se apunta con el
    // cursor al pedazo que se quiere afuera, así que una selección múltiple
    // no la invalida (a diferencia de Editar Nodos, que abre un objeto).
    // Con una imagen seleccionada no hay nada que cortar: se oculta.
    active: s => s.count > 0 && s.onlyVectorish
  },
  boolean: {
    label: "Booleanas",
    active: s => s.count >= 2 && s.onlyVectorish
  },
  outline: {
    label: "Contorno",
    // Un solo concepto de contorno para imagen, vector y texto.
    // Con varios seleccionados TAMBIEN aplica: el panel decide con "Aplicar a"
    // si da un contorno alrededor de toda la silueta junta o uno por pieza.
    // Estaba limitado a count === 1, y por eso con dos imagenes el boton
    // simplemente no aparecia (medido en el editor).
    active: s => s.count >= 1 && [...s.species].every(sp =>
      sp === SPECIES.RASTER || sp === SPECIES.VECTOR || sp === SPECIES.TEXT)
  },
  audit: {
    label: "Auditar Vectores",
    active: s => s.count > 0 && s.onlyVectorish
  },

  // --- Imagen (edicion de UNA imagen: con varias se ocultan) ---
  // NO hay una herramienta "Contorno · recuadro": recuadro NO es un concepto
  // para el cliente. CONTORNO ES EL BORDE, y es una sola cosa. De donde sale
  // ese borde (silueta o caja) lo decide la app sola mirando la imagen, asi
  // que acá no hay una entrada aparte: solo `outline`.
  // "Quitar Fondo" se apaga en cuanto la imagen ya no tiene fondo: ofrecerlo
  // otra vez no haria nada, y lo que tiene sentido ahi es
  // "Editar Fondo". MEDIDO: con la imagen ya recortada seguian los dos
  // botones a la vez, que es lo que el cliente reporto como incoherente.
    removeBg: {
        label: "Quitar Fondo",
        // LOTE (2026-10-29): se ofrece con UNA o CON MUCHAS imagenes. Lo unico
        // que importa es que TODO lo seleccionado sea imagen y que AL MENOS
        // una todavia tenga fondo; las que ya esten recortadas se saltean en
        // el lote, no se procesan dos veces.
        active: s => s.speciesCount === 1 && s.species.has(SPECIES.RASTER)
            && s.list.some(it => !llevaRecorte(it))
    },
  traceImage:    { label: "Trazar Imagen", active: s => s.count === 1 && s.species.size === 1 && s.species.has(SPECIES.RASTER) },

  // --- Editar Fondo: el pincel de retoque (borrar / restaurar).
  //     Segundo escalon de la piramide: solo existe si el fondo YA se quito.
  //     No basta con que sea un Raster: tiene que ser un recorte con la marca
  //     que deja quitarFondo, asi que antes de quitar el fondo el boton
  //     queda oculto y no hay forma de abrir el pincel sin recorte. ---
  editCutout: {
    label: "Editar Fondo",
    // ALCANCE (2026-10-28): AL MENOS un recorte listo (`some`). Antes se
    // exigia que TODOS (`every`): con una seleccion mixta (1 recorte + 1
    // imagen con fondo) este boton desaparecia... y "Quitar Fondo" tambien
    // (exige UNA sola), dejando la barra sin NINGUNA herramienta de imagen,
    // los editores de retoque van por capa: la mascara de cada recorte se
    // edita por su lado, y esta regla adopta ese modelo. La ventana de
    // retoque abre el recorte marcado de la seleccion (imagenEnRetoque).
    active: s => s.list.some(llevaRecorte)
  },

  // --- Texto (edicion de UN texto: con varios se oculta) ---
  // R19F: el flujo de FUSION es texto+imagen seleccionados a la vez. Con la
  // regla anterior (count===1) el boton DESAPARECIA en ese momento — el
  // cliente veia "el boton no funciona". Ahora basta con que haya EXACTAMENTE
  // UN texto en la seleccion (pueden haber imagenes/vectores de mas);
  // convertTextToVector ya resuelve el texto entre los seleccionados (R19E).
  // Dos textos a la vez siguen ocultando: eso es edicion de a uno.
  textToVector:  { label: "Texto a Vector", active: s => s.list.filter(e => e.species === SPECIES.TEXT).length === 1 },

  // --- Fusion ---
  fusion: {
    label: "Fusionar",
    // REGLA DEL CLIENTE: fusionar SOLO si hay vector + imagen. Solo vectores
    // o solo imagenes: no se fusiona. Por eso se exigen las dos especies a la
    // vez: la imagen aporta el relleno, el vector o la linea aportan la mascara.
    active: s => {
      if (s.count < 2) return false;
      const rasters = s.list.filter(e => e.species === SPECIES.RASTER);
      const masks = s.list.filter(e => e.species === SPECIES.VECTOR);
      return rasters.length >= 1 && masks.length >= 1;
    }
  },

  // --- Fusion: NO es una especie. Es un vector que tiene una imagen
  //     adentro, asi que se declara por la PROPIEDAD "fusions" del resumen.
  //     Por eso viven en la pestana Vector y no en una pestana aparte. ---
  unfusion:        { label: "Quitar Fusión",  active: s => s.count > 0 && s.fusions.length === s.count },
  editFusionImage: { label: "Editar Imagen",  active: s => s.count === 1 && s.fusions.length === 1 }
};

/** Nombres de herramientas visibles para una seleccion. */
export function resolveToolNames(selection) {
  const selectionList = (Array.isArray(selection) ? selection : []).filter(Boolean);
  if (!selectionList.length) {
    return Object.entries(TOOLS)
      .filter(([, tool]) => tool.always)
      .map(([name]) => name);
  }
  const summary = describeSelection(selectionList);
  /* Un grupo con varias especies adentro (un vector, una imagen y un texto
     en la misma caja) NO se puede trabajar: hay que abrirlo primero para
     saber que hay. Se ofrece Desagrupar y nada mas, aunque la pestana
     "Varios" admita otras cosas, porque Alinear o Distribuir sobre un grupo
     con imagen adentro no significan nada. */
  if (summary.hasMixed) {
    /* Desagrupar es la unica salida OPERATIVA: un grupo mixto no se puede
       trabajar hasta abrirse. Pero las herramientas de VISTA no operan sobre
       la seleccion: zoom, reglas y guias tienen que seguir al alcance.
       MEDIDO 2026-10-30: se iban con el grupo mixto y la barra quedaba sin
       lupa ni reglas justo cuando hacen falta, para ver que hay adentro. */
    return ["ungroup", "zoom", "rulers", "guides"]
      .filter(name => TOOLS[name]?.always || TOOLS[name]?.active?.(summary));
  }
  return Object.entries(TOOLS)
    .filter(([, tool]) => {
      try { return tool.always ? true : !!tool.active?.(summary); }
      catch (_) { return false; }
    })
    .map(([name]) => name);
}

/** Alias historicos que la barra y el puente siguen esperando. */
const LEGACY_ALIAS = Object.freeze({
  booleanUnion: "boolean",
  booleanSubtract: "boolean",
  booleanIntersect: "boolean",
  booleanDifference: "boolean"
});

export function isToolEnabled(toolName, selection) {
  const canonical = LEGACY_ALIAS[toolName] || toolName;
  const tool = TOOLS[canonical];
  if (!tool) return false;
  const selectionList = (Array.isArray(selection) ? selection : []).filter(Boolean);
  if (!selectionList.length) return !!tool.always;
  if (tool.always) return true;
  try { return !!tool.active?.(describeSelection(selectionList)); }
  catch (_) { return false; }
}

/**
 * Traduce el motor a los nombres historicos que usan los data-fusion-btn de
 * las barras. Las dos superficies (panelCommandBridge y
 * canvasControlsIntegration) consumen ESTA funcion, por lo que la barra
 * superior y laemergente no pueden discrepar entre si.
 */
const ENGINE_TO_LEGACY = Object.freeze({
  boolean: ["booleanUnion", "booleanIntersect", "booleanSubtract", "booleanDifference"],
  group: ["group"],
  ungroup: ["ungroup"],
  align: ["align", "centerH", "centerV", "centerBoth", "alignLeft", "alignCenterX", "alignRight", "alignTop", "alignCenterY", "alignBottom"],
  distribute: ["distribute", "distributeH", "distributeV"],
  decomposeVector: ["decomposeVector"],
  editNodes: ["editNodes"],
  cutSegment: ["cutSegment"],
  outline: ["outline"],
  calado: ["calado"],
  rellenar: ["rellenar"],
  solidHole: ["solidHole"],
  fusion: ["fusion"],
  removeBg: ["removeBg"],
  traceImage: ["traceImage"],
  editCutout: ["editCutout"],
  textToVector: ["textToVector"],
  zoom: ["zoom"],
  rulers: ["rulers"],
  guides: ["guides"],
  measurements: ["measurements"]
});

export function legacyNamesFor(selection) {
  const selectionList = (Array.isArray(selection) ? selection : []).filter(Boolean);
  if (!selectionList.length) return ["zoom", "rulers", "guides", "measurements"];
  const enabled = new Set(resolveToolNames(selectionList));
  const names = [];
  Object.entries(ENGINE_TO_LEGACY).forEach(([tool, legacy]) => {
    if (!enabled.has(tool)) return;
    legacy.forEach(name => { if (!names.includes(name)) names.push(name); });
  });
  return names;
}

/* =========================================================================
   EKKO STUDIO — PESTAÑAS DE CONTEXTO (v1.0)

   El nivel 1 del panel de dos niveles. Decide QUE grupo de herramientas se
   despliega. El nivel 2 (los parametros de cada boton) vive en
   commandParameters.js.

   "auto" NO filtra: devuelve exactamente la interseccion completa que ya
   devolvia legacyNamesFor(). Eso mantiene el comportamiento actual intacto y
   evita sorpresas. Solo cuando el usuario pulsa una pestana explicita se
   restringe al grupo de esa pestana.
   ========================================================================= */

const ALWAYS_TOOLS = Object.entries(TOOLS)
  .filter(([, tool]) => tool.always)
  .map(([name]) => name);

/* Pestanas del modelo de TRES especies.
   - No existe pestana "Fusion": una fusion ES un vector con una imagen
     adentro para las REGLAS de botones, pero su PESTANA es Varios (R33 ·
     H2): el cliente necesita ahi los controles de IMAGEN y el hogar
     Fusion con "Quitar Fusion". Ver detectTab().
   - No existe pestana "Grupo": un grupo se clasifica por lo que contiene.
   - "Varios" es para varios objetos SUELTOS apretados a la vez, no para un
     grupo. Un grupo mixto cae aca y lo unico que ofrece es Desagrupar, que es
     justamente lo que hace falta para poder seguir trabajando. */
/* PESTAÑAS DEL MODELO CAD (dueño, maqueta v3 aprobada 2026-11-12).
   - INICIO (base) es SOLO el panel CREAR: cargar imagen/SVG, linea, formas,
     lapiz, texto y QR. Nada de organizacion ni lienzo: para eso esta
     EDICION, que esta SIEMPRE presente.
   - EDICION (nueva, siempre presente a la derecha de Inicio) engloba
     Tamaño + Organizar + Portapapeles + Lienzo. Sus botones se APAGAN y se
     ACTIVAN segun la seleccion; Lienzo queda siempre activo.
   - Imagen/Vector/Texto/Varios segun la identidad de la seleccion.
   - No existe pestana "vista"/"Organizar"/"Fusion"/"Grupo".
   El orden de las pestañas en pantalla lo arma tabsForSelection(). */
export const TABS = Object.freeze({
  base:     { id: "base",     label: "Inicio",  tools: [] },
  edicion:  { id: "edicion",  label: "Edición", tools: [...ALWAYS_TOOLS, "group", "ungroup", "distribute", "centrar"] },
  image:    { id: "image",    label: "Imagen",  tools: ["removeBg", "editCutout", "traceImage", "outline", "fusion", "size"] },
  vector:   { id: "vector",   label: "Vector",  tools: ["editNodes", "cutSegment", "decomposeVector", "boolean", "calado", "rellenar", "solidHole", "audit", "outline", "unfusion", "editFusionImage", "fusion", "size"] },
  text:     { id: "text",     label: "Texto",   tools: ["textToVector", "outline", "size"] },
  /* "Varios" lleva tambien Quitar Fondo y Editar Fondo: con varias imagenes
     apretadas la cinta cae aca (detectTab), y si no estaban blanqueadas el
     boton no salia NI en Varios NI en Imagen. Se filtran igual por la regla
     del motor, asi que con vectores o texto siguen sin aparecer.
     Contorno entra por el MISMO motivo: con dos imagenes la cinta se abre en
     "Varios" y ahi el boton no estaba, aunque el motor lo declarara activo
     (medido: outline.active con 2 rasters es true y el boton igual no salia).
     Desde la v11.42 "Todo junto" funciona sobre varias imagenes, o sea que es
     justamente la seleccion donde la herramienta sirve. */
  /* Varios (modelo CAD): Organizar + Imagen + Booleanas + Conversion + Tamaño.
     Voltear entra porque con varios objetos apretados el espejo sirve igual
     que con uno. removeBg/editCutout/outline por el motivo de siempre: con
     dos imagenes la cinta cae aca y los botones tenian que estar. */
  multiple: { id: "multiple", label: "Varios",  tools: ["group", "distribute", "align", "ungroup", "measurements", "removeBg", "editCutout", "outline", "flip", "size", "centrar", "solidHole", "boolean", "textToVector", "fusion", "unfusion", "editFusionImage"] }
  /* R25: "fusion" faltaba aca y era LA QUEJA DEL DUEÑO ("fusiones no
     responden"): la UNICA seleccion donde fusion.active===true es imagen+
     vector, y esa mezcla SIEMPRE cae en detectTab() -> "multiple". Sin
     "fusion" en esta lista el hogar Fusión quedaba is-empty en la cinta
     aunque la barra contextual lo mostrara (medido r25u: vis:false con
     imagen+silueta). Qoder lo agrega igual; se adopta. */
  /* R33 · H2: "unfusion" y "editFusionImage" entran por el MISMO motivo
     aplicado a la NUEVA pestana de la imagen fusionada: detectTab() ya no
     la manda a Vector, manda a Varios, y sin estas dos herramientas en la
     lista, al clicar la pestana Varios a mano el filtro de pestana
     esconderia justamente "Quitar Fusion" (el filtro solo actua cuando el
     cliente pide la pestana a mano). */
  /* R23: "boolean" faltaba aunque el comentario de arriba (y
     HOGARES_POR_TAB.multiple en ribbonLayout) ya declaraban Booleanas en
     Varios: el hogar se habilitaba y sus 4 botones quedaban OCULTOS (en la
     pestaña Vector si se veían gris con motivo). Alineado con la maqueta. */
});

/** Contexto que el motor deduce de la seleccion. Es el mismo criterio que
 *  usa el resto de EKKO: especie unica -> su pestana; mezcla -> Varios. */
export function detectTab(selection) {
  const list = (Array.isArray(selection) ? selection : []).filter(Boolean);
  if (!list.length) return "base";
  const s = describeSelection(list);
     if (s.species.has(SPECIES.MIXED)) return "multiple";
  if (s.count > 1 || s.speciesCount > 1) return "multiple";
  const only = [...s.species][0];
  if (only === SPECIES.RASTER) return "image";
      if (only === SPECIES.TEXT) return "text";
     if (only === SPECIES.VECTOR) {
    /* R33 · H2 (reclamo medido en la matriz, fila 17): una FUSION es un
       Group con una imagen adentro, pero speciesOf la reporta VECTOR (ese
       atajo es correcto para las REGLAS de botones: Quitar Fusion, Trazar),
       y el cliente caia en la pestana Vector donde NO estan los controles
       de imagen. En Varios si estan: el hogar IMAGEN (Quitar/Editar Fondo)
       y el hogar FUSION (Quitar Fusion) estan en HOGARES_POR_TAB.multiple.
       Se usa esFusion (el predicado canonico de capabilities, ya calculado
       en describeSelection como s.fusions). La especie NO se toca
       (describeSelection sigue diciendo vector, asi las reglas y el menu
       contextual C1F no se mueven); solo cambia la PESTANA. */
    if (s.count === 1 && s.fusions.length === 1) return "multiple";
    return "vector";
  }
  return "base";
}

/** Pestanas que tienen sentido con esta seleccion. Con una imagen
 *  seleccionada el cliente ve Inicio e Imagen, no Texto ni Vector. */
export function tabsForSelection(selection) {
  const detected = detectTab(selection);
  /* Modelo CAD: Inicio y Edicion SIEMPRE (Edicion es la pestana permanente:
     sus hogares se apagan y encienden solos, pero la pestana nunca falta).
     Despues la que deduce la seleccion y, con varias especies, el resto. */
  const ids = ["base", "edicion"];
  if (detected !== "base") ids.push(detected);
  if (detected === "multiple") ids.push("image", "vector", "text");
  return [...new Set(ids)].filter(id => TABS[id]);
}

/**
 * Nombres legacy visibles para una pestana concreta.
 * - "auto"  -> interseccion completa (comportamiento previo, sin cambios)
 * - "base"  -> solo herramientas universales mas las de su grupo
 * - resto   -> universales + herramientas del grupo, siempre recortadas por
 *               la interseccion real de la seleccion (nunca se ofrece una
 *               herramienta que el objeto seleccionado no soporta)
 */
export function legacyNamesForTab(selection, tabId) {
  const all = legacyNamesFor(selection);
  if (!tabId || tabId === "auto") return all;

  const tab = TABS[tabId];
  if (!tab) return all;

  const enabled = new Set(resolveToolNames(selection));
  const allowedTools = new Set(tab.tools);
  const baseTools = new Set(TABS.base.tools);

  const names = [];
  Object.entries(ENGINE_TO_LEGACY).forEach(([tool, legacy]) => {
    if (!enabled.has(tool)) return;
    if (!allowedTools.has(tool) && !baseTools.has(tool)) return;
    legacy.forEach(name => { if (!names.includes(name)) names.push(name); });
  });

  // Sin seleccion solo se ofrecen las universales, igual que antes.
  if (!names.length && !(Array.isArray(selection) && selection.filter(Boolean).length)) {
    return ["zoom", "rulers", "guides", "measurements"];
  }
  return names;
}

if (typeof window !== "undefined") {
  window.EKKO_CAPABILITIES = {
    SPECIES, ROLE, TOOLS, TABS, describeSelection, resolveToolNames, legacyNamesFor,
    legacyNamesForTab, detectTab, tabsForSelection,
    isToolEnabled, speciesOf, roleOf, esFusion, PROPS
  };
}
