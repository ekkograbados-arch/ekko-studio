import { getPublicOwner } from "./designGeometry.js";
import { buildContourRelations, applyContourRecord } from "./holeSemantics.js";
import { setSemanticKind, VECTOR_KIND } from "./vectorSemantics.js";
/*
 * Conversión de glifos OpenType a geometría Paper.js.
 * Requiere opentype.js cargado como window.opentype.
 */

const fontCache = new Map();
let fontCatalogPromise = null;

/*
 * The editor is normally deployed on Vercel, where /api/fonts supplies the
 * catalogue.  It is also used from a plain static server (and in automated
 * tests), where that endpoint does not exist.  Text-to-path must not silently
 * depend on the API: the repository already contains the fonts, so keep a
 * small deterministic fallback catalogue and use it when the endpoint is
 * unavailable or empty.
 */
const BUILTIN_FONT_CATALOG = [
    { name: "MalvinasSans-Regular", family: "ekko_malvinassans_regular", file: "MalvinasSans-Regular.ttf" },
    { name: "waltographUI", family: "ekko_waltograph_ui", file: "waltographUI.ttf" },
    { name: "waltograph42", family: "ekko_waltograph42", file: "waltograph42.otf" },
    { name: "Vartigo", family: "ekko_vartigo", file: "Vartigo.ttf" },
    { name: "Thesignature", family: "ekko_thesignature", file: "Thesignature.ttf" },
    { name: "Study Night", family: "ekko_study_night", file: "Study Night.otf" },
    { name: "SimpleHandmade", family: "ekko_simplehandmade", file: "SimpleHandmade.ttf" },
    { name: "Romantic Sunrise", family: "ekko_romantic_sunrise", file: "Romantic Sunrise.otf" },
    { name: "Photograph Signature", family: "ekko_photograph_signature", file: "Photograph Signature.ttf" },
    { name: "Papernotes", family: "ekko_papernotes", file: "Papernotes.ttf" },
    { name: "Papernotes Bold", family: "ekko_papernotes_bold", file: "Papernotes Bold.ttf" },
    { name: "Mayonice", family: "ekko_mayonice", file: "Mayonice.ttf" },
    { name: "Love", family: "ekko_love", file: "Love.ttf" },
    { name: "Little", family: "ekko_little", file: "Little.ttf" },
    { name: "Milky Matcha", family: "ekko_milky_matcha", file: "Milky Matcha.otf" },
    { name: "Nostalgic Letter", family: "ekko_nostalgic_letter", file: "Nostalgic Letter.otf" },
    { name: "Farmhouse", family: "ekko_farmhouse", file: "Farmhouse.ttf" },
    { name: "Chocolate", family: "ekko_chocolate", file: "Chocolate.ttf" },
    { name: "bromello", family: "ekko_bromello_regular", file: "bromello-Regular.ttf" }
];

const BUILTIN_FONT_ALIASES = {
    arial: "MalvinasSans-Regular.ttf",
    helvetica: "MalvinasSans-Regular.ttf",
    sans: "MalvinasSans-Regular.ttf",
    sansserif: "MalvinasSans-Regular.ttf",
    systemui: "MalvinasSans-Regular.ttf",
    ekko_malvinassans_regular: "MalvinasSans-Regular.ttf",
    ekko_malvinassans: "MalvinasSans-Regular.ttf",
    waltograph: "waltograph42.otf",
    waltographui: "waltographUI.ttf",
    simplehandmade: "SimpleHandmade.ttf",
    study_night: "Study Night.otf",
    study_person: "Study Person.otf",
    nostalgic: "Nostalgic Letter.otf",
    please_writ: "Please write me a song.ttf"
};

function normalize(value) {
    return String(value || "")
        .toLowerCase()
        .replace(/\.[a-z0-9]+$/i, "")
        .replace(/[^a-z0-9]/g, "");
}

function normalizeFileName(file) {
    const value = String(file || "").replace(/^\/+/, "");
    return value.includes("/") ? value.slice(value.lastIndexOf("/") + 1) : value;
}

function localFontCatalog() {
    return BUILTIN_FONT_CATALOG.map(font => ({
        ...font,
        file: normalizeFileName(font.file)
    }));
}

async function getFontCatalog() {
    if (!fontCatalogPromise) {
        fontCatalogPromise = fetch("/api/fonts")
            .then(response => response.ok ? response.json() : [])
            .then(catalog => Array.isArray(catalog) && catalog.length ? catalog : localFontCatalog())
            .catch(() => localFontCatalog());
    }
    return fontCatalogPromise;
}

export function getBuiltinFontCatalog() {
    return localFontCatalog();
}

async function resolveFontFile(fontFamily) {
    const catalog = await getFontCatalog();
    const wanted = normalize(fontFamily);
    const matches = catalog.filter(font =>
        normalize(font.family) === wanted || normalize(font.name) === wanted
    );
    const match = matches.find(font => /\.(ttf|otf|woff)$/i.test(font.file));
    if (match?.file) return normalizeFileName(match.file);

    // A CSS family may be an alias rather than the family returned by the API.
    // Resolve aliases before giving up so a project can still be vectorized
    // offline and with a previously selected font.
    const alias = BUILTIN_FONT_ALIASES[wanted];
    if (alias) return alias;

    // The default font used by the editor is deliberately deterministic.
    if (!fontFamily || ["arial", "helvetica", "sans-serif", "sansserif"].includes(wanted)) {
        return "MalvinasSans-Regular.ttf";
    }

    throw new Error(`Fuente seleccionada sin formato vectorial compatible: ${fontFamily}`);
}

async function loadFont(fontFamily) {
    if (!window.opentype?.parse) {
        throw new Error("OpenType parse no está cargado");
    }
    const file = await resolveFontFile(fontFamily);
    const url = `/ASSETS/fonts/${encodeURIComponent(file)}`;
    let entry = fontCache.get(url);

    if (!entry) {
        const meta = {
            requestedFamily: fontFamily,
            resolvedFile: file,
            requestedUrl: url,
            httpStatus: null,
            parse: "pending"
        };
        const promise = fetch(url)
            .then(response => {
                meta.httpStatus = response.status;
                if (!response.ok) throw new Error(`Fuente no disponible: ${response.status}`);
                return response.arrayBuffer();
            })
            .then(buffer => {
                const parsed = window.opentype.parse(buffer);
                meta.parse = "success";
                return parsed;
            })
            .catch(error => {
                meta.parse = "error";
                meta.error = String(error?.message || error);
                throw error;
            });
        entry = { promise, meta };
        fontCache.set(url, entry);
    }

    try {
        const font = await entry.promise;
        window._ekkoFontResolution = {
            ...entry.meta,
            requestedFamily: fontFamily,
            resolvedFile: file,
            requestedUrl: url,
            httpStatus: entry.meta.httpStatus ?? 200,
            parse: "success"
        };
        return font;
    } catch (error) {
        window._ekkoFontResolution = {
            ...entry.meta,
            requestedFamily: fontFamily,
            resolvedFile: file,
            requestedUrl: url,
            parse: "error",
            error: String(error?.message || error)
        };
        throw error;
    }
}

function addContour(path, command, offsetX, baselineY) {
    switch (command.type) {
        case "M":
            path.moveTo(new paper.Point(offsetX + command.x, baselineY + command.y));
            break;
        case "L":
            path.lineTo(new paper.Point(offsetX + command.x, baselineY + command.y));
            break;
        case "C":
            path.cubicCurveTo(
                new paper.Point(offsetX + command.x1, baselineY + command.y1),
                new paper.Point(offsetX + command.x2, baselineY + command.y2),
                new paper.Point(offsetX + command.x, baselineY + command.y)
            );
            break;
        case "Q":
            path.quadraticCurveTo(
                new paper.Point(offsetX + command.x1, baselineY + command.y1),
                new paper.Point(offsetX + command.x, baselineY + command.y)
            );
            break;
        case "Z":
            path.closePath();
            break;
    }
}

export async function textToCompoundPath(textItem) {
    if (!textItem || !window.paper) return null;
    const content = String(textItem.content || "");
    if (!content) return null;

    const font = await loadFont(textItem.fontFamily);
    const size = Number(textItem.fontSize) || 42;
    const glyphPath = font.getPath(content, 0, 0, size, { kerning: true });
    const advance = font.getAdvanceWidth(content, size, { kerning: true });
    const justification = textItem.justification || "left";
    // Generar la geometría en el sistema local del PointText. La versión anterior
    // mezclaba bounds globales con point local y luego insertaba el resultado en
    // un clipGroup transformado, provocando el doble escalado al vectorizar.
    const anchor = textItem.point.clone ? textItem.point.clone() : new paper.Point(textItem.point.x, textItem.point.y);
    let offsetX = anchor.x;
    if (justification === "center") offsetX = anchor.x - advance / 2;
    if (justification === "right") offsetX = anchor.x - advance;
    const baselineY = anchor.y;

    const contours = [];
    let current = null;
    (glyphPath.commands || []).forEach(command => {
        if (command.type === "M") {
            current = new paper.Path({ insert: false });
            current.__ekkoClosed = false;
            contours.push(current);
        }
        if (current) {
            addContour(current, command, offsetX, baselineY);
            if (command.type === "Z") current.__ekkoClosed = true;
        }
    });

    // Un contorno de glifo es SIEMPRE un lazo cerrado. Muchas fuentes no
    // emiten el comando Z final, y Paper entonces lo trata como trazo
    // abierto: la letra se dibuja solo como contorno, sin relleno, y al
    // descomponer el texto el motor la clasifica como linea de corte en vez
    // de solido o hueco real.
    contours.forEach(path => {
        if (path.__ekkoClosed) return;
        if (path.segments.length > 1) {
            try { path.closePath(); } catch (_) {}
        }
    });

    const usable = contours.filter(path => path.segments.length > 1);
    if (!usable.length) return null;

    /* R34 (ESTILOS SOBRE TEXTO CONVERTIDO): el catalogo trae UN solo archivo
       por familia (sin variantes Bold/Italic), asi que opentype devolvia
       SIEMPRE el Regular: "negrita" y "cursiva" sobre texto curvado o
       vectorizado no cambiaban ni el ancho ni el dibujo (medido en runtime:
       los 9 glifos de "HOLA MUNDO" conservaban los mismos anchos de
       normal -> bold, 289px -> 289px). Se sintetizan aqui, igual que el
       navegador lo hace con ctx.font cuando pide una variante que no existe. */
    const peso = String(textItem.fontWeight || "normal").toLowerCase();
    const estilo = String(textItem.fontStyle || "normal").toLowerCase();
    const esCursiva = estilo === "italic" || estilo === "oblique";
    const esNegrita = peso === "bold" || (Number.isFinite(Number(peso)) && Number(peso) >= 600);

    /* CURSIVA SINTETICA = oblicua: se inclina el contorno 12° alrededor de
       la linea base, igual que la falsa cursiva del navegador para fuentes
       sin archivo italic. x' = x + (baseline - y)·tan(12°): por encima de la
       linea base (y menor) el punto se corre a la DERECHA. */
    if (esCursiva) {
        const k = Math.tan(12 * Math.PI / 180);
        const skew = new paper.Matrix(1, 0, -k, 1, k * baselineY, 0);
        usable.forEach(p => { try { p.transform(skew); } catch (_) {} });
    }

    const compound = montarCompoundGlifo(usable, textItem.fillColor);
    if (!compound || !esNegrita) return compound;

    /* NEGRITA SINTETICA = engrosado booleano: la union del glifo con 8
       traslaciones (4 cardinales + 4 diagonales) lo engrosa a cada lado con
       relleno REAL —geometria solida para grabado, corte y export—, no un
       stroke de vista previa. La booleana opera sobre la REGION: la masa
       crece hacia afuera y los huecos (la O) se achican solos. Si la
       booleana falla se conserva el glifo Regular en vez de romper la
       conversion. */
    const engrosado = engrosarCompound(compound, emboldenDelta(size));
    return engrosado || compound;
}

/* Grosor POR LADO de la negrita sintetica, en unidades de lienzo: ~1.9% del
   cuerpo (a 54px = ~1px por lado, +2px de asta, cercano a la diferencia
   Real->Bold). Unico origen del numero: applyTextCurveRun ensancha el
   avance de cada letra con el mismo valor para que las letras bold no
   terminen pegadas o cruzadas. */
export function emboldenDelta(size) {
    return Math.max(0.3, (Number(size) || 42) * 0.019);
}

/* Monta el CompoundPath final con el contrato de topologia de la app:
   huecos detectados por buildContourRelations, registros contourIndex/isHole
   en data, solidos primero, evenodd. Se usa DOS veces: con los contornos
   recien extraidos de opentype, y con los contornos NUEvos que devuelve la
   booleana de negrita (que llega sin metadata semantica). */
function montarCompoundGlifo(paths, fillColorFuente) {
    const { nodes } = buildContourRelations(paths, { fillRule: "evenodd" });
    const recordPorPath = new Map();
    nodes.forEach(node => {
        const record = {
            ...node.contourRecord,
            contourIndex: node.index,
            contourDepth: node.depth,
            isHole: node.isHole,
            originalIsHole: node.isHole,
            fillRule: "evenodd"
        };
        applyContourRecord(node.path, record);
        setSemanticKind(node.path, node.isHole ? VECTOR_KIND.HOLE : VECTOR_KIND.SOLID);
        node.path.data = { ...(node.path.data || {}),
            contourIndex: node.index,
            contourDepth: node.depth,
            contourRole: node.isHole ? "hole" : "outer",
            originalIsHole: node.isHole,
            fillRule: "evenodd", source: "text-vector" };
        recordPorPath.set(node.path, record);
    });
    /* P2.7 (r25p): LOS HUECOS ORIGINALES VAN AL FINAL (ARRIBA).
       Muchas fuentes listan el contador ANTES del contorno exterior. El
       relleno evenodd no cambia con el orden, pero al descomponer o al
       alternar Solidos<->Huecos ese orden invertido dejaba la masa solida
       por ENCIMA de su calado y el cliente creia que el hueco habia
       desaparecido. Se reordena de forma ESTABLE: solidos primero (mismo
       orden relativo) y huecos despues (mismo orden relativo), y se
       renumera contourIndex para que el registro data.contours siga
       apuntando a la posicion real dentro del CompoundPath. */
    const solidosOrden = [];
    const huecosOrden = [];
    paths.forEach(path => {
        const record = recordPorPath.get(path);
        if (record?.originalIsHole === true) huecosOrden.push(path);
        else solidosOrden.push(path);
    });
    const contornosOrdenados = [...solidosOrden, ...huecosOrden];
    const compound = new paper.CompoundPath({ insert: false, children: contornosOrdenados });
    compound.fillRule = "evenodd";
    compound.fillColor = fillColorFuente ? fillColorFuente.clone() :
        new paper.Color("black");
    // The contour coordinates are in one explicit parent-local space. The
    // owner matrix is applied by the caller exactly once, never baked here.
    compound.applyMatrix = false;
    compound.matrix = new paper.Matrix();

    const contourMeta = contornosOrdenados.map((path, index) => {
        const record = { ...(recordPorPath.get(path) || {}), contourIndex: index };
        path.data = { ...(path.data || {}), contourIndex: index };
        return record;
    });
    compound.data = { ...(compound.data || {}), source: "text-vector", fillRule: "evenodd",
        originalFillRule: "evenodd", contours: contourMeta,
        hasInternalHoles: contourMeta.some(c => c.originalIsHole) };
    return compound;
}

/* Union booleana que engrosa la REGION del glifo: crece hacia afuera y los
   huecos se achican solos (la booleana trabaja sobre el area rellena, no
   sobre los contornos sueltos, por eso la O no se convierte en una dona
   sellada). Devuelve null si la booleana falla: el llamador conserva el
   glifo Regular en vez de romper la conversion entera. */
function engrosarCompound(compound, d) {
    try {
        /* R34: unite() IGNORA la matriz de un CompoundPath con applyMatrix=false
           (verificado en runtime: la copia trasladada via matriz aterriza sobre
           el original y la union no crece — 'H'/'l' quedaban intactos mientras
           la 'o' crecia por casualidad del caso de 2 contornos). La solucion es
           hornear la matriz de cada operand ANTES de unir: applyMatrix=true
           vuelca la matriz al contenido y la traslacion queda en los segmentos. */
        const hornear = item => {
            if (item && !item.applyMatrix) item.applyMatrix = true;
            return item;
        };
        let acc = hornear(compound.clone({ insert: false }));
        const dirs = [[d, 0], [-d, 0], [0, d], [0, -d], [d, d], [d, -d], [-d, d], [-d, -d]];
        for (const [dx, dy] of dirs) {
            const copia = hornear(compound.clone({ insert: false }));
            copia.translate(new paper.Point(dx, dy));
            acc = acc.unite(copia, { insert: false });
            if (!acc) return null;
            /* El resultado de la booleana tambien puede venir con matriz sin
               hornear: se hornea YA para que los hijos extraidos despues esten
               en coordenadas de mundo (montarCompoundGlifo los monta tal cual). */
            hornear(acc);
        }
        if (!acc) return null;
        const hijos = acc.className === "CompoundPath" ? acc.children.slice() : [acc];
        if (!hijos.length) return null;
        /* La booleana devuelve contornos SIN la metadata semantica
           (contourIndex/isHole/registros): se vuelve a montar con el mismo
           contrato que el glifo original (huecos re-detectados por
           topologia, solidos primero, evenodd). */
        return montarCompoundGlifo(hijos, compound.fillColor);
    } catch (_) {
        return null;
    }
}

if (typeof window !== "undefined") {
    window.EKKO_FONT_TO_PATH = { textToCompoundPath, resolveFontFile, getBuiltinFontCatalog, loadFont };
}

/* loadFont se expone para el reparto de glifos sobre el arco: medir el avance
   REAL de cada letra es lo que hace que salgan bien espacuradas en vez de
   estimadas con largo * 0.6. La fuente ya estaba cacheada y parseada; solo se
   publica. */
export { loadFont };
