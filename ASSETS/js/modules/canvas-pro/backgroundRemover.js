/* =========================================================================
   EKKO STUDIO — Quitar Fondo con IA (local, en el navegador)
   -------------------------------------------------------------------------
   Nada sale del equipo: el modelo y la imagen se procesan en el navegador.

   Modelo: u2net_human_seg (168 MB, Apache-2.0) entrenado en SILUETAS DE
   PERSONAS. Se descarga una vez y queda en cache (IndexedDB) para siempre.
   Respaldo automatico: MODNet (6,3 MB) y despues el modelo estandar, por si el
   de silueta humana no esta desplegado o la descarga falla.

   El recorte es geometría real: la imagen conserva su transformación
   exacta y la máscara se aplica como canal alfa, nunca como un color.
   ========================================================================= */

import * as FONDO from './fondoStore.js';

(function (EKKO, undefined) {
    'use strict';

    /**
     * Aviso al cliente.
     *
     * Antes se llamaba `notice(...)` a pelo, esperando que existiera un global
     * con ese nombre. No existe: el modulo de avisos se publica como
     * `window.ekkoNotice` y `window.EKKO_NOTICE.notice`. Al no haber tal global,
     * cualquier rama que llegara a un aviso tiraba `ReferenceError: notice is
     * not defined` y el resto de esa accion no se ejecutaba. MEDIDO en el modo
     * Asistido: tocar una zona que no correspondia rompia el toque entero.
     */
    function avisar(mensaje, opciones) {
        const fn = (typeof window !== 'undefined')
            && (window.ekkoNotice || (window.EKKO_NOTICE && window.EKKO_NOTICE.notice));
        if (typeof fn !== 'function') {
            try { console.info('[EKKO RECORTE]', mensaje); } catch (_) {}
            return false;
        }
        // El mismo aviso no se repite en cadena. MEDIDO: en modo Asistido, con
        // "Borrar" activo y el cursor sobre el fondo, el cliente recibia cuatro
        // avisos iguales apilados y eso tapa el lienzo. Uno alcanza: el motivo
        // ya quedo dicho.
        const ahora = Date.now();
        if (avisar._ultimo === mensaje && (ahora - avisar._cuando) < 2500) return false;
        avisar._ultimo = mensaje;
        avisar._cuando = ahora;
        try { fn(mensaje, opciones || {}); return true; }
        catch (_) { return false; }
    }

    // Carpeta de ESTE modulo resuelta desde su propia URL. Antes el worker se
    // pedia como '/ASSETS/...' desde la raiz del dominio: correcto en Vercel,
    // pero rompia (404 y "Fallo en el worker de IA") en cualquier montaje que
    // no este en la raiz. Resolverlo asi no cambia nada en produccion y quita
    // ese modo de falla de una vez.
    const CARPETA_MODULO = (() => {
        try { return new URL('.', import.meta.url).href; }
        catch (_) { return '/ASSETS/js/modules/canvas-pro/'; }
    })();

    const CFG = {
        WORKER: CARPETA_MODULO + 'backgroundWorker.js',
        ORT: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.19.2/dist/ort.min.js',
        // El motor se baja de un CDN publico. Si ese CDN no responde (bloqueo
        // de red, extension, corte momentaneo) el recorte no puede caerse: se
        // prueba el siguiente antes de dar error.
        ORT_RESPALDO: ['https://unpkg.com/onnxruntime-web@1.19.2/dist/ort.min.js'],

        // Modelo usado: SILUETA HUMANA (u2net_human_seg).
        //
        // MEDIDO con la foto de referencia del cliente: es el unico que quita
        // el suelo y las sombras entre las piernas. MODNet, que es retrato,
        // deja esa zona como sujeto (alfa 1,0) y de ahi venia el "deja partes
        // del suelo" del reporte.
        //
        // Pesa 168 MB y se descarga UNA vez (queda en IndexedDB). El worker
        // tiene su propia cadena de respaldo: si este no esta desplegado o
        // falla, baja solo a MODNet (6,3 MB) y despues al estandar, sin que el
        // cliente vea ningun error.
        MODELO_CLAVE: 'humano',

        // --- Guardia de cobertura -------------------------------------------
        // Cuanta parte de la foto deja el recorte. Si deja casi toda, el modelo
        // NO encontro el fondo: es el "sigue sin quitar bien" que ve el cliente.
        //
        // MEDIDO en las 10 fotos que el cliente dejo como referencia, con los
        // dos modelos ya desplegados, al umbral 0,5 y dentro del rectangulo que
        // ocupa la foto en la entrada (el marco de relleno no cuenta):
        //
        //   foto   humano   silueta
        //   #1      17,7     18,2      dos perros echados
        //   #3      69,2     61,1      cara de perro       (persona/animal cerca)
        //   #4      58,1     53,6      gato de cerca
        //   #5      25,1     24,2      perro sentado
        //   #6      25,5     26,2      gato negro sentado
        //   #8      69,1     66,2      retrato de hombre
        //   #10     49,7     24,5      gato EN CAJA  -> humano es el correcto
        //   #11     54,1     51,0      dos ninas
        //   #12     27,7     26,8      mujer con dos ninas
        //   #13     94,5     19,3      gatito  -> humano se lleva el sillon
        //
        // Un solo caso pasa del 80 %: el #13. Y es el unico en el que el
        // siguiente modelo recorta MUCHO menos (19,3 contra 94,5). En todos los
        // demas la diferencia entre modelos es de 1 a 8 puntos, o sea que la
        // guardia no se mueve y no puede romper un retrato lleno (#3 y #8 quedan
        // en 69 %, todavia por debajo del limite).
        //
        // El limite alto solo dispara la prueba; el cambio se acepta si el
        // candidato recorta menos de COBERTURA_CAMBIO veces lo que dio el
        // principal. Con eso una foto legitima donde el sujeto llena el cuadro
        // (94 % real) no se cambia a un modelo que de 90 %.
        COBERTURA_MAX: 0.80,
        COBERTURA_CAMBIO: 0.70,
        // Orden en que se prueba cuando el principal no quito el fondo. 'silueta'
        // es u2net general: ya esta desplegado (/modelos/silueta.onnx) y pide el
        // mismo cuadrado de 320, asi que la entrada se reusa tal cual.
        CANDIDATOS_COBERTURA: ['silueta'],

        MAX_LADO: 2600,        // techo de trabajo: memoria y tiempo razonables

        // Lado CORTO de la entrada del modelo.
        //
        // MEDIDO: la version anterior de este comentario decia que MODNet tenia
        // la entrada fija en 320 y que cualquier otro tamaño fallaba. Es falso.
        // Probado contra modnet.onnx: 384x1024, 512x768, 640x640 y 288x512
        // devuelven una alfa del MISMO tamaño que la entrada. Solo hay que
        // respetar que los lados sean multiplos de 32 (con 512x900 el grafo
        // falla en un Concat).
        //
        // Por eso la foto ya NO se mete en un cuadrado con marco: se pasa con
        // su aspecto real y este valor es el lado corto. En una foto vertical
        // de 900x1600 eso da 512 de ancho real (antes 288 tras el marco), o
        // sea 1,8 veces mas detalle en el borde con el mismo modelo.
        LADO_ENTRADA: 512,

        // Tope del lado LARGO de la entrada. Evita que una foto muy alargada
        // (un banner, una tira) dispare el tiempo: el detalle extra no se ve
        // pero la factura de CPU si. Debe ser multiplo de 32.
        LADO_MAX: 896,

        // Encuadre de la entrada: cuadrado (lo que espera MODNet) o aspecto
        // real de la foto. Ver `encuadre()` para las dos medidas.
        ENTRADA_CUADRADA: true,

        // --- Perfil del recorte (lo que manipulan los sliders) ---
        // BORDE sigue el criterio de siempre: mas valor = conserva mas sujeto.
        // SUAVIZADO ya NO es el desenfoque de la mascara (0-2 px, que no hacia
        // nada visible): desde la fase F2 es el AEROGRAFO HACIA AFUERA.
        //
        //   0   = corte duro pegado a la silueta, SIN escalon (el nucleo lo deja
        //         limpio `contornoLimpio`) y SIN difusion.
        //   100 = difusion fuerte hacia afuera, radio = SUAV_MAX (5%) del lado
        //         menor de la foto. Eligio el cliente mirando la lamina
        //         comparativa (5% gano sobre 1-2-3%).
        //
        // El interior queda 100% opaco SIEMPRE y el color del anillo difuso es
        // el de los pixeles ORIGINALES de la foto (la "combinación con el
        // fondo que se quito" la trae la propia foto: el RGB nunca se
        // remuestrea). El radio se aplica al final, sobre el alfa natural: el
        // refilado inicial no puede anularlo.
        //
        // 0.20 sigue siendo el valor de arranque: con la medida nueva es una
        // difusion suave de ~1% del lado menor, solo estetica.
        BORDE: 0.5,
        SUAVIZADO: 0.2,

        // Radio MAXIMO del aerografo como fraccion del lado MENOR de la foto.
        SUAV_MAX: 0.05,

        // DEFECTO: en el borde de un recorte neuronal hay 1-2 px donde el
        // pixel de la foto es una MEZCLA REAL de sujeto y fondo (eso hace la
        // optica de la camara, no el modelo). Si ese pixel se guarda con su
        // color y alfa suave, la mezcla se ve DOS veces: una en el pixel y
        // otra al composicionar sobre el fondo nuevo. Resultado: halo gris
        // alrededor del sujeto al cambiar de fondo y, para el grabado, una
        // mordida sucia en el contorno de la pieza.
        //
        // `refinarBorde` NO lo resuelve: ese paso solo baja el ALFA, nunca
        // toca el color.
        //
        // COMO SE RESUELVE: el color del pixel contaminado se REMPLAZA por el
        // del nucleo opaco mas cercano (propagacion de 1 px por pasada), que
        // es lo que hacen los editores profesionales con el matiz del fondo.
        //
        // POR QUE NO LA FORMULA DE DEZMEZCLA: la primera version intentaba
        //     C = a*F + (1-a)*B   ->   F = (C - (1-a)*B) / a
        // MEDIDO en el banco de 13 fotos (`sondaDesmecla`): en la franja de
        // borde el factor t = (C-B)/(F-B) queda CASI CONSTANTE (0,38-0,43 en
        // el caso 1; 0,64-0,73 en el 2; 0,11-0,17 en el 4) mientras la alfa
        // real va de 0,16 a 0,83. O sea que la alfa del recorte (antialias +
        // aerografo) NO representa la mezcla optica de ese pixel: dividir por
        // esa alfa sobre-corrige. El banco lo confirmo: la contaminacion
        // global bajo (0,1984 -> 0,1776) pero el salto local del halo subio
        // 15,51 -> 25,57. Con propagacion el salto baja por construccion,
        // porque el pixel contaminado pasa a tener el color de un vecino que
        // NUNCA estuvo mezclado.
        //
        // 1 = al maximo, que es el valor por DEFECTO medido en el banco de 13
        // fotos: el halo baja de 15,51 a 13,33 (salto de luminancia del borde
        // contra su propio nucleo), la silueta queda byte a byte igual (alfa
        // identica en los 13 casos) y solo se toca el 0,81% de los pixeles, con
        // un corrimiento medio de 11/441. Con 0 el color queda tal como esta en
        // la foto -la unica conducta hasta v11.34.
        DEFRINGE: 1,
        // Alfa minima (0-255) de la franja corregida. Abajo de eso el pixel es
        // casi todo fondo: su color casi no se ve y propagarlo no aporta nada.
        DEFRINGE_DESDE: 38,
        // Alfa (0-255) a partir de la cual el pixel ya es NUCLEO: su color es
        // el del sujeto, sin mezcla, y es la fuente que se propaga. 200 = 78%,
        // donde el pixel de la foto todavia tiene un 22% de fondo pero el
        // error es chico comparado con el halo que se quiere sacar.
        DEFRINGE_HASTA: 200,
        // Profundidad maxima de la propagacion, en pixeles. Cada pasada avanza
        // un anillo de 1 px desde el nucleo. 12 cubre de sobra el antialias del
        // modelo y un Suavizar moderado; mas alla, el pixel esta tan transparente
        // que su color no se ve.
        DEFRINGE_PASADAS: 12,
        // Cuanto menos corrige un pixel cuanto mas lejos esta del nucleo. Con
        // 0.75 la correccion vale 1, 0.75, 0.56, 0.42, 0.32...: el filete de
        // mezcla (1-3 px) se saca entero y una transicion de 8 px o mas -que
        // casi siempre es desenfoque real de la camara, no halo- queda casi
        // como esta. MEDIDO en `cropsBorde`: con decaimiento 1 el caso 2 se
        // volvia una mancha plana con escalones.
        DEFRINGE_DECAY: 0.75,

        // PERFIL: si se aplica la curva de BORDE/SUAVIZADO sobre el alfa del
        // modelo. MEDIDO: con la curva activa el alfa queda casi binaria
        // (39% en 0 y 55% en 1), o sea que el matiz suave del pelo -que el
        // modelo SI entrega- se convierte en un recorte de tijera. Es
        // justamente lo que el cliente describe como "grotesco".
        PERFIL: false,

        // SOLIDIFICAR: pone el INTERIOR del sujeto en alfa 1 sin tocar la
        // franja del borde. MEDIDO: sin esto el cuerpo queda a 0,7-0,9 y se ve
        // traslucido; con la curva de antes se arreglaba el cuerpo pero se
        // comia el pelo. Esto arregla las dos cosas a la vez.
        SOLIDIFICAR: true,
        SOLIDIFICAR_RADIO: 2,      // px de MASCARA (~6 px de foto en 1600)

        // GEO: expansion geodesica de la mascara (v11.28).
        //
        // DEFECTO medido con la foto del cliente (gato negro dentro de una caja
        // de carton con corbata): u2net_human_seg ve las TAPAS DE LA CAJA con
        // alfa suave (0,35 la tapa derecha, 0,18 la central) pero el recorte
        // binario en 0,5 las borra: quedan como "partes transparentes que
        // evidentemente son parte de la silueta" (57.072 px de silueta
        // perdida, las dos islas mas grandes son tapas de 292x377 y 112x173).
        //
        // El arreglo NO baja el umbral global: la misma foto tiene la
        // ZAPATILLA del pie con alfa 0,72 que hay que dejar fuera, y un
        // umbral bajo para las tapas la incluiria.
        //
        // Lo que hace: toma la isla mas grande de la mascara FUERTE (alfa >=
        // GEO_NUCLEO, seguro sujeto) y le SUYME toda isla de la mascara de
        // alfa >= GEO_UMBRAL que la TOQUE (que se alcanza sin saltar huecos):
        // las tapas tocan al cuerpo de la caja por el pliegue, la zapatilla
        // queda separada por la franja del modelo. Es el mismo criterio
        // geodesico del Asistido ("todo lo coherente con el toque sin cruzar
        // un borde real"), pero la coherencia la da el alfa del modelo.
        //
        // MEDIDO en la sonda (alfa crudo, isla de pulse que toca el nucleo):
        //   T=0.12: FALTAN 57k -> 16k  (las dos tapas completas)
        //   T=0.20: FALTAN 57k -> 18k
        //   T=0.30: FALTAN 57k -> 24k  (la tapa central queda a medias)
        GEO: true,
        GEO_NUCLEO: 0.6,
        GEO_UMBRAL: 0.2,
        // Radio de la APERTURA MORFOLOGICA que limpiaba lo AGREGADO por la
        // geodesia (v11.29). Erosionar y re-dilatar ese conjunto con este
        // radio borra los fragmentos delgados (pliegues y lineas de sombra
        // que quedaban pintados como garabatos negros finos, "puntitos que
        // no estan en la foto", reportado 2026-10-23) y deja intactas las
        // islas anchas: con radio 2 sobrevive todo lo que tenga 5 px de
        // mascara o mas de grosor, y las tapas miden 30-80 px.
        GEO_GROSOR: 2,

        // FILO: ancho de la franja de transicion, en unidades de alfa (0..1),
        // que se aplica al FINAL del recorte.
        //
        // MEDIDO con la foto de referencia: el modelo entrega una franja
        // blanda de ~31 px a 900x1600 y de ~60 px a 3200 px, porque la mascara
        // de 320 se estira con la foto. Esa franja es el "borron" que el
        // cliente ve alrededor del sujeto: no es pelo, es neblina.
        //
        // Aqui se vuelve a decidir el borde con un smoothstep estrecho: el
        // sujeto queda opaco, el fondo transparente y la transicion mide
        // 2-4 px REALES sin importar el tamano de la foto. No inventa detalle
        // (el modelo no lo tiene), pero deja de inventar niebla.
        FILO: 0.08,

        // AFINADO: segunda pasada que solo pica el ultimo pixel del borde para
        // quitar el halo oscuro. Antes se llamaba igual y se confundian: el pelo
        // NO lo arregla el afilado, porque el pelo ya no esta en los datos que
        // el modelo entrego. Se deja en 0, que es lo medido.
        AFINADO: 0,

        // Refinado fino del halo. Se mantiene aparte porque corrige un
        // defecto concreto (borde oscuro) y no es un control de estilo.
        BORDE_CONTRASTE: 0.06,
        BORDE_SUAVIZADO: 0.35,

        // REFINAR_BORDE: pasa la alfa por un filtro guiado que usa la foto como
        // guia, para que la franja de transicion siga el borde REAL de la
        // imagen en vez de una interpolacion recta de la mascara de 512.
        //
        // MEDIDO con la foto de referencia, de punta a punta en la app
        // (IoU NO cambia: 96,4% en todas las filas; lo que se arregla es la
        // calidad del borde, no la forma del recorte):
        //
        //   sin refinar ..... transicion  2,2 px | salto 255 | 3.224 escalones
        //   r=2  eps=0,0004  transicion  8,6 px | salto 158 |    98 escalones
        //   r=4  eps=0,0004  transicion 10,4 px | salto 163 |    87 escalones
        //   r=8  eps=0,0004  transicion 12,7 px | salto 175 |   119 escalones
        //   r=4  eps=0,001   transicion 11,7 px | salto 161 |    66 escalones  <--
        //   r=4  eps=0,01    transicion 17,6 px | salto 124 |     2 escalones
        //
        // Se eligio r=4 / eps=0,001: deja el 2% de los escalones (98% menos
        // serrucho) con una transicion de 11,7 px, que es lo que se ve como
        // borde limpio. Con eps=0,01 el salteo desaparece del todo, pero una
        // transicion de 17,6 px deja el pelo difuminado, que es peor.
        //
        // RADIO y EPS son los dos parametros del filtro. El radio decide sobre
        // que escala se promedia; el eps decide cuanto se respeta el borde real
        // frente a la suavizacion (mas eps = mas suave y menos detalle).
        REFINAR_BORDE: 1,
        REFINAR_RADIO: 4,
        REFINAR_EPS: 0.001
    };

    const ESTADO = {
        worker: null,
        listo: false,
        cargando: false,
        progreso: 0,
        fase: '',
        imagenOriginal: null,
        imagenProcesada: null,
        // La salida cruda del modelo. Guardarla es lo que hace la edicion no
        // destructiva: reajustar el borde o retoquear despues solo recompone
        // esta mascara, sin volver a pasar por la red neuronal.
        mascara: null,        // Float32Array de alfa. 320x320 del modelo o la de trabajo ya final
        mascaraAncho: 0,
        mascaraAlto: 0,
        // `true` cuando `mascara` YA es la alfa final a resolucion de trabajo:
        // paso por solidificado, perfil y filtro guiado una sola vez. Mientras
        // este en true, recomponer NO vuelve a erosionar ni a filtrar toda la
        // mascara, porque eso cambiaba el contorno entero con cada trazo (ver
        // `mascaraATrabajo`).
        mascaraFinal: false,
        // Alfa CRUDA del modelo, en 8 bits, tal como salio de la red antes de
        // cualquier post-proceso. Es la "receta" del recorte: con ella y la
        // foto original se puede reconstruir la edicion entera despues de
        // recargar (ver `sesionReconstruir`), y es lo unico que permite volver
        // al recorte de la IA despues de retocar a mano.
        //
        // Se guarda en 8 bits y no en Float32 a proposito: la grilla llega a
        // 896x512, que son 1,8 MB por foto en coma flotante y 458 KB en un
        // canal. La perdida de precision es invisible (1/255 de alfa).
        baseCruda: null,
        baseAncho: 0,
        baseAlto: 0,
        // Caja de la foto DENTRO de la entrada del modelo, tal como se uso al
        // recortar. `caja` cambia a marco completo cuando la mascara pasa a
        // resolucion de trabajo; esta se conserva para poder RECALCULAR el
        // perfil (Borde/Suavizar) sobre la mascara cruda despues de Editar
        // Fondo. Sin ella, mover Borde no tenia ningun efecto (v11.44).
        cajaBase: null,
        // Firma de los parametros con los que se genero la mascara final.
        // Si el cliente mueve Borde/Suavizar, la firma cambia y hay que
        // reprocesar desde `baseCruda` antes de recomponer.
        perfilAplicado: '',
        // Sello de la foto en curso. Cada `quitarFondo` lo incrementa y las
        // claves de las caches del retoque (rejilla de color, capas) lo
        // incluyen: su clave era solo el TAMANO de la mascara y con dos fotos
        // que miden igual la segunda reutilizaba los colores de la primera
        // (region borrada de 143.918 px donde no era, reportado 2026-10-24).
        tokenImagen: 0,
        // Clave de la SESION de edicion en curso (v11.31). Cada foto procesada
        // guarda su propio paquete de estado y esta clave dice cual esta
        // cargado: "Editar fondo" edita la foto SELECCIONADA, no la ultima
        // procesada (reporte 2026-10-24: procesa dos fotos, pulsa Editar
        // fondo sobre la primera y la ventana abria la segunda).
        claveSesion: null,
        // Alfa final de la IA a resolucion de trabajo. Se guarda al recortar
        // para que, al reabrir el retoque, Deshacer siga teniendo el estado 0
        // sin volver a correr el post-proceso.
        alfaIA: null,
        lienzoTrabajo: null,  // { aw, ah }
        ultimoError: null,
        oyentes: new Set()
    };

    // ----------------------------------------------------------------------
    // Progreso para la interfaz
    // ----------------------------------------------------------------------
    function informar(fase, carga, total, detalle) {
        ESTADO.fase = fase;
        ESTADO.progreso = total > 0 ? Math.min(1, carga / total) : 0;
        ESTADO.oyentes.forEach(fn => {
            try { fn({ fase, carga, total, progreso: ESTADO.progreso, detalle }); } catch (_) {}
        });
    }

    function alProgresar(fn) {
        ESTADO.oyentes.add(fn);
        return () => ESTADO.oyentes.delete(fn);
    }

    // ----------------------------------------------------------------------
    // ONNX Runtime: se carga bajo demanda (pesa ~2 MB si no se usa)
    // ----------------------------------------------------------------------
    let ortPromesa = null;
    function cargarOrt() {
        if (window.ort) return Promise.resolve(window.ort);
        if (ortPromesa) return ortPromesa;
        const fuentes = [CFG.ORT].concat(CFG.ORT_RESPALDO || []);
        ortPromesa = (async () => {
            let ultimo = null;
            for (const src of fuentes) {
                try {
                    await inyectarScript(src);
                    if (window.ort) return window.ort;
                    ultimo = new Error('ONNX Runtime no cargó');
                } catch (e) { ultimo = e; }
            }
            throw ultimo || new Error('No hay conexión para descargar el motor');
        })().catch(err => { ortPromesa = null; throw err; });
        return ortPromesa;
    }

    function inyectarScript(src) {
        return new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = src;
            s.async = true;
            s.onload = () => resolve();
            s.onerror = () => reject(new Error('No hay conexión para descargar el motor'));
            document.head.appendChild(s);
        });
    }

    // ----------------------------------------------------------------------
    // Worker
    // ----------------------------------------------------------------------
    /*
     * Un worker de IA puede morir por muchos motivos ajenos al codigo: se
     * queda sin memoria en una foto grande, el navegador lo mata al pasar la
     * pestaña a segundo plano, o no puede cargar el motor desde el CDN.
     *
     * MEDIDO (2026-10-30, reproduce el reporte "no se quita"): cuando el
     * worker muere, el anterior dejaba el objeto muerto guardado. A partir de
     * ahi CADA clic volvia a mandarle el trabajo y esperaba una respuesta que
     * nunca llegaba: ni error, ni aviso, ni progreso. La herramienta quedaba
     * muda hasta recargar la pagina, y "Editar Fondo" tampoco servia porque
     * nunca habia un recorte que editar.
     *
     * Ahora: al morir se descarta el worker, la peticion en curso se rechaza
     * con un motivo legible y la siguiente vuelve a crearlo y a reintentar
     * sola una vez. Si el worker deja de contestar sin error (cuelgue), un
     * vigilante lo corta a los 3 minutos. Cualquier mensaje suyo corre el
     * reloj, asi que la descarga de 168 MB no lo dispara.
     */
    let cola = Promise.resolve();
    const ESPERA_MAX = 180000;

    function obtenerWorker() {
        if (ESTADO.worker) return Promise.resolve(ESTADO.worker);
        let w;
        try { w = new Worker(CFG.WORKER); }
        catch (e) { return Promise.reject(new Error('Este navegador no soporta Web Workers')); }

        w._puente = { actual: null };
        w.onmessage = ev => recibir(w, ev.data || {});
        w.onerror = ev => {
            const detalle = (ev && ev.message) ? 'el motor de IA se cerró: ' + ev.message : 'falló el motor de IA';
            matarWorker(w, new Error(detalle));
        };
        w.onmessageerror = () => matarWorker(w, new Error('el motor de IA devolvió una respuesta ilegible'));
        ESTADO.worker = w;
        return Promise.resolve(w);
    }

    function matarWorker(w, err) {
        if (w && ESTADO.worker === w) ESTADO.worker = null;
        if (err) err.motorMuerto = true;
        const act = w && w._puente && w._puente.actual;
        cerrarPeticion(w, err);
        // Sin trabajo en curso no hay promesa que rechazar: el aviso igual
        // tiene que salir, si no el motor queda muerto en silencio.
        if (!act && err) informar('error', 0, 0, err.message);
        try { if (w) w.terminate(); } catch (_) {}
    }

    function cerrarPeticion(w, err, dato) {
        const puente = w && w._puente;
        const act = puente && puente.actual;
        if (!act) return;
        puente.actual = null;
        clearTimeout(act.reloj);
        if (err) act.rechazar(err); else act.resolver(dato);
    }

    function vigilar(w, act) {
        clearTimeout(act.reloj);
        act.reloj = setTimeout(() => {
            matarWorker(w, new Error('el motor de IA dejó de responder'));
        }, ESPERA_MAX);
    }

    function recibir(w, d) {
        const puente = w._puente;
        const act = puente && puente.actual;
        if (d.tipo === 'listo') ESTADO.listo = true;
        if (act) vigilar(w, act);
        if (d.tipo === 'error') {
            const err = new Error(d.mensaje || 'Error del motor de IA');
            if (act) cerrarPeticion(w, err);
            else informar('error', 0, 0, err.message);
            return;
        }
        if (act && d.tipo === act.tipo) { cerrarPeticion(w, null, d); return; }
        if (d.tipo === 'nota') {
            // Aviso interno del worker (por ejemplo: bajo al modelo estandar
            // porque el de alta no entra en memoria). Se registra el lado como
            // REFERENCIA: la config manda (MODNet acepta multiplos de 32).
            ESTADO.ladoEntrada = d.lado || ESTADO.ladoEntrada;
            return;
        }
        informar(d.tipo, d.carga || 0, d.total || 0, d.detalle || '');
    }

    function pedir(w, msg, tipoRespuesta) {
        return new Promise((resolver, rechazar) => {
            const puente = w && w._puente;
            if (!puente) return rechazar(new Error('El motor de IA no está disponible'));
            const act = { tipo: tipoRespuesta || 'mascara', resolver, rechazar, reloj: null };
            puente.actual = act;
            vigilar(w, act);
            try { w.postMessage(msg); }
            catch (e) { matarWorker(w, new Error('No se pudo enviar el trabajo al motor de IA')); }
        });
    }

    /**
     * Envía un comando al worker y espera su respuesta.
     *
     * En cola: el worker atiende de a UN trabajo. Dos pedidos superpuestos
     * compartian el mismo punto de entrega de la respuesta, asi que la
     * respuesta del primero podia resolver al segundo y dejar al primero
     * esperando para siempre (el lote se quedaba trabado en la primera foto).
     */
    function enviar(msg, tipoRespuesta) {
        const p = cola.then(() => enviarUno(msg, tipoRespuesta, true), () => enviarUno(msg, tipoRespuesta, true));
        cola = p.catch(() => {});
        return p;
    }

    async function enviarUno(msg, tipoRespuesta, reintentar) {
        const w = await obtenerWorker();
        try {
            return await pedir(w, msg, tipoRespuesta);
        } catch (e) {
            if (e && e.motorMuerto && reintentar) {
                informar('sesion', 0, 0, 'reiniciando el motor de IA…');
                return enviarUno(msg, tipoRespuesta, false);
            }
            throw e;
        }
    }

    // ----------------------------------------------------------------------
    // Encuadre de la entrada del modelo
    // ----------------------------------------------------------------------
    /**
     * MEDIDO en la foto de referencia (dos niñas sentadas en el suelo), y las
     * dos cosas a la vez, que es lo que obliga a elegir:
     *
     *   cuadrado 512 (288 px utiles de ancho)
     *       -> silueta correcta: quita el suelo y las sombras.
     *       -> borde pobre: la alfa se estira 3,1 veces hasta la foto.
     *
     *   aspecto real 512x896 (512 px utiles de ancho)
     *       -> pelo y contornos notablemente mas nitidos.
     *       -> el modelo se TRAGA el suelo y las sombras (alfa media 0,68
     *          contra 0,33): deja de decidir bien que es fondo.
     *
     * MODNet esta entrenado con recortes CUADRADOS de retrato; sacarlo de ese
     * encuadre afina el borde y arruina la decision de fondo. Por eso el
     * encuadre es configurable y el que se usa es el cuadrado, que es el que
     * respeta la silueta, que es lo primero que pidio el cliente.
     */
    function encuadre(W, H, lado, cuadrado) {
        const base = Math.max(32, Math.round((lado || 512) / 32) * 32);
        if (cuadrado) {
            // Encajar SIN deformar: si el modelo ve un sujeto estirado, el
            // recorte sale torcido.
            const escala = Math.min(base / W, base / H);
            const dw = Math.max(1, Math.round(W * escala));
            const dh = Math.max(1, Math.round(H * escala));
            return {
                w: base, h: base,
                ox: Math.round((base - dw) / 2),
                oy: Math.round((base - dh) / 2),
                dw, dh
            };
        }
        const largo = Math.max(W, H), chico = Math.min(W, H);
        let lg = Math.round((base * largo / chico) / 32) * 32;
        // Tope de memoria/tiempo: por encima de esto el detalle extra no se
        // nota en pantalla pero el tiempo se dispara en equipos sin hilos.
        const tope = Math.max(base, Math.floor(CFG.LADO_MAX / 32) * 32);
        if (lg > tope) lg = tope;
        if (lg < base) lg = base;
        return W >= H
            ? { w: lg, h: base, ox: 0, oy: 0, dw: lg, dh: base }
            : { w: base, h: lg, ox: 0, oy: 0, dw: base, dh: lg };
    }

    function prepararEntrada(imagen, lado) {
        const W = imagen.naturalWidth || imagen.width;
        const H = imagen.naturalHeight || imagen.height;
        if (!W || !H) throw new Error('La imagen no tiene dimensiones');

        const c = encuadre(W, H, lado || 512, CFG.ENTRADA_CUADRADA);
        const lienzo = document.createElement('canvas');
        lienzo.width = c.w; lienzo.height = c.h;
        const ctx = lienzo.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        // Si sobra marco, NO va negro. MEDIDO con MODNet: con marco negro el
        // recorte cae a IoU 89,5% y el modelo clasifica parte del marco como
        // sujeto (2,6% de pixeles de sobra). Con el color medio de la propia
        // foto sube a 95,5%: el marco se camufla con el fondo real.
        if (c.ox || c.oy) {
            const tonal = document.createElement('canvas');
            tonal.width = 8; tonal.height = 8;
            const tc = tonal.getContext('2d', { willReadFrequently: true });
            tc.drawImage(imagen, 0, 0, 8, 8);
            const d8 = tc.getImageData(0, 0, 8, 8).data;
            let tr = 0, tg = 0, tb = 0;
            for (let i = 0; i < 64; i++) { tr += d8[i * 4]; tg += d8[i * 4 + 1]; tb += d8[i * 4 + 2]; }
            ctx.fillStyle = `rgb(${tr >> 6},${tg >> 6},${tb >> 6})`;
            ctx.fillRect(0, 0, c.w, c.h);
        }
        ctx.drawImage(imagen, c.ox, c.oy, c.dw, c.dh);

        // Se devuelve el rectangulo que ocupa la foto DENTRO de la entrada. Sin
        // el, al volver la mascara habria que suponer que la foto llena todo,
        // y no es cierto: queda corrida y con un marco pegado.
        return {
            pixeles: ctx.getImageData(0, 0, c.w, c.h).data,
            W, H,
            caja: { ox: c.ox, oy: c.oy, dw: c.dw, dh: c.dh },
            lado: { w: c.w, h: c.h }
        };
    }

    /**
     * Pide una mascara al worker con la entrada ya preparada.
     *
     * OJO: `pixeles.buffer` se TRANSFIERE al worker, asi que despues de este
     * llamada ese ArrayBuffer queda vacío (`byteLength 0`). Un segundo intento
     * necesita `prepararEntrada` de nuevo; reenviar la misma entrada da
     * DataCloneError o una mascara toda cero.
     */
    function pedirMascara(entrada) {
        return enviar({
            accion: 'inferir',
            pixeles: entrada.pixeles.buffer,
            ancho: entrada.W,
            alto: entrada.H,
            anchoEntrada: entrada.lado.w,
            altoEntrada: entrada.lado.h
        });
    }

    /**
     * Acota la alfa del modelo a 0..1 y devuelve cuantos valores hubo que tocar.
     * Ver la medida en `quitarFondo`.
     */
    function acotarAlfa(alfa) {
        if (!alfa) return 0;
        let tocados = 0;
        for (let i = 0; i < alfa.length; i++) {
            const v = alfa[i];
            if (v !== v) { alfa[i] = 0; tocados++; }        // NaN
            else if (v < 0) { alfa[i] = 0; tocados++; }
            else if (v > 1) { alfa[i] = 1; tocados++; }
        }
        return tocados;
    }

    /**
     * Fraccion de la FOTO que la mascara deja opaca, medida solo dentro del
     * rectangulo que ocupa la foto en la entrada. El marco de relleno no cuenta:
     * si contara, cualquier cuadrado con sobras daria cobertura de mas.
     *
     * Sirve para detectar el fallo que no se puede ver en la mascara: el modelo
     * que declara "sujeto" casi toda la foto y por eso no quita nada.
     */
    function coberturaDeMascara(alfa, w, h, entrada) {
        if (!alfa || !w || !h) return 0;
        // La caja esta en unidades de ENTRADA. Si el modelo respondio con otro
        // tamano, la mascara se toma entera, igual que al reconstruir la caja.
        const misma = (w === entrada.lado.w && h === entrada.lado.h);
        const ox = misma ? entrada.caja.ox : 0;
        const oy = misma ? entrada.caja.oy : 0;
        const dw = misma ? entrada.caja.dw : w;
        const dh = misma ? entrada.caja.dh : h;
        if (dw <= 0 || dh <= 0) return 0;
        let opacos = 0;
        for (let y = 0; y < dh; y++) {
            const f = (oy + y) * w + ox;
            for (let x = 0; x < dw; x++) if (alfa[f + x] > 0.5) opacos++;
        }
        return opacos / (dw * dh);
    }

    /**
     * Filtro de caja (media movil) en dos pasadas, separables.
     *
     * Se usa con sumas encadenadas, asi que es O(n) y no O(n*r): con una foto
     * de 1600x1200 y radio 6 son unos 30 ms, frente a los segundos que seria
     * con la forma ingenua.
     */
    function cajaFiltro(src, dst, w, h, r, tmp) {
        const norm = 1 / (2 * r + 1);
        // Horizontal
        for (let y = 0; y < h; y++) {
            const f = y * w;
            let suma = 0;
            for (let i = -r; i <= r; i++) suma += src[f + Math.min(w - 1, Math.max(0, i))];
            for (let x = 0; x < w; x++) {
                tmp[f + x] = suma * norm;
                const sale = src[f + Math.min(w - 1, Math.max(0, x - r))];
                const entra = src[f + Math.min(w - 1, Math.max(0, x + r + 1))];
                suma += entra - sale;
            }
        }
        // Vertical
        for (let x = 0; x < w; x++) {
            let suma = 0;
            for (let i = -r; i <= r; i++) suma += tmp[Math.min(h - 1, Math.max(0, i)) * w + x];
            for (let y = 0; y < h; y++) {
                dst[y * w + x] = suma * norm;
                const sale = tmp[Math.min(h - 1, Math.max(0, y - r)) * w + x];
                const entra = tmp[Math.min(h - 1, Math.max(0, y + r + 1)) * w + x];
                suma += entra - sale;
            }
        }
    }

    /**
     * Refina la alfa con la FOTOGRAFIA como guia (filtro guiado).
     *
     * El problema que resuelve, MEDIDO: la mascara del modelo llega a 512 y la
     * foto a 1600, asi que se amplía 3,1 veces. Ampliar a pelo produce una
     * franja de transicion de 2,2 px con saltos de 255 entre pixeles vecinos:
     * eso es justo el borde "pixelado" que ve el cliente, porque el recorte no
     * sigue el borde real de la foto sino una interpolacion recta.
     *
     * El filtro guiado corrige la alfa para que su transicion se acomode a los
     * gradientes de la propia imagen: dentro de una region homogenea suaviza
     * (matando el serrucho) y en un borde real lo respeta (recuperando el
     * detalle). Es la tecnica estandar de post-proceso de matte y por eso la
     * usan las herramientas profesionales.
     *
     * @param {ImageData} img  foto ya dibujada en el lienzo de trabajo
     * @param {Float32Array} alfa  alfa actual, una por pixel
     * @param {number} r  radio de la ventana de promediado
     * @param {number} eps  cuanto se respeta el borde real frente a la suavizacion
     */
    function afinarAlfaConFoto(img, alfa, w, h, r, eps) {
        const n = w * h;
        const gris = new Float32Array(n);      // guia: luminancia
        // Cada buffer necesita ser propio: cajaFiltro usa un scratch interno, asi
        // que pasarle el mismo array como entrada y salida pisa valores que
        // todavia no se leyeron y el filtro devuelve basura.
        const scratch = new Float32Array(n);
        const ii = new Float32Array(n);        // I*I
        const ip = new Float32Array(n);        // I*P
        const mediaI = new Float32Array(n);
        const mediaP = new Float32Array(n);
        const varI = new Float32Array(n);
        const covIP = new Float32Array(n);
        const ca = new Float32Array(n);
        const cb = new Float32Array(n);
        const mediaA = new Float32Array(n);

        for (let i = 0; i < n; i++) {
            const o = i * 4;
            // Luminancia en 0..1. Se usa el gris porque al Worklet le importa
            // la estructura, y el color meteria ruido de croma en el pelo.
            gris[i] = (0.299 * img.data[o] + 0.587 * img.data[o + 1] + 0.114 * img.data[o + 2]) / 255;
            ii[i] = gris[i] * gris[i];
            ip[i] = gris[i] * alfa[i];
        }

        cajaFiltro(gris, mediaI, w, h, r, scratch);
        cajaFiltro(alfa, mediaP, w, h, r, scratch);
        cajaFiltro(ii, varI, w, h, r, scratch);
        cajaFiltro(ip, covIP, w, h, r, scratch);

        for (let i = 0; i < n; i++) {
            const v = varI[i] - mediaI[i] * mediaI[i];
            const cov = covIP[i] - mediaI[i] * mediaP[i];
            ca[i] = cov / (v + eps);
            cb[i] = mediaP[i] - ca[i] * mediaI[i];
        }
        cajaFiltro(ca, mediaA, w, h, r, scratch);
        cajaFiltro(cb, covIP, w, h, r, scratch);

        for (let i = 0; i < n; i++) {
            const q = mediaA[i] * gris[i] + covIP[i];
            alfa[i] = q < 0 ? 0 : q > 1 ? 1 : q;
        }
        return alfa;
    }

    // ----------------------------------------------------------------------
    // Aplicación de la máscara + refinado de borde
    // ----------------------------------------------------------------------
    /**
     * Anchos de la transicion para BORDE = 0 y BORDE = 1.
     *
     * Se eligieron disjuntos a proposito: el sujeto opaco esta por encima de
     * 0.5 y el fondo en 0, asi que la transicion puede deslizarse entre ambos
     * sin llegar a comerse ninguno. Con anchos que se solapaban, mover BORDE
     * tambien movia el umbral y el area opaca iba al reves.
     */
    // Umbral de CORTE segun BORDE. El signo importa: un umbral BAJO deja entrar
    // mas pixeles como sujeto (expande) y uno ALTO los expulsa (contrae).
    //   BORDE=0 -> 0.72 (contrae)   BORDE=1 -> 0.28 (expande)   BORDE=0.5 -> 0.5
    //
    // MEDIDO con el modelo anterior (u2net 320): subir BORDE al maximo NO
    // arreglaba nada. IoU contra la foto de referencia iba de 71,4% (BORDE 0.5)
    // a 72,9% (BORDE 1.0) y el sujeto faltante solo bajaba de 7,6% a 6,8%. El
    // control estaba bien calibrado; lo que fallaba era el modelo. Con MODNet el
    // valor por defecto (0.5) da IoU 96,4% con 0,4% de sujeto faltante, y el
    // control queda como ajuste fino.
    const UMBRAL_BORDE = [0.72, 0.28];

    /**
     * Perfil de un valor de alfa de la mascara.
     *
     * Es lo que hace VISIBLE el control "Borde". En vez de tocar solo la
     * franja de 1-2 px (indistinguible en pantalla), remapea la opacidad
     * completa con una curva de potencia alrededor del umbral:
     *   - BORDE mueve el UMBRAL y aplica gamma. Subirlo baja el umbral, asi
     *     que mas pixeles entran como sujeto y el pelo fino sobrevive.
     *     Bajarlo sube el umbral y el recorte se cierra.
     *   - SUAVIZADO ensancha la transicion alrededor de ese umbral, para
     *     ablandar el corte sin cambiar que se considera sujeto.
     *
     * El smoothstep evita el borde escalonado de un umbral duro, que es lo
     * que hace que un recorte automatico se vea "falso".
     */
    function perfilarAlfa(v, borde, suave) {
        if (v <= 0.004) return 0;
        if (v >= 0.996) return 1;

        // El umbral SI se mueve, y lo hace de forma monotona: por eso subir
        // BORDE conserva mas sujeto. La version anterior lo dejaba fijo en
        // 0.5, con lo que subirlo solo alargaba la transicion y el area
        // opaca se mantenia igual o incluso bajaba.
        const umbral = UMBRAL_BORDE[0] + (UMBRAL_BORDE[1] - UMBRAL_BORDE[0]) * borde;

        // Gamma: <1 levanta los valores bajos (expande), >1 los hunde (contrae).
        const gamma = 1.6 - borde * 1.2;          // 1.6 .. 0.4
        let t = Math.pow(v, gamma);

        // Transicion alrededor del umbral,anchura gobernada por SUAVIZADO.
        const ancho = 0.03 + suave * 0.45;
        const d = Math.abs(t - umbral) / ancho;
        if (d >= 1) return t >= umbral ? 1 : 0;
        const s = 1 - d * d * (3 - 2 * d);         // smoothstep invertido
        return t >= umbral ? s : t * (1 - s);
    }

    /**
     * Perfila la mascara UNA vez y guarda el resultado como indice de busqueda.
     *
     * Sin esto, Suavizar se llevaba por delante los pelo fino y los bordes
     * suaves del sujeto: el perfil se aplicaba sobre un alfa ya degradado y
     * cada recomposicion lo volvia a reprocesar, arrastrando el recorte hacia
     * dentro cada vez que se movia el control.
     *
     * Aqui la curva se calcula una sola vez y se consulta por indice, asi que
     * mover el control es idempotente: el mismo valor da siempre el mismo
     * recorte, sin importar quantas veces se ajuste.
     */
    const PERFIL_TAM = 1024;
    const perfilMemo = new Float32Array(PERFIL_TAM);
    let perfilClave = '';

    function perfilarMascara(alfa, borde, suave) {
        const clave = borde.toFixed(4) + '|' + suave.toFixed(4);
        if (clave !== perfilClave) {
            for (let i = 0; i < PERFIL_TAM; i++) {
                perfilMemo[i] = perfilarAlfa(i / (PERFIL_TAM - 1), borde, suave);
            }
            perfilClave = clave;
        }
        return alfa;
    }

    function perfilarValor(v) {
        // Modo matiz: NO hay curva. BORDE desplaza la opacidad (expande o
        // contrae) y el pelo fino sigue siendo fino: un mechon a 0,3 sigue a
        // 0,3 y no salta a 0 o 1 como hacia la curva.
        if (CFG.PERFIL === false) {
            const d = (CFG.BORDE - 0.5) * 0.6;     // -0.3 .. +0.3
            // El fondo NO se inventa. MEDIDO con clics reales: sin esta linea,
            // Borde al 96% sumaba 0,276 tambien a los pixeles que estaban en 0.
            // En la recomposicion normal `definirFilo` borraba ese velo, pero
            // al confirmar Editar Fondo (`yaFinal`) ese paso no corre: el PNG
            // guardado quedaba con TODO el fondo a alfa 70/255 (un velo gris
            // que el cliente ve como "volvio el fondo").
            if (v <= 0) return 0;
            // El interior opaco se respeta: bajar BORDE cierra el CONTORNO,
            // no deja el cuerpo a 70% (el cliente lo ve como "me come el torso").
            if (d < 0 && v >= 0.999) return v;
            if (d === 0) return v;
            const r = v + d;
            return r <= 0 ? 0 : r >= 1 ? 1 : r;
        }
        if (v <= 0) return 0;
        if (v >= 1) return 1;
        const x = v * (PERFIL_TAM - 1);
        const i = x | 0;
        const f = x - i;
        const a = perfilMemo[i];
        const b = perfilMemo[i + 1 < PERFIL_TAM ? i + 1 : PERFIL_TAM - 1];
        return a + (b - a) * f;
    }

    /**
     * Firma de TODOS los parametros que cambian la silueta. Si cambia, la
     * mascara final quedo vieja: hay que reconstruirla desde `baseCruda`
     * antes de recomponer (ver `reprocesarPerfilMascara`).
     */
    function firmaPerfilMascara() {
        return [
            CFG.BORDE, CFG.SUAVIZADO, CFG.FILO, CFG.AFINADO, CFG.GEO,
            CFG.GEO_NUCLEO, CFG.GEO_UMBRAL, CFG.GEO_GROSOR, CFG.SOLIDIFICAR,
            CFG.SOLIDIFICAR_RADIO, CFG.REFINAR_BORDE, CFG.REFINAR_RADIO,
            CFG.REFINAR_EPS, CFG.BORDE_CONTRASTE, CFG.BORDE_SUAVIZADO, CFG.PERFIL
        ].map(v => typeof v === 'number' ? v.toFixed(6) : String(v)).join('|');
    }

    /** Lee el canal alfa de un lienzo como Float32 0..1. */
    function alfaDesdeLienzo(lienzo, ancho, alto) {
        const px = lienzo.getContext('2d', { willReadFrequently: true })
            .getImageData(0, 0, ancho, alto).data;
        const alfa = new Float32Array(ancho * alto);
        for (let i = 0; i < alfa.length; i++) alfa[i] = px[i * 4 + 3] / 255;
        return alfa;
    }

    /**
     * Reafina la mascara del modelo contra la FOTOGRAFIA real.
     *
     * El modelo entrega 320x320 y su entrada esta cableada a ese tamano
     * (cualquier otro da "invalid dimensions for input"). Al ampliar esa
     * mascara a la resolucion de trabajo el contorno sale suave y con el pelo
     * ya perdido: por eso mover BORDE apenas cambiaba nada visible, porque
     * el detalle fino ya no existia en los datos.
     *
     * Aqui se recupera usando informacion que si esta a resolucion completa:
     * los bordes de la propia foto. La luminancia tiene un salto claro en la
     * frontera sujeto/fondo, y se usa para desplazar localmente el alfa hacia
     * el borde real. Es un guided filter clasico: la mascara neuronal aporta
     * QUE es sujeto, y la foto aporta DONDE termina exactamente.
     *
     * Solo se trabaja en la franja de transicion (0 < alfa < 1): el interior
     * opaco y el fondo limpio no se tocan, asi que no puede comerse la
     * imagen niinventar bordes donde no los hay.
     */
    function afinarConFoto(px, alfaTrabajo, W, H, fuerza) {
        if (fuerza <= 0.001) return;
        const total = W * H;

        // Luminancia en Float32: se usa para detectar el salto de borde.
        const lum = new Float32Array(total);
        for (let i = 0; i < total; i++) {
            const o = i * 4;
            lum[i] = (px[o] * 0.299 + px[o + 1] * 0.587 + px[o + 2] * 0.114) / 255;
        }

        // Cuanto cambio local hay. Un borde real produce un gradiente alto;
        // una zona plana (cielo, pared) produce casi cero y no se toca.
        const grad = new Float32Array(total);
        for (let y = 1; y < H - 1; y++) {
            for (let x = 1; x < W - 1; x++) {
                const i = y * W + x;
                const gx = lum[i + 1] - lum[i - 1];
                const gy = lum[i + W] - lum[i - W];
                grad[i] = Math.sqrt(gx * gx + gy * gy);
            }
        }

        // Referencia: que se considera "sujeto" y que "fondo", medido en las
        // zonas ya decididas por el modelo. Asi el criterio se adapta a cada
        // foto en vez de fijar un umbral de brillo que no sirve para nada.
        let sumaFondo = 0, nFondo = 0, sumaSujeto = 0, nSujeto = 0;
        for (let i = 0; i < total; i++) {
            const a = alfaTrabajo[i];
            if (a < 0.02) { sumaFondo += lum[i]; nFondo++; }
            else if (a > 0.98) { sumaSujeto += lum[i]; nSujeto++; }
        }
        if (nFondo < 32 || nSujeto < 32) return;   // escena no separable
        const lFondo = sumaFondo / nFondo;
        const lSujeto = sumaSujeto / nSujeto;
        let sep = Math.abs(lSujeto - lFondo);
        if (sep < 0.02) return;                    // sin contraste real

        // Umbral de halfway: el punto donde el pixel es mitad sujeto.
        const umbral = (lSujeto + lFondo) / 2;
        const k = Math.min(1, fuerza * 1.6);

        for (let i = 0; i < total; i++) {
            const a = alfaTrabajo[i];
            if (a <= 0.02 || a >= 0.98) continue;   // solo la franja
            if (grad[i] < 0.02) continue;            // sin borde: no se inventa

            // Pertenencia por brillo, y se mezcla con lo que dijo el modelo.
            const porColor = (lum[i] - umbral) / (sep || 1);
            const porColor01 = porColor < 0 ? 0 : porColor > 1 ? 1 : porColor;
            const b = a + (porColor01 - a) * k;
            alfaTrabajo[i] = b;
        }
    }

    /**
     * Solidifica el INTERIOR del sujeto sin tocar la franja del borde.
     *
     * MEDIDO con MODNet: el modelo entrega el cuerpo a 0,7-0,9 en varias zonas
     * (las piernas, sobre todo), y eso en pantalla se ve traslucido: se cuela
     * el fondo a traves de la persona. La tentacion es subir el contraste del
     * alfa, y es justo lo que estaba pasando: al endurecerlo se llevaba por
     * delante el pelo, que es donde el alfa ES suave a proposito.
     *
     * La solucion no es de color ni de valor, es de GEOMETRIA: se erosiona la
     * silueta unos pixeles y ahi dentro el alfa pasa a 1. La franja exterior
     * (pelo, contornos) se queda tal cual la entrego el modelo.
     *
     * El radio se mide en pixeles de MASCARA, no de foto: 2 px de 512 son ~6 px
     * en una foto de 1600, que es mas que suficiente para el cuerpo y mucho
     * menos que cualquier mechon de pelo.
     */
    function solidificarInterior(alfa, w, h, radio) {
        const n = w * h;
        const r = Math.max(1, Math.round(radio || 2));

        // 1 = dentro de la silueta (alfa >= 0.5).
        const dentro = new Uint8Array(n);
        for (let i = 0; i < n; i++) dentro[i] = alfa[i] >= 0.5 ? 1 : 0;

        // Erosion separable (min-filtro): si algun vecino del radio esta
        // fuera, el pixel queda fuera. Se hace en dos pasadas O(n*r) con
        // ventana deslizante, pero con r<=3 es despreciable.
        const tmp = new Uint8Array(n);
        for (let y = 0; y < h; y++) {
            const f = y * w;
            for (let x = 0; x < w; x++) {
                let v = 1;
                const x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
                for (let k = x0; k <= x1; k++) { if (!dentro[f + k]) { v = 0; break; } }
                tmp[f + x] = v;
            }
        }
        const nucleo = new Uint8Array(n);
        for (let x = 0; x < w; x++) {
            for (let y = 0; y < h; y++) {
                let v = 1;
                const y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r);
                for (let k = y0; k <= y1; k++) { if (!tmp[k * w + x]) { v = 0; break; } }
                nucleo[y * w + x] = v;
            }
        }

        // Copia con el nucleo a 1. No se toca `alfa` (es la mascara guardada:
        // de ella dependen el pincel y deshacer).
        const salida = new Float32Array(alfa);
        for (let i = 0; i < n; i++) if (nucleo[i]) salida[i] = 1;
        return salida;
    }

    /**
     * Expansion geodesica de la mascara (CFG.GEO, v11.28).
     *
     * u2net_human_seg entrega alfas BAJAS en partes que claramente son del
     * sujeto cuando el sujeto no es una persona (las tapas de carton de una
     * caja: alfa 0,18-0,35). El corte binario en 0,5 las mata y el cliente ve
     * "partes transparentes que evidentemente son de la silueta".
     *
     * No basta con bajar el umbral: en la misma foto hay fondo con alfa mas
     * alta que esas partes (una zapatilla a 0,72 junto a tapas a 0,35). La
     * senal que separa una cosa de otra es la CONECTIVIDAD, no la magnitud:
     *   tapas  -> quedan unidas al cuerpo del sujeto por el pliegue (alfa se
     *             mantiene por encima de GEO_UMBRAL en todo el camino);
     *   fondo   -> solo queda pegado al sujeto con un salto (el camino a traves
     *             de la imagen del fondo tiene alfa < GEO_UMBRAL en su puente).
     *
     * Devuelve una COPIA (mismo contrato que solidificarInterior): la mascara
     * original es la que guarda el pincel/deshacer y nadie la debe pisar.
     */
    function expandirGeodesica(alfa, w, h) {
        const n = w * h;
        const nucleo = CFG.GEO_NUCLEO;   // alfa minima de un pixel "sujeto seguro"
        const umbral = CFG.GEO_UMBRAL;   // alfa minima para cruzar de vecino a vecino

        // 1) Islas del nucleo. El ANCLA es la mas grande: en la foto del gato
        //    es el cuerpo del gato con el frente de la caja (~480k px contra
        //    ~4k px de la zapatilla). Las demas islas del nucleo NO se
        //    tocan: si el recorte de antes estaba bien, esto no lo cambia.
        const fuerte = new Uint8Array(n);
        for (let i = 0; i < n; i++) if (alfa[i] >= nucleo) fuerte[i] = 1;
        let anclaN = 0, anclaSemilla = -1;
        const vistoF = new Uint8Array(n);
        const pilaF = [];
        for (let i = 0; i < n; i++) {
            if (!fuerte[i] || vistoF[i]) continue;
            pilaF.length = 0;
            pilaF.push(i); vistoF[i] = 1;
            let r0 = 0, mien = [], miembro = 0;
            // Flood-fill sobre un buffer desechable: cada isla se guarda en
            // `mien` solo mientras compite por ser la mas grande, y el tamano
            // manda antes que el contenido.
            while (r0 < pilaF.length) {
                const o = pilaF[r0++];
                miembro++;
                const qx = o % w;
                if (qx > 0 && fuerte[o - 1] && !vistoF[o - 1]) { vistoF[o - 1] = 1; pilaF.push(o - 1); }
                if (qx < w - 1 && fuerte[o + 1] && !vistoF[o + 1]) { vistoF[o + 1] = 1; pilaF.push(o + 1); }
                if (o >= w && fuerte[o - w] && !vistoF[o - w]) { vistoF[o - w] = 1; pilaF.push(o - w); }
                if (o + w < n && fuerte[o + w] && !vistoF[o + w]) { vistoF[o + w] = 1; pilaF.push(o + w); }
                mien.push(o);
            }
            if (miembro > anclaN) { anclaN = miembro; anclaSemilla = i; }
        }
        if (anclaSemilla < 0) return new Float32Array(alfa); // no hay sujeto claro

        // La isla ancla se repinta a partir de su semilla en un Uint8Array
        // propio: es el test barato de "toca al nucleo" del pase geodesico.
        const ancla = new Uint8Array(n);
        {
            const cola = [anclaSemilla];
            ancla[anclaSemilla] = 1;
            for (let r = 0; r < cola.length; r++) {
                const o = cola[r];
                const qx = o % w;
                if (qx > 0 && fuerte[o - 1] && !ancla[o - 1]) { ancla[o - 1] = 1; cola.push(o - 1); }
                if (qx < w - 1 && fuerte[o + 1] && !ancla[o + 1]) { ancla[o + 1] = 1; cola.push(o + 1); }
                if (o >= w && fuerte[o - w] && !ancla[o - w]) { ancla[o - w] = 1; cola.push(o - w); }
                if (o + w < n && fuerte[o + w] && !ancla[o + w]) { ancla[o + w] = 1; cola.push(o + w); }
            }
        }

        // 2) Islas de alfa >= umbral. La isla ya es geodesica: se avanza de
        //    vecino a vecino SOLO con alfa >= umbral, o sea el puente nunca
        //    baja. La que contenga un pixel del ANCLA entra entera en el
        //    sujeto; las demas (la zapatilla, islas sueltas) se quedan como
        //    estaban.
        const visto2 = new Uint8Array(n);
        const suma = new Uint8Array(n);
        const isla = new Int32Array(n);
        for (let i = 0; i < n; i++) {
            if (visto2[i]) continue;
            visto2[i] = 1;
            if (alfa[i] < umbral) continue;   // fuera del rango de crecimiento
            let usados = 0, tocaAncla = ancla[i] === 1;
            isla[usados++] = i;
            for (let r = 0; r < usados; r++) {
                const o = isla[r];
                const qx = o % w;
                for (let d = 0; d < 4; d++) {
                    let j = -1;
                    if (d === 0 && qx > 0) j = o - 1;
                    else if (d === 1 && qx < w - 1) j = o + 1;
                    else if (d === 2 && o >= w) j = o - w;
                    else if (d === 3 && o + w < n) j = o + w;
                    if (j < 0 || visto2[j]) continue;
                    if (alfa[j] < umbral) continue;   // el puente nunca baja
                    visto2[j] = 1;
                    if (ancla[j]) tocaAncla = true;
                    isla[usados++] = j;
                }
            }
            if (!tocaAncla) continue;
            for (let k = 0; k < usados; k++) suma[isla[k]] = 1;
        }

        // 3) Lo AGREGADO (suma con alfa < 0.5) pasa por una APERTURA
        //    MORFOLOGICA de radio CFG.GEO_GROSOR: erosion + dilatacion con el
        //    mismo disco. La apertura borra del agregado todo lo que no
        //    alberga un disco de ese radio: los pliegues y las lineas de
        //    sombra delgados (que quedaban pintados como garabatos finos
        //    negros, "puntitos que no estan en la foto", reportado
        //    2026-10-23) desaparecen, y las islas anchas se conservan casi
        //    iguales (solo se les redondean los cachos). El conjunto que ya
        //    era opaco (alfa >= 0.5) NO entra en el filtro: morderlo podria
        //    comerse pelo fino que el modelo ya separaba bien.
        const grosor = Math.max(1, CFG.GEO_GROSOR | 0);
        const DX = [], DY = [];
        for (let dy = -grosor; dy <= grosor; dy++)
            for (let dx = -grosor; dx <= grosor; dx++)
                if (dx * dx + dy * dy <= grosor * grosor) { DX.push(dx); DY.push(dy); }
        const agregado = new Uint8Array(n);
        for (let i = 0; i < n; i++) if (suma[i] && alfa[i] < 0.5) agregado[i] = 1;
        // Erosion: el pixel sobrevive si TODO el disco cabe dentro del agregado.
        const erosion = new Uint8Array(n);
        for (let i = 0; i < n; i++) {
            if (!agregado[i]) continue;
            const x = i % w, y = (i / w) | 0;
            let ok = 1;
            for (let k = 1; k < DX.length; k++) {
                const xx = x + DX[k], yy = y + DY[k];
                if (xx < 0 || xx >= w || yy < 0 || yy >= h || !agregado[yy * w + xx]) { ok = 0; break; }
            }
            if (ok) erosion[i] = 1;
        }
        // Dilatacion con el mismo disco: las islas que sobrevivieron recobran
        // su cuerpo original (solo quedan los rincones redondeados).
        const abierto = new Uint8Array(n);
        for (let i = 0; i < n; i++) {
            if (!erosion[i]) continue;
            const x = i % w, y = (i / w) | 0;
            for (let k = 0; k < DX.length; k++) {
                const xx = x + DX[k], yy = y + DY[k];
                if (xx < 0 || xx >= w || yy < 0 || yy >= h) continue;
                abierto[yy * w + xx] = 1;
            }
        }

        // 4) Copia (mismo contrato que solidificarInterior): los pixels
        //    geodesicos que sobrevivieron al filtro suben a sujeto pleno;
        //    los delgados vuelven a su alfa original (< 0.5, o sea quedan
        //    transparentes). El borde lo refina despues el filo y el
        //    contorno limpio de siempre.
        const salida = new Float32Array(alfa);
        for (let i = 0; i < n; i++) {
            if (!suma[i]) continue;
            if (alfa[i] < 0.5 && !abierto[i]) continue;   // agregado delgado: fuera
            salida[i] = 1;
        }
        return salida;
    }

    function aplicarMascara(alfa, mw, mh, imagen, anchoTrabajo, altoTrabajo, caja, yaFinal) {
        const lienzo = document.createElement('canvas');
        lienzo.width = anchoTrabajo;
        lienzo.height = altoTrabajo;
        const ctx = lienzo.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(imagen, 0, 0, anchoTrabajo, altoTrabajo);
        const img = ctx.getImageData(0, 0, anchoTrabajo, altoTrabajo);
        const px = img.data;

        // La foto se metio CENTRADA en un cuadrado (ver prepararEntrada), asi
        // que la mascara cubre el cuadrado entero y la foto solo una parte.
        // Mapear el cuadrado completo sobre la foto corrida el recorte en
        // vertical y superpone el marco de relleno sobre el sujeto. MEDIDO: eso
        // solo, sin tocar el modelo, bajaba el IoU de 95,5% a 69,9%. Se mapea el
        // rectangulo real.
        const c = caja || { ox: 0, oy: 0, dw: mw, dh: mh };
        const escalaX = c.dw / anchoTrabajo;
        const escalaY = c.dh / altoTrabajo;

        // Interior solido + franja del modelo intacta (ver solidificarInterior).
        //
        // SOLO en el primer procesado. MEDIDO con `banco-manual.mjs`: al
        // recomponer despues de CADA trazo, la erosion se aplicaba a toda la
        // mascara y un toque de pincel cambiaba 41.679 px repartidos por todo
        // el contorno aunque solo se hubiera pintado un circulo. El cliente lo
        // describio como "el manual funciona como asistido". Si la mascara ya
        // es la final (`yaFinal`), lo pintado tiene que mandar tal cual.
        let base = alfa;
        if (!yaFinal) {
            // GEO primero (agrega partes conectadas) y despues la solidificacion
            // de siempre, que erosiona y rellena el interior sobre el resultado.
            if (CFG.GEO) base = expandirGeodesica(base, mw, mh);
            if (CFG.SOLIDIFICAR) base = solidificarInterior(base, mw, mh, CFG.SOLIDIFICAR_RADIO);
        }

        // SUAVIZADO ya NO redondea la mascara aca (0-2 px al 20% = invisible,
        // medido con sonda-pixelo: la banda solo crecia de 1,46 a 1,74 px del
        // 0 al 100). Su efecto real, el AEROGRAFO hacia afuera, vive en
        // `componerCalidad` -> `aerografoNatural`.
        // El redondeo del contorno lo hace `contornoLimpio` al final de esta
        // funcion, con un radio a la medida de la grilla del modelo.

        // Muestreo bilineal de la máscara: evita el serrucho de un nearest.
        const fila = new Float32Array(anchoTrabajo);
        for (let y = 0; y < altoTrabajo; y++) {
            const fy = c.oy + y * escalaY;
            const dentroY = fy >= 0 && fy <= mh - 1;
            const fyc = Math.max(0, Math.min(mh - 1, fy));
            const y0 = Math.floor(fyc), y1 = Math.min(mh - 1, y0 + 1), ty = fyc - y0;
            for (let x = 0; x < anchoTrabajo; x++) {
                const fx = c.ox + x * escalaX;
                const dentroX = fx >= 0 && fx <= mw - 1;
                if (!dentroY || !dentroX) { fila[x] = 0; continue; }
                const fxc = Math.max(0, Math.min(mw - 1, fx));
                const x0 = Math.floor(fxc), x1 = Math.min(mw - 1, x0 + 1), tx = fxc - x0;
                const a = base[y0 * mw + x0], b = base[y0 * mw + x1];
                const cc = base[y1 * mw + x0], d = base[y1 * mw + x1];
                fila[x] = (a * (1 - tx) + b * tx) * (1 - ty) + (cc * (1 - tx) + d * tx) * ty;
            }
            // La curva se calcula UNA vez por ajuste, no por pixel: el perfil se
            // consulta por indice, asi el recorte es idempotente.
            if (!yaFinal) perfilarMascara(alfa, CFG.BORDE, CFG.SUAVIZADO);

            for (let x = 0; x < anchoTrabajo; x++) {
                const o = (y * anchoTrabajo + x) * 4;
                // Con la mascara ya final (retoque) lo pintado manda tal cual:
                // no se vuelve a aplicar Borde/Suavizar por segunda vez. Antes
                // eso cambiaba todo el contorno al pulsar Listo.
                const a = yaFinal ? fila[x] : perfilarValor(fila[x]);
                px[o + 3] = Math.max(0, Math.min(255, Math.round(a * 255)));
            }
        }

        // Refinado del borde contra la FOTOGRAFIA. Sin esto la transicion queda
        // en 2,2 px con saltos de 255 entre pixeles vecinos (medido), que es el
        // "pixelado" que reportaba el cliente: la alfa viene de 512 y se
        // amplia a 1600, y ampliar a pelo no reproduce el borde real.
        if (!yaFinal && CFG.REFINAR_BORDE > 0.001) {
            const total = anchoTrabajo * altoTrabajo;
            const aTrabajo = new Float32Array(total);
            for (let i = 0; i < total; i++) aTrabajo[i] = px[i * 4 + 3] / 255;
            afinarAlfaConFoto(img, aTrabajo, anchoTrabajo, altoTrabajo,
                Math.max(1, Math.round(CFG.REFINAR_RADIO)), CFG.REFINAR_EPS);
            for (let i = 0; i < total; i++) {
                px[i * 4 + 3] = Math.round(aTrabajo[i] < 0 ? 0 : aTrabajo[i] > 1 ? 255 : aTrabajo[i] * 255);
            }
        }

        ctx.putImageData(img, 0, 0);
        if (!yaFinal) {
            refinarBorde(ctx, anchoTrabajo, altoTrabajo);
            // Ultimo paso, y el que arregla el "borron": la franja blanda del
            // modelo se re-decide con un escalon estrecho. Ver CFG.FILO.
            definirFilo(ctx, anchoTrabajo, altoTrabajo, CFG.FILO);
        }
        // F2: corte limpio SIEMPRE, tambien en la recomposicion del pincel:
        // el contorno sale de la isofota 0.5 del campo suavizado, pegado a la
        // misma silueta y sin la sierra de la grilla del modelo. La difusion
        // de Suavizar NO vive aca: vive en `componerCalidad`, para que
        // `ESTADO.mascara` siga siendo nucleo puro y el historial no derive.
        contornoLimpio(ctx, anchoTrabajo, altoTrabajo, escalaX, escalaY);
        return lienzo;
    }

    /**
     * Deja el borde DEFINIDO: opaco por dentro, transparente por fuera y una
     * transicion de pocos pixeles.
     *
     * El modelo entrega el alfa con una rampa muy ancha (medido: 31 px en una
     * foto de 900x1600, 60 px en una de 3200). Esa rampa no es detalle real:
     * es la mascara de 320 estirada. Al grabarla se ve como un halo gris
     * alrededor de todo el sujeto.
     *
     * `ancho` es la franja en unidades de alfa. 0.08 deja ~2-4 px reales, que
     * es lo que necesita un corte limpio sin escalones visibles. Si `ancho` es
     * 0 no se toca nada (se conserva el alfa tal cual).
     */
    function definirFilo(ctx, W, H, ancho) {
        if (!(ancho > 0.001)) return;
        const d = ctx.getImageData(0, 0, W, H);
        const p = d.data;
        const n = W * H;
        const semi = ancho * 0.5;
        const lo = 0.5 - semi;
        const inv = 1 / ancho;
        for (let i = 0; i < n; i++) {
            const o = i * 4 + 3;
            const a = p[o];
            if (a === 0 || a === 255) continue;       // interior y fondo no se tocan
            let t = (a / 255 - lo) * inv;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            p[o] = Math.round(t * t * (3 - 2 * t) * 255);
        }
        ctx.putImageData(d, 0, 0);
    }

    // -------------------------------------------------------------------------
    // F2 — CORTE LIMPIO: el contorno deja de seguir la grilla del modelo.
    // -------------------------------------------------------------------------

    /**
     * Tres pasadas de `cajaFiltro` en ping-pong sobre un campo de alfa.
     * Con radio 1-2 equivalen a un desenfoque de sigma ~1,4-2,5 px, y cuestan
     * O(n) por la ventana deslizante (el mismo truco de `cajaFiltro`).
     * Modifica `alfa` (queda como dato intermedio) y devuelve el resultado.
     */
    function desenfoque3(alfa, w, h, r) {
        const n = w * h;
        const tA = new Float32Array(n);
        const tB = new Float32Array(n);
        cajaFiltro(alfa, tB, w, h, r, tA);
        cajaFiltro(tB, alfa, w, h, r, tA);
        cajaFiltro(alfa, tB, w, h, r, tA);
        return tB;
    }

    /**
     * Distancia de cada pixel al nucleo (chamfer 3x4, dos pasadas, O(n)).
     * Devuelve 0 dentro del nucleo y la distancia en pixeles hacia el pixel
     * del nucleo mas cercano. Es la base del aerografo: el anillo difuso se
     * apoya en la geometria REAL del contorno. Un desenfoque simetrico del
     * alfa moveria el borde para adentro y aclararia el cuerpo.
     */
    function distanciaANucleo(nucleo, w, h) {
        const n = w * h;
        const dist = new Float32Array(n);
        const INF = 1e9;
        for (let i = 0; i < n; i++) dist[i] = nucleo[i] ? 0 : INF;
        for (let y = 0; y < h; y++) {
            const f = y * w;
            for (let x = 0; x < w; x++) {
                const i = f + x;
                if (dist[i] === 0) continue;
                let v = dist[i];
                if (x > 0) v = Math.min(v, dist[i - 1] + 1);
                if (y > 0) {
                    v = Math.min(v, dist[i - w] + 1);
                    if (x > 0) v = Math.min(v, dist[i - w - 1] + 1.4142);
                    if (x < w - 1) v = Math.min(v, dist[i - w + 1] + 1.4142);
                }
                dist[i] = v;
            }
        }
        for (let y = h - 1; y >= 0; y--) {
            const f = y * w;
            for (let x = w - 1; x >= 0; x--) {
                const i = f + x;
                if (dist[i] === 0) continue;
                let v = dist[i];
                if (x < w - 1) v = Math.min(v, dist[i + 1] + 1);
                if (y < h - 1) {
                    v = Math.min(v, dist[i + w] + 1);
                    if (x < w - 1) v = Math.min(v, dist[i + w + 1] + 1.4142);
                    if (x > 0) v = Math.min(v, dist[i + w - 1] + 1.4142);
                }
                dist[i] = v;
            }
        }
        return dist;
    }

    /**
     * F2 — deja el borde como la ISOFOTA 0.5 del campo de alfa suavizado a la
     * escala de la grilla del modelo.
     *
     * Por que: el modelo entrega su alfa en una grilla de ~512 lados que se
     * estira hasta la resolucion de trabajo. En una foto de 3200 px cada
     * celda son ~5-10 px reales y el borde sale a saltos (la "sierra" que ve
     * el cliente en el corte duro). Suavizando el CAMPO de alfa con un radio
     * a la medida de esa celda y volviendo a umbralizar en 0.5, el contorno
     * queda continuo, pegado a la MISMA silueta y sin niebla inventada.
     * MEDIDO en lamina: 59 -> 10 escalones a 3200 y 18 -> 8 a 1200, con la
     * zona lisa del cuerpo y el fondo intactos.
     *
     * Queda 0/255 duro: es el corte que despues permite el trazado del
     * contorno (estilo offset profesional) sin mas preproceso.
     *
     * @param {CanvasRenderingContext2D} ctx  lienzo de trabajo con la alfa ya puesta
     * @param {number} W H  resolucion de trabajo
     * @param {number} escalaX escalaY  pixeles de MASCARA por pixel de trabajo;
     *                                  1/escala = tamano de la celda del modelo
     */
    function contornoLimpio(ctx, W, H, escalaX, escalaY) {
        const n = W * H;
        const d = ctx.getImageData(0, 0, W, H);
        const p = d.data;
        const alfa = new Float32Array(n);
        for (let i = 0; i < n; i++) alfa[i] = p[i * 4 + 3] / 255;

        // Celda del modelo en pixeles de TRABAJO: la mascara cubre c.dw px de
        // mascara sobre anchoTrabajo px de trabajo, o sea que una celda cubre
        // 1/escalaX px de trabajo. Radio de caja = celda/3 (sigma resultante
        // ~celda*0.5, igual que en la lamina aprobada), parejo en ambos ejes.
        const celda = ((escalaX > 0.001 ? 1 / escalaX : 2) +
            (escalaY > 0.001 ? 1 / escalaY : 2)) / 2;
        const r = Math.max(1, Math.min(5, Math.round(celda / 3)));
        const campo = desenfoque3(alfa, W, H, r);

        // La isofota 0.5 ES el nuevo borde: nucleo duro, sin banda.
        for (let i = 0; i < n; i++) p[i * 4 + 3] = campo[i] >= 0.5 ? 255 : 0;
        ctx.putImageData(d, 0, 0);
    }

    /**
     * AEROGRAFO HACIA AFUERA (Suavizar). Vive en la composicion final y a
     * resolucion NATURAL, no en la mascara guardada.
     *
     * Semantica acordada con el cliente: 0 = sin difusion (queda el nucleo
     * duro del F2) y el radio maximo (Suavizar 100) es SUAV_MAX = 5% del
     * LADO MENOR de la foto. La caida es suave (smoothstep) desde el
     * contorno hacia afuera, el interior queda 100% opaco y el RGB no se
     * toca: los tonos del anillo salen de la foto original ("combinacion
     * con el fondo que se quito"), no de material inventado.
     *
     * @param {HTMLCanvasElement} mascara  canvas natural con el nucleo
     * @param {number} W H  resolucion natural
     * @param {number} radio  radio del anillo en px naturales
     */
    function aerografoNatural(mascara, W, H, radio) {
        if (!(radio >= 1.5)) return;
        const d = mascara.getContext('2d', { willReadFrequently: true })
            .getImageData(0, 0, W, H);
        const p = d.data;
        const n = W * H;
        const nucleo = new Uint8Array(n);
        let hay = false;
        for (let i = 0; i < n; i++) {
            if (p[i * 4 + 3] >= 128) { nucleo[i] = 1; hay = true; }
        }
        if (!hay) return;
        const dist = distanciaANucleo(nucleo, W, H);
        for (let i = 0; i < n; i++) {
            if (nucleo[i]) { p[i * 4 + 3] = 255; continue; }
            const t = dist[i] / radio;
            p[i * 4 + 3] = t >= 1 ? 0 : Math.round(255 * (1 - t * t * (3 - 2 * t)));
        }
        mascara.getContext('2d').putImageData(d, 0, 0);
    }

    /**
     * DEFRINGE por propagacion de color: eliminar el matiz del
     * fondo en el borde.
     *
     * Escribe en `src` (RGB de la foto original, opaca) y lee el alfa de
     * `alpha`. NO toca el alfa: es correccion de color, la silueta queda byte
     * a byte igual, y por eso el IoU medido contra la referencia del cliente
     * no se mueve.
     *
     * COMO: los pixeles con alfa >= HASTA son NUCLEO y conservan su color de
     * la foto. Desde el nucleo el color se propaga hacia afuera, un anillo de
     * 1 px por pasada, hasta cubrir la franja (DESDE < alfa < HASTA) o llegar
     * a PASADAS. Cada pixel toma el promedio de sus vecinos ya resueltos, asi
     * que el color que arriba es siempre el de un pixel que nunca estuvo
     * mezclado con el fondo de la foto.
     *
     * `intensidad` NO se aplica durante la propagacion (el frente necesita el
     * color completo para seguir propagando bien): primero se guarda el color
     * de la foto en la franja y al final se interpola
     *     resultado = foto + intensidad * DECAIMIENTO^profundidad * (propagado - foto)
     * de forma que 0 deja todo igual y 1 pone en la franja el color del nucleo.
     * Nunca se inventa un color mas alla del nucleo: no hay overshoot, que es
     * justamente el defecto que midio el banco con la formula de division por
     * alfa.
     *
     * El factor por PROFUNDIDAD es lo que separa un halo de mezcla de un borde
     * realmente suave. MEDIDO en el banco: el caso 1 (perro contra flores
     * quemadas) tiene un halo de 4-6 px que a intensidad 1 desaparece; el caso
     * 2 (loro con fondo fuera de foco) tiene 27 px de transicion que NO son
     * mezcla, es desenfoque de la camara. Sin atenuacion, el caso 2 a
     * intensidad 1 se convertia en una mancha plana con escalones a lo largo
     * del diagonal. Con DECAIMIENTO 0.75 la correccion vale 1, 0.75, 0.56,
     * 0.42... y a 8 px ya es un 8%: saca el filete y deja intacta la
     * transicion suave.
     *
     * El frente avanza EXACTAMENTE 1 px por pasada: un pixel solo acepta el
     * color de un vecino resuelto en una pasada ANTERIOR (`capa[j] <= pasada`),
     * asi el orden del barrido no se nota en la imagen y no hace falta copiar
     * el estado cada pasada (4 MB por pasada en una foto de 20 MP).
     *
     * @param {Uint8ClampedArray} src  RGB de la foto, 4 canales, opaco
     * @param {Uint8Array|Uint8ClampedArray} alpha  alfa final de cada pixel
     * @param {number[]} [cambiados]  salida: indices de pixel cuyo RGB cambio
     * @returns {number} pixeles de la franja reasignados (0 = no hizo nada)
     */
    function defringue(src, alpha, W, H, intensidad, cambiados) {
        if (!(intensidad > 0.001)) return 0;
        const n = W * H;
        const desde = CFG.DEFRINGE_DESDE;
        const hasta = Math.max(desde + 8, CFG.DEFRINGE_HASTA);
        const pasadas = Math.max(1, CFG.DEFRINGE_PASADAS | 0);
        const decaimiento = Math.max(0.05, Math.min(1, CFG.DEFRINGE_DECAY || 0.75));

        // 0 = fondo (no se toca), 1 = pendiente, 2 = nucleo fuente,
        // 3 = ya recibio color propagado.
        const estado = new Uint8Array(n);
        // En que pasada se len cada pixel de la franja (0 = no llen). Es la
        // profundidad desde el nucleo, y manda cuanto pesa la correccion.
        const capa = new Uint8Array(n);
        let pendientes = [];
        for (let i = 0; i < n; i++) {
            const a = alpha[i];
            if (a >= hasta) estado[i] = 2;
            else if (a > desde) { estado[i] = 1; pendientes.push(i); }
        }
        if (!pendientes.length) return 0;

        // Color original de la franja, para la interpolacion final. La franja
        // son miles de pixeles, no millones: caben tres arrays chicos.
        const idx = Int32Array.from(pendientes);
        const m = idx.length;
        const oR = new Uint8Array(m), oG = new Uint8Array(m), oB = new Uint8Array(m);
        for (let k = 0; k < m; k++) {
            const p = idx[k] << 2;
            oR[k] = src[p]; oG[k] = src[p + 1]; oB[k] = src[p + 2];
        }

        let rellenos = 0;
        for (let pasada = 0; pasada < pasadas && pendientes.length; pasada++) {
            const siguiente = [];
            let nuevos = 0;
            for (let k = 0, s = pendientes.length; k < s; k++) {
                const i = pendientes[k];
                const x = i % W;
                // 4-conectividad: con diagonal el frente avanzaria 1,4 px por
                // pasada y el promedio mezclaria dos profundidades distintas.
                // `capa` es 1-based y `pasada` 0-based, entonces
                // capa[j] <= pasada == "resuelto en una pasada ANTERIOR", que
                // es lo que hace que el frente avance de a 1 px.
                let sr = 0, sg = 0, sb = 0, c = 0;
                if (x > 0) {
                    const j = i - 1, e = estado[j];
                    if (e === 2 || (e === 3 && capa[j] <= pasada)) { const p = j << 2; sr += src[p]; sg += src[p + 1]; sb += src[p + 2]; c++; }
                }
                if (x + 1 < W) {
                    const j = i + 1, e = estado[j];
                    if (e === 2 || (e === 3 && capa[j] <= pasada)) { const p = j << 2; sr += src[p]; sg += src[p + 1]; sb += src[p + 2]; c++; }
                }
                if (i >= W) {
                    const j = i - W, e = estado[j];
                    if (e === 2 || (e === 3 && capa[j] <= pasada)) { const p = j << 2; sr += src[p]; sg += src[p + 1]; sb += src[p + 2]; c++; }
                }
                if (i + W < n) {
                    const j = i + W, e = estado[j];
                    if (e === 2 || (e === 3 && capa[j] <= pasada)) { const p = j << 2; sr += src[p]; sg += src[p + 1]; sb += src[p + 2]; c++; }
                }
                if (c) {
                    const p = i << 2;
                    src[p] = sr / c; src[p + 1] = sg / c; src[p + 2] = sb / c;
                    estado[i] = 3;
                    capa[i] = pasada + 1;
                    nuevos++;
                } else {
                    siguiente.push(i);
                }
            }
            rellenos += nuevos;
            pendientes = siguiente;
            if (!nuevos) break;                 // isla de franja sin nucleo: ya no crece
        }
        if (!rellenos) return 0;

        let cambios = 0;
        for (let k = 0; k < m; k++) {
            const i = idx[k];
            if (estado[i] !== 3) continue;      // no le llego el frente: queda la foto
            // La correccion decae con la profundidad: 1 px se corrige entero,
            // 4 px se corrige un tercio. Ver el MEDIDO del caso 2 arriba.
            const f = intensidad * Math.pow(decaimiento, capa[i] - 1);
            if (!(f > 0.02)) continue;
            const p = i << 2;
            const r = oR[k] + f * (src[p] - oR[k]);
            const g = oG[k] + f * (src[p + 1] - oG[k]);
            const b = oB[k] + f * (src[p + 2] - oB[k]);
            // Se compara contra el color DE LA FOTO (oR/oG/oB), no contra el
            // propagado: con intensidad 1 el resultado ES el propagado y esa
            // resta daria 0, dejando el pixel afuera de la copia al lienzo.
            // MEDIDO en `prueba-defringe-node`: con la comparacion mala, al
            // 100% el halo no se veia corregido en pantalla.
            if (Math.abs(r - oR[k]) >= 0.5 || Math.abs(g - oG[k]) >= 0.5 ||
                Math.abs(b - oB[k]) >= 0.5) {
                cambios++;
                if (cambiados) cambiados.push(i);
            }
            src[p] = r; src[p + 1] = g; src[p + 2] = b;
        }
        return cambios;
    }

    /**
     * Aplica el defringe a un lienzo que YA tiene el alfa puesta.
     *
     * El RGB NO se lee de ese lienzo: un canvas 2D no conserva el color de los
     * pixeles transparentes (ver `actualizarCapasEn`), y la franja contaminada
     * es justamente la que tiene alfa intermedia. Entonces se redibuja la foto
     * original opaca a la misma resolucion, de alli sale el color del nucleo
     * que se propaga, y del lienzo se toma solo el alfa.
     *
     * Se copian de vuelta SOLO los pixeles que cambio `defringue`: el resto
     * del RGB del lienzo ya viene de la misma foto y escribirlo de nuevo
     * taparia cualquier otro tratamiento que se aplique despues.
     *
     * Se usa en los dos caminos que produce un recorte: la vista previa de la
     * ventana (a resolucion de trabajo) y la salida final (a resolucion
     * natural). Si solo estuviera en la salida, el control de la ventana no
     * se veria nunca al moverlo.
     */
    function defringueEn(lienzo, foto, W, H, intensidad) {
        if (!(intensidad > 0.001) || !(W > 0) || !(H > 0)) return false;
        const lc = lienzo.getContext('2d', { willReadFrequently: true });
        const dst = lc.getImageData(0, 0, W, H);
        const base = document.createElement('canvas');
        base.width = W;
        base.height = H;
        const bc = base.getContext('2d', { willReadFrequently: true });
        bc.drawImage(foto, 0, 0, W, H);
        const src = bc.getImageData(0, 0, W, H);
        const alfa = new Uint8Array(W * H);
        for (let i = 0, n = W * H; i < n; i++) alfa[i] = dst.data[i * 4 + 3];

        const cambiados = [];
        let tocados = 0;
        try { tocados = defringue(src.data, alfa, W, H, intensidad, cambiados); }
        catch (e) { ESTADO.ultimoError = e; return false; }
        if (!tocados) return false;

        // Solo RGB: el alfa del destino queda como estaba, que es lo que hace
        // que la silueta no se mueva ni un pixel.
        const d = dst.data, s = src.data;
        for (let k = 0; k < cambiados.length; k++) {
            const p = cambiados[k] << 2;
            d[p] = s[p]; d[p + 1] = s[p + 1]; d[p + 2] = s[p + 2];
        }
        lc.putImageData(dst, 0, 0);
        return true;
    }

    /**
     * Entrega el recorte a la resolucion NATURAL de la foto, sin remuestrear
     * el color.
     *
     * MEDIDO: antes se componia a resolucion de trabajo (techo 2600 px) y se
     * estiraba al tamano natural. En una foto de 3200x2133 eso dejaba solo el
     * 30,33% de los pixeles opacos identicos al original (delta medio 0,83,
     * maximo 10): la foto se veia lavada y el grabado perdia detalle.
     *
     * Aqui el RGB sale de la foto ORIGINAL dibujada a su tamano natural (1:1,
     * sin escalar) y del lienzo de trabajo solo se toma el ALFA. Resultado:
     * color byte a byte igual al original y borde a resolucion completa.
     */
    function componerCalidad(lienzo, imagen, anchoTrabajo, altoTrabajo) {
        const W = imagen.naturalWidth || imagen.width || 0;
        const H = imagen.naturalHeight || imagen.height || 0;
        if (!(W > 0) || !(H > 0)) return lienzo;

        // 1) La mascara del nucleo pasa a resolucion natural. SIEMPRE una
        // copia, incluso cuando coincide el tamano: el lienzo de trabajo es la
        // fuente el pincel y de Deshacer, no puede quedar con el pintado del
        // aerografo adentro (esa fuga fue la causa de que el recorte cambiara
        // solo al reabrir). Si hay reescala, el alfa del nucleo se amplia
        // bilineal ('high'): al corte duro le agrega un antialias de 1-2 px
        // reales SIN mover el contorno.
        let mascara = lienzo;
        try {
            const mc = document.createElement('canvas');
            mc.width = W;
            mc.height = H;
            const cm = mc.getContext('2d');
            if (W === anchoTrabajo && H === altoTrabajo) {
                cm.drawImage(lienzo, 0, 0);
            } else {
                cm.imageSmoothingEnabled = true;
                cm.imageSmoothingQuality = 'high';
                cm.drawImage(lienzo, 0, 0, W, H);
            }
            mascara = mc;
        } catch (e) {
            ESTADO.ultimoError = e;
        }

        // 2) AEROGRAFO (Suavizar) hacia afuera, en pixeles NATURALES:
        // radio = SUAVIZADO * SUAV_MAX (5%) * lado menor de la foto.
        const menor = Math.min(W, H);
        aerografoNatural(mascara, W, H, (CFG.SUAVIZADO || 0) * CFG.SUAV_MAX * menor);

        // 3) Color original 1:1 + alfa. El RGB no se remuestrea nunca: los
        // tonos del anillo difuso vienen de la foto, no de una interpolacion.
        const fin = document.createElement('canvas');
        fin.width = W;
        fin.height = H;
        const c = fin.getContext('2d', { willReadFrequently: true });
        c.drawImage(imagen, 0, 0, W, H);            // color original, 1:1
        c.globalCompositeOperation = 'destination-in';
        c.imageSmoothingEnabled = true;
        c.imageSmoothingQuality = 'high';
        c.drawImage(mascara, 0, 0, W, H);           // solo aporta el alfa
        c.globalCompositeOperation = 'source-over';

        // 4) DEFRINGE sobre la franja de borde, a resolucion natural y con el
        // alfa ya puesta. Va aca y no mas arriba porque necesita las dos
        // cosas a la vez: el color real de la foto (paso 3) y el alfa final
        // (paso 2 + 3). A la par del `aerografoNatural` no se puede: todavia
        // no existia el alfa definitivo.
        try {
            defringueEn(fin, imagen, W, H, CFG.DEFRINGE || 0);
        } catch (e) { ESTADO.ultimoError = e; }
        return fin;
    }

    /**
     * Compone el recorte final: mascara perfilada + afinado contra la foto.
     *
     * El afinado necesita TODA la matriz de alfa ya escrita, asi que se hace
     * en una pasada aparte sobre el lienzo ya compuesto. Es el unico punto
     * donde la foto de alta resolucion se usa para recuperar el detalle que
     * el modelo de 320 perdio.
     */
    function componerRecorte(alfa, mw, mh, imagen, anchoTrabajo, altoTrabajo, caja, yaFinal) {
        const lienzo = aplicarMascara(alfa, mw, mh, imagen, anchoTrabajo, altoTrabajo, caja, yaFinal);
        if (yaFinal) return lienzo;
        if (CFG.AFINADO <= 0.001) return lienzo;
        try {
            const ctx = lienzo.getContext('2d', { willReadFrequently: true });
            const img = ctx.getImageData(0, 0, anchoTrabajo, altoTrabajo);
            const px = img.data;
            const total = anchoTrabajo * altoTrabajo;
            const aTrabajo = new Float32Array(total);
            for (let i = 0; i < total; i++) aTrabajo[i] = px[i * 4 + 3] / 255;

            afinarConFoto(px, aTrabajo, anchoTrabajo, altoTrabajo, CFG.AFINADO);

            for (let i = 0; i < total; i++) {
                const v = aTrabajo[i];
                px[i * 4 + 3] = v < 0 ? 0 : v > 1 ? 255 : Math.round(v * 255);
            }
            ctx.putImageData(img, 0, 0);
        } catch (e) {
            ESTADO.ultimoError = e;
        }
        return lienzo;
    }

    /**
     * Refinado de borde.
     *
     * El recorte neuronal deja una franja de 1-2 px donde el color del sujeto
     * se mezcla con el fondo: es el halo oscuro/claro que se ve al imprimir.
     * Se contrae el alfa donde el color local es muy distinto al de la
     * mayoría del sujeto, y se suaviza la transición.
     */
    function refinarBorde(ctx, W, H) {
        const d = ctx.getImageData(0, 0, W, H);
        const p = d.data;
        const n = W * H;

        // Color medio del sujeto (alfa > 0.7) = referencia de "qué es el sujeto".
        let r = 0, g = 0, b = 0, c = 0;
        for (let i = 0; i < n; i++) {
            const o = i * 4;
            if (p[o + 3] > 178) { r += p[o]; g += p[o + 1]; b += p[o + 2]; c++; }
        }
        if (c < 64) return; // sujeto demasiado pequeño: no arriesgar
        r /= c; g /= c; b /= c;

        const dif = (o) => {
            const dr = p[o] - r, dg = p[o + 1] - g, db = p[o + 2] - b;
            return Math.sqrt(dr * dr + dg * dg + db * db) / 441.67;
        };
        const u = CFG.BORDE_CONTRASTE;
        const suav = CFG.BORDE_SUAVIZADO;

        for (let i = 0; i < n; i++) {
            const o = i * 4;
            const a = p[o + 3];
            if (a === 0 || a === 255) continue;        // solo la franja
            if (dif(o) > u) continue;                    // es color real del sujeto
            // Halo: baja la opacidad parcialmente en vez de cortar de golpe.
            p[o + 3] = Math.max(0, Math.min(255, Math.round(a * (1 - suav * (u - dif(o)) / u) + a * suav * dif(o) / u)));
        }

        // Un pase de desenfoque de 1 px únicamente sobre la franja suavizada.
        const copia = new Uint8ClampedArray(p);
        for (let y = 1; y < H - 1; y++) {
            for (let x = 1; x < W - 1; x++) {
                const o = (y * W + x) * 4;
                if (copia[o + 3] === 0 || copia[o + 3] === 255) continue;
                let s = 0;
                for (let dy = -1; dy <= 1; dy++)
                    for (let dx = -1; dx <= 1; dx++)
                        s += copia[((y + dy) * W + (x + dx)) * 4 + 3];
                p[o + 3] = Math.round(s / 9);
            }
        }
        ctx.putImageData(d, 0, 0);
    }

    // ----------------------------------------------------------------------
    // API principal
    // ----------------------------------------------------------------------
    /**
     * Baja hasta el Raster real. La app envuelve cada pieza importada en un
     * grupo de recorte (clipItem), asi que lo que llega aca suele ser un Group:
     * un Group no tiene .position, y quitar el fondo reventaba con
     * "Cannot read properties of undefined". Es la misma trampa que en Trazar.
     */
    function fusionEditActual() {
        if (!window.fusionEditActive || !window.EKKO_FUSION_EDIT?.getState) return null;
        const state = window.EKKO_FUSION_EDIT.getState();
        return state?.active?.project ? state : null;
    }
    function fusionSigueViva(fusion, raster) {
        if (!fusion) return true;
        const current = fusionEditActual();
        return !!current && current.token === fusion.token && current.active === raster && !!raster.project;
    }
    function seleccionarResultado(raster, fusion) {
        try {
            if (fusion) window.EKKO_FUSION_EDIT.selectImage(fusion.activeIndex);
            else if (typeof window.selectItem === 'function') window.selectItem(raster);
        } catch (_) {}
    }
    function asignarFuenteRaster(raster, fuente) {
        if (!raster || !fuente) return false;
        const matrix = raster.matrix.clone(), size = raster.size.clone();
        const width = fuente.naturalWidth || fuente.width || 0;
        const height = fuente.naturalHeight || fuente.height || 0;
        raster.onLoad = null;
        if (fuente.getContext) raster.canvas = fuente;
        else raster.image = fuente;
        raster.applyMatrix = false;
        raster.matrix = matrix;
        if (width > 0 && height > 0 && size.width > 0 && size.height > 0 &&
            (Math.abs(size.width - width) > 1e-7 || Math.abs(size.height - height) > 1e-7)) {
            raster.scale(size.width / width, size.height / height);
        }
        raster.dirty = true;
        return true;
    }
    function resolverImagen(item) {
        const fusion = fusionEditActual();
        if (fusion) return fusion.active;
        if (!item) return null;
        try { if (item instanceof paper.Raster) return item; } catch (_) { return null; }
        const pila = item.children ? [...item.children] : [];
        while (pila.length) {
            const c = pila.shift();
            if (!c) continue;
            try { if (c instanceof paper.Raster) return c; } catch (_) { continue; }
            if (c.children) pila.push(...c.children);
        }
        return null;
    }

    /**
     * TODOS los Raster que cuelgan de una pieza.
     *
     * `resolverImagen` devuelve el primero y basta para "editar esta foto".
     * Para el LOTE no alcanza: cuando el cliente carga varias fotos dentro de
     * un mismo producto/grupo, la seleccion es el grupo y con el primero solo
     * se recortaba UNA. En los editores de retoque el recorte es por capa, asi
     * que el lote baja hasta cada raster.
     */
    function rastersDe(item) {
        const salida = [];
        if (!item) return salida;
        try { if (item instanceof paper.Raster) { salida.push(item); return salida; } }
        catch (_) { return salida; }
        const pila = item.children ? [...item.children] : [];
        while (pila.length) {
            const c = pila.shift();
            if (!c) continue;
            try { if (c instanceof paper.Raster) { salida.push(c); continue; } } catch (_) { continue; }
            if (c.children) pila.push(...c.children);
        }
        return salida;
    }

    async function quitarFondo(raster, opciones = {}) {
        // During fusion editing every image tool addresses the active proxy,
        // never the public fusion or a loose object from the global selection.
        const fusion = fusionEditActual();
        const destino = resolverImagen(raster);
        if (!destino) throw new Error('Seleccioná una imagen primero');
        raster = destino;
        if (!raster) throw new Error('Seleccioná una imagen primero');
        ESTADO.ultimoError = null;
        ESTADO.imagenOriginal = raster;
        ESTADO.fuenteOriginal = null;

        try {
            // Conservar TODO antes de tocar nada: posición, tamaño, rotación,
            // escala y opacidad son la identidad visual del objeto.
            const posOriginal = raster.position.clone();
            const tamOriginal = raster.size.clone();
            const rotOriginal = raster.rotation;
            const escOriginal = raster.scaling.clone();
            const opaOriginal = raster.opacity;
            const nomOriginal = raster.name;

            const elemento = raster.getElement();
            if (!elemento) throw new Error('La imagen todavía no cargó');
            if (!elemento.complete || elemento.naturalWidth === 0) {
                await new Promise(res => {
                    const t = setTimeout(res, 2500);
                    elemento.complete ? (clearTimeout(t), res()) : null;
                    elemento.addEventListener('load', () => { clearTimeout(t); res(); }, { once: true });
                });
            }

            if (!fusionSigueViva(fusion, raster)) return null;
            await cargarOrt();
            await obtenerWorker();
            await enviar({ accion: 'preparar', modeloClave: CFG.MODELO_CLAVE }, 'listo');
            if (!fusionSigueViva(fusion, raster)) return null;

            // Lado de entrada: lo decide el MODELO ACTIVO (el worker avisa en
            // `preparar`, incluido el respaldo si tuvo que bajar). El override
            // `__EKKO_LADO_ENTRADA` queda para medir otra resolucion a mano.
            const ladoModelo = window.__EKKO_LADO_ENTRADA || ESTADO.ladoEntrada || CFG.LADO_ENTRADA || 512;
            let entrada = prepararEntrada(elemento, ladoModelo);
            informar('inferir', 0, 0, 'analizando la imagen…');
            let r = await pedirMascara(entrada);

            // Limitar el lado largo: por encima de ~2600 px el coste de
            // memoria no aporta nada visible en un producto pequeño.
            const esc = Math.min(1, CFG.MAX_LADO / Math.max(entrada.W, entrada.H));
            const aw = Math.max(1, Math.round(entrada.W * esc));
            const ah = Math.max(1, Math.round(entrada.H * esc));

            // La alfa del modelo deberia venir en 0..1. MEDIDO: en la foto de
            // referencia llegaban 6900 valores fuera de ese rango (negativos y
            // mayores que 1). Un solo valor fuera de rango rompe el filtro
            // guiado, que supone 0..1, y deja manchas y halos: el borde se ve
            // "sucio" sin que se entienda por que. Se acota aqui, una vez.
            const ajustados = acotarAlfa(r.alfa);
            if (ajustados) {
                console.info('[EKKO RECORTE] alfa acotada a 0..1:', ajustados, 'valores');
            }

            // --- Guardia de cobertura ---------------------------------------
            // Si el modelo declaro "sujeto" casi toda la foto, NO quito el
            // fondo: es el defecto que el cliente llama "no quita bien a la
            // primera". Se cambia de motor UNA vez, en el mismo clic, y solo si
            // el candidato recorta claramente menos (ver la tabla medida en CFG).
            let cobertura = coberturaDeMascara(r.alfa, r.w, r.h, entrada);
            ESTADO.cobertura = cobertura;
            ESTADO.modeloUsado = CFG.MODELO_CLAVE;
            if (cobertura > CFG.COBERTURA_MAX && Array.isArray(CFG.CANDIDATOS_COBERTURA)) {
                for (const clave of CFG.CANDIDATOS_COBERTURA) {
                    let intento = null;
                    try {
                        informar('inferir', 0, 0, 'no quitaba el fondo: probando otro recorte…');
                        await enviar({ accion: 'preparar', modeloClave: clave }, 'listo');
                        // El ArrayBuffer de la entrada ya se transfirio al worker
                        // en el primer envia: queda vacio. La entrada se rehace.
                        const lado2 = window.__EKKO_LADO_ENTRADA || ESTADO.ladoEntrada || ladoModelo;
                        const e2 = prepararEntrada(elemento, lado2);
                        const r2 = await pedirMascara(e2);
                        acotarAlfa(r2.alfa);
                        const c2 = coberturaDeMascara(r2.alfa, r2.w, r2.h, e2);
                        if (c2 > 0 && c2 <= cobertura * CFG.COBERTURA_CAMBIO) {
                            r = r2; entrada = e2; cobertura = c2;
                            ESTADO.cobertura = c2;
                            ESTADO.modeloUsado = clave;
                            intento = clave;
                        }
                    } catch (e) { ESTADO.ultimoError = e; }
                    console.info('[EKKO RECORTE] cobertura ' + (100 * cobertura).toFixed(1) +
                        '% con ' + (intento || clave));
                    if (intento) break;
                }
            }

            // La mascara cruda se conserva antes de refinar: es lo que permite
            // reajustar el borde y retocar despues sin volver a inferir.
            ESTADO.mascara = r.alfa;
            ESTADO.mascaraAncho = r.w;
            ESTADO.mascaraAlto = r.h;
            // Copia de 8 bits de la alfa cruda, ANTES de cualquier post-proceso.
            try {
                const nBase = r.alfa.length;
                const crudo = new Uint8Array(nBase);
                for (let i = 0; i < nBase; i++) {
                    const v = r.alfa[i];
                    crudo[i] = v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255);
                }
                ESTADO.baseCruda = crudo;
                ESTADO.baseAncho = r.w;
                ESTADO.baseAlto = r.h;
            } catch (e) {
                ESTADO.baseCruda = null;
                ESTADO.ultimoError = e;
            }
            // Otra foto: la copia "original" del retoque ya no sirve.
            RETOQUE.original = null;
            RETOQUE.capasClave = '';
            RETOQUE.capasSucias = true;
            // Y NADA de la foto anterior puede sobrevivir al cambio:
            //   - La rejilla de color del Asistido tenia por clave el TAMANO
            //     de la mascara: dos fotos de la misma dimension (dos
            //     productos cuadrados, por ejemplo) compartian rejilla y el
            //     flood mordia con los COLORES de la foto anterior. Medido
            //     (banco V7): un toque de 143.918 px pantalla (429x612) con
            //     el anillo de 120 px en el pelaje de la cara del gato: es
            //     el "borra la cara y el tamano no coincide" del cliente
            //     (2026-10-24). La rejilla se descarta al cambiar de foto.
            //   - La caja de la ventana es de la foto anterior: si un toque
            //     llegara antes del primer repintado, `pantallaAMascara`
            //     mejor devuelve null a pintar con geometria viciada.
            RETOQUE.colorGrid = null;
            RETOQUE.colorClave = '';
            ESTADO.ventanaCaja = null;
            ESTADO.tokenImagen = (ESTADO.tokenImagen || 0) + 1;
            ESTADO.lienzoTrabajo = { aw, ah };
            // El rectangulo que la foto ocupa dentro de la entrada se guarda para
            // que todo recorte posterior (ajustar el borde, pincel) siga con la
            // misma correspondencia y no se vuelva a correr.
            //
            // Se reescala si el worker devolvio otra resolucion (por ejemplo al
            // caer al modelo de respaldo): la caja esta en unidades de ENTRADA
            // y la mascara puede llegar a otro tamaño.
            const caja = {
                ox: entrada.caja.ox, oy: entrada.caja.oy,
                dw: entrada.caja.dw, dh: entrada.caja.dh
            };
            if (r.w && r.h && (r.w !== entrada.lado.w || r.h !== entrada.lado.h)) {
                caja.dw = r.w; caja.dh = r.h; caja.ox = 0; caja.oy = 0;
            }
            ESTADO.caja = caja;
            ESTADO.cajaBase = { ...caja };

            const lienzo = componerRecorte(r.alfa, r.w, r.h, elemento, aw, ah, caja, false);

            // La mascara recien guardada es la CRUDA del modelo: la final
            // (solidificada + filtro guiado) se calcula al componer. Se guarda
            // aqui a resolucion de trabajo para que el retoque arranque ya con
            // esa alfa y no tenga que reprocesarla (ver `mascaraATrabajo`).
            ESTADO.mascaraFinal = false;
            ESTADO.alfaIA = null;
            ESTADO.perfilAplicado = '';
            try {
                const aLienzo = lienzo.getContext('2d', { willReadFrequently: true })
                    .getImageData(0, 0, aw, ah).data;
                const alfaIA = new Float32Array(aw * ah);
                for (let i = 0; i < alfaIA.length; i++) alfaIA[i] = aLienzo[i * 4 + 3] / 255;
                ESTADO.alfaIA = alfaIA;
                ESTADO.perfilAplicado = firmaPerfilMascara();
            } catch (_) { /* sin alfaIA el retoque la recalcula al abrir */ }

            // ==================================================================
            // NO SE CREA UNA IMAGEN NUEVA: se le cambia el CONTENIDO a la que ya
            // esta ahi. Este es el cambio de fondo del asunto.
            //
            // MEDIDO, y explica TODO lo que reporto el cliente:
            //
            //   - Una imagen CARGADA, con fondo, se arrastra y se recorta contra
            //     el mockup sin problema, porque la app ya la mete dentro del
            //     grupo de contencion y la recorta sola.
            //   - El recorte de fondo NO lo hacia: era un `paper.Raster` NUEVO,
            //     aparte, en la capa. Al ser otra pieza perdia la contencion, y
            //     por eso se salia del producto y el arrastre fallaba.
            //   - Meter el Raster nuevo dentro del grupo tampoco servia: dentro
            //     del grupo no se arrastra (medido con raton real: (0,0) ->
            //     (0,0)), porque la unidad de seleccion es el wrapper.
            //
            // Cambiar el `source` del MISMO item conserva id, padre,
            // transformacion, escala, rotacion y seleccion. Todo lo que la app
            // ya hace bien con una imagen normal sigue haciendo exactamente
            // igual: se arrastra y se recorta contra el mockup.
            // ==================================================================

            // El lienzo se entrega al tamano NATURAL del elemento original. Si se
            // entregara al tamano de trabajo, al cambiar el source el item
            // cambiaria de tamano y con el se moveria la caja de seleccion.
            //
            // El color NO se estira: `componerCalidad` dibuja la foto original
            // 1:1 y solo le aplica el alfa. Antes se estiraba el lienzo de
            // trabajo y una foto de 3200 px perdia el 70% de sus pixeles.
            const salida = componerCalidad(lienzo, elemento, aw, ah);

            // Keep the live original canvas/Image reference. Reassigning the
            // Raster does not mutate it: no pixel clone or PNG serialization.
            ESTADO.fuenteOriginal = elemento;
            ESTADO.lienzoOriginal = elemento;
            if (!ESTADO.urlOriginal && elemento.src) ESTADO.urlOriginal = elemento.src;
            ESTADO.rasterOriginal = raster;

            // Copia de los pixeles ORIGINALES en un lienzo aparte.
            //
            // MEDIDO, y es la causa de fondo de dos sintomas:
            //   1. `imagenOriginal` e `imagenProcesada` son el MISMO item: el
            //      recorte se hizo cambiando `source` en el sitio, asi que
            //      cuando se relee el "original" ya no queda nada de la foto,
            //      solo el recorte. Por eso la ventana no podia mostrar la zona
            //      quitada desvanecida (no hay pixeles que mostrar) y `Restaurar`
            //      no podia devolver lo que ya se habia borrado de verdad.
            //   2. Sin esta copia no hay de donde sacar los pixeles para
            //      recomponer, y `Deshacer` tampoco tendria sentido.
            // Se hace ANTES del cambio de `source`, que es el ultimo momento en
            // que el item todavia tiene la foto entera.
            // Cancel/Accept may have happened while the worker was inferring.
            if (!fusionSigueViva(fusion, raster)) return null;
            asignarFuenteRaster(raster, salida);
            if (nomOriginal) raster.name = nomOriginal;

            let nueva = raster;
            ESTADO.imagenProcesada = nueva;
            ESTADO.listo = true;

            // Keep canonical and Paper.js selection on the active proxy.
            seleccionarResultado(nueva, fusion);

            // OJO: ya no se oculta el original, porque AHI MISMO esta el recorte.
            // `nueva === raster`: el item es el mismo, con otro contenido. Dejar
            // `raster.visible = false` dejaba el recorte invisible, que es
            // justo lo que se reportaba antes.

            // Nada que readjustar: el item no se movio, no cambio de padre y no cambio de
            // tamano. La seleccion sigue siendo la misma pieza de antes.

            informar('listo', 1, 1, 'Fondo eliminado');

            // La marca se pone AL FINAL, despues de toda la logica de seleccion.
            //
            // MEDIDO: puesta antes, se perdia. Al cambiar `source` y al correr la
            // sincronizacion de seleccion, `data` volvia a quedar en
            // `{locked, label, rotation}` sin la marca, y entonces:
            //   - el boton "Editar Fondo" no abria nada (su guarda lee la marca)
            //   - la piramide mostraba los dos botones a la vez
            // El contenido de `data` lo tocan varios modulos de la app, asi que
            // la ultima palabra la tiene esta linea, aqui al final.
            if (fusion) {
                // The outer fusion transaction is the only history owner.
                window.EKKO_FUSION_EDIT?.markDirty?.();
            } else if (typeof window.saveHistory === 'function') {
                try { window.saveHistory(); } catch (_) {}
            }

            // ...y la marca va DESPUES de saveHistory, sobre la MISMA foto que
            // se acaba de recortar.
            //
            // MEDIDO (2026-10-30), con dos fotos dentro de un mismo grupo:
            // antes se tomaba `window.selectedItem` y, si no era un Raster,
            // "el primer Raster visible del proyecto". Como la seleccion
            // publica de un grupo es el GRUPO, la marca caia en OTRA foto:
            // el lote informaba "2 recortadas", las dos fotos quedaban
            // recortadas de verdad (medido 82% y 42% de transparencia) pero
            // SIN marca, y la que recibia la marca seguia con fondo. Efecto
            // visible: "Editar Fondo" no abria lo que se acababa de recortar
            // y "Quitar Fondo" se volvia a ofrecer. Se localiza por id; nunca
            // se escribe la marca en una pieza que no sea esta.
            try {
                const idFoto = raster.id;
                let vivo = (raster.project ? raster : null);
                if (!vivo) {
                    const buscar = it => {
                        if (vivo) return;
                        if (it && it.className === 'Raster' && it.id === idFoto && it.project) vivo = it;
                        (it.children || []).forEach(buscar);
                    };
                    (paper.project.layers || []).forEach(l => l.children.forEach(buscar));
                }
                if (!vivo) vivo = raster;
                vivo.data = {
                    ...(vivo.data || {}),
                    quitarFondoIA: true,
                    source: 'user-image',
                    // Clave de la SESION de edicion de ESTA foto (v11.31): el
                    // paquete completo de estado vive en el modulo con esta
                    // clave, asi "Editar fondo" abre ESTA foto aunque otra
                    // haya sido la ultima en procesarse.
                    ekkoFondoClave: BASE_CLAVE + (++SECUENCIA)
                };
                ESTADO.rasterOriginal = vivo;
                ESTADO.claveSesion = vivo.data.ekkoFondoClave;
                // El paquete inicial de esta foto: el ESTADO ya es de ella.
                sesionGuardar();
                sesionRecortar();
                nueva = vivo;
            } catch (e) { ESTADO.ultimoError = e; }

            return nueva;
        } catch (e) {
            ESTADO.ultimoError = e;
            informar('error', 0, 0, 'Error: ' + (e && e.message || e));
            throw e;
        }
    }

    function deshacer() {
        // El recorte es el MISMO item que la foto original, con otro contenido
        // (ver quitarFondo). Deshacer es volver a poner la fuente que tenia,
        // que es lo unico que hay que cambiar: no se borra ni se oculta nada.
        const r = ESTADO.imagenProcesada || ESTADO.rasterOriginal;
        const fusion = fusionEditActual();
        if (fusion && fusion.active !== r) return false;
        if (r && (ESTADO.fuenteOriginal || ESTADO.urlOriginal)) {
            try {
                if (ESTADO.fuenteOriginal) asignarFuenteRaster(r, ESTADO.fuenteOriginal);
                else r.source = ESTADO.urlOriginal;
                r.data = { ...(r.data || {}) };
                delete r.data.quitarFondoIA;
                // La sesion de edicion de esta foto deja de existir: sin la
                // marca, Editar Fondo no la abre. El paquete se retira (v11.31).
                const claveVieja = r.data.ekkoFondoClave;
                delete r.data.ekkoFondoClave;
                if (claveVieja) {
                    SESIONES.delete(claveVieja);
                    // La sesion dejo de existir: el paquete en disco es basura.
                    try { FONDO.borrar(claveVieja).catch(() => false); } catch (_) {}
                }
            } catch (_) {}
        }
        ESTADO.imagenProcesada = null;
        ESTADO.claveSesion = null;
        ESTADO.rasterOriginal = null;
        ESTADO.urlOriginal = null;
        ESTADO.fuenteOriginal = null;
        ESTADO.mascara = null;
        ESTADO.mascaraFinal = false;
        ESTADO.alfaIA = null;
        ESTADO.cajaBase = null;
        ESTADO.perfilAplicado = '';
        RETOQUE.capasClave = '';
        RETOQUE.capasSucias = true;
        ESTADO.listo = false;
        if (r) {
            try {
                paper.project.deselectAll();
                seleccionarResultado(r, fusion);
                if (fusion) window.EKKO_FUSION_EDIT.markDirty();
                else if (typeof window.saveHistory === 'function') window.saveHistory();
            } catch (_) {}
        }
        informar('listo', 1, 1, 'Recorte deshecho');
    }

    // ----------------------------------------------------------------------
    // QUITAR FONDO EN LOTE
    // ----------------------------------------------------------------------
    /**
     * El trabajo del boton cuando hay VARIAS imagenes apretadas.
     *
     * MEDIDO (2026-10-29): con dos imagenes seleccionadas el motor de la barra
     * (capabilities) apagaba `removeBg` porque exigia `count === 1`, asi que el
     * boton desaparecia y no habia ninguna salida. El cliente trabaja con
     * varias fotos a la vez, y en los editores de retoque el recorte es POR CAPA:
     * no hay ninguna razon para obligarlo a de-seleccionar.
     *
     * Se procesa de a UNA, en cadena (un modelo, una inferencia a la vez: de
     * otra manera la memoria del navegador se cae con dos u2net corriendo
     * juntos). Cada foto termina con sus propias marcas
     * (`quitarFondoIA` + `ekkoFondoClave`) y su propia sesion guardada, asi
     * que "Editar Fondo" abre despues la que el cliente elija, en cualquier
     * orden.
     *
     * Como se lleva la cuenta: cada objetivo se marca con `data.ekkoLote` y en
     * cada vuelta se BUSCA en la escena el item vivo que conserve la marca y
     * aun no tenga recorte. No se recorre la lista de referencias que llego al
     * principio porque el modulo trabaja cambiando el `source` del mismo item
     * y guardando historial, y tras un guardado la referencia que se tiene en
     * la mano puede haber quedado suelta (es la misma razon por la que
     * `resolverItemVivo()` existe). La marca vive en `data`, que si sobrevive:
     * MEDIDO, `data.ekkoPrueba` y `quitarFondoIA` seguian en el mismo item
     * (id 66) despues de procesar la foto.
     */
    const LOTE = { activo: false };

    function rasterDelLote(id) {
        try {
            const pila = (paper.project.layers || []).slice();
            while (pila.length) {
                const it = pila.shift();
                if (!it) continue;
                if (it.className === 'Raster' && it.data && it.data.ekkoLote === id
                    && it.data.quitarFondoIA !== true) return it;
                if (it.children) pila.push(...it.children);
            }
        } catch (_) { return null; }
        return null;
    }

    /** Sobra cualquier marcador de lote: no es un estado permanente. */
    function limpiarLote(id, tope) {
        const vistos = new Set();
        for (let k = 0; k < tope; k++) {
            const sob = rasterDelLote(id);
            if (!sob || vistos.has(sob.id)) return;
            vistos.add(sob.id);
            try { delete sob.data.ekkoLote; } catch (_) { return; }
        }
    }

    async function loteQuitarFondo(items) {
        // El mismo clic dispara dos caminos (el `onclick` de la barra y el
        // listener propio del boton en la barra contextual). Sin este candado
        // la foto se recorta DOS VECES: la segunda pasa la red sobre el recorte
        // ya hecho y come borde. MEDIDO: los dos listeners viven en el DOM.
        if (LOTE.activo) {
            // Antes volvia null en silencio: el cliente creia que el clic no
            // habia entrado (es lo que se ve como "no hace nada").
            avisar('Se está quitando el fondo. Esperá a que termine para volver a empezar.');
            return null;
        }

        const fusion = fusionEditActual();
        const raices = (fusion ? [fusion.active]
            : (Array.isArray(items) ? items : (items ? [items] : []))).filter(Boolean);
        const objetivos = [];
        const vistos = new Set();
        let yaRecortadas = 0;
        // Cada raiz aporta TODAS las fotos que tenga adentro (ver `rastersDe`):
        // con varias imagenes dentro de un mismo grupo, resolver solo la
        // primera dejaba al resto sin recortar y el cliente veia que "no se
        // quita" salvo en una.
        for (const raiz of raices) {
            for (const r of rastersDe(raiz)) {
                if (!r || vistos.has(r.id)) continue;
                vistos.add(r.id);
                if (r.data && r.data.quitarFondoIA === true) { yaRecortadas++; continue; }
                objetivos.push(r);
            }
        }

        if (!objetivos.length) {
            if (yaRecortadas) avisar('Estas imágenes ya tienen el fondo quitado. Para retocar el borde usá "Editar Fondo".');
            else avisar('Seleccioná primero una imagen para quitarle el fondo.');
            return null;
        }

        const idLote = 'LT' + Date.now().toString(36);
        objetivos.forEach(r => { try { r.data = { ...(r.data || {}), ekkoLote: idLote }; } catch (_) {} });

        if (objetivos.length > 1) avisar('Quitando el fondo a ' + objetivos.length + ' imágenes…');
        LOTE.activo = true;
        let hechos = 0, fallidos = 0;
        try {
            for (let n = 0; n < objetivos.length; n++) {
                const vivo = rasterDelLote(idLote);
                if (!vivo) break;
                try {
                    const resultado = await quitarFondo(vivo, {});
                    if (fusion && !fusionSigueViva(fusion, vivo)) break;
                    if (resultado) hechos++;
                } catch (e) {
                    fallidos++;
                    ESTADO.ultimoError = e;
                }
                // La que quedo recortada se descarta sola (ya tiene
                // `quitarFondoIA`). La que fallo se descarta a mano: si no,
                // la proxima vuelta la vuelve a encontrar y el lote se queda
                // reintentando la misma foto hasta agotarse.
                try { if (vivo.data) delete vivo.data.ekkoLote; } catch (_) {}
            }
        } finally {
            LOTE.activo = false;
            limpiarLote(idLote, objetivos.length);
        }

        if (objetivos.length > 1) {
            avisar(fallidos
                ? 'Quité el fondo a ' + hechos + ' imágenes; ' + fallidos + ' no se pudo. Cada una se edita por su lado con "Editar Fondo".'
                : 'Quité el fondo a ' + hechos + ' imágenes. Cada una se edita por su lado con "Editar Fondo".');
        }
        return { total: objetivos.length, hechos, fallidos, yaRecortadas };
    }

    /** Descarga el modelo en segundo plano para que el primer uso sea rápido. */
    function precargar() {
        return (async () => {
            try {
                await cargarOrt();
                await obtenerWorker();
                await enviar({ accion: 'preparar', modeloClave: CFG.MODELO_CLAVE }, 'listo');
                return true;
            } catch (_) { return false; }
        })();
    }

    /**
     * Parametros de borde, antes fijos en CFG y ahora ajustables por el cliente.
     *
     * Recompone el recorte desde la mascara guardada y el original. NO vuelve
     * a pasar por la red neuronal ni vuelve a descargar el modelo, asi que el
     * ajuste es practicamente instantaneo: el cliente mueve el control y ve el
     * resultado al momento.
     */
    /**
     * Localiza el item que REALMENTE esta en el lienzo.
     *
     * MEDIDO, y fue un fallo silencioso de tres pasos:
     *   1. `saveHistory()` rehidrata la escena y deja un item NUEVO. La
     *      referencia que guardamos en `ESTADO.imagenProcesada` queda
     *      DESCONECTADA: sigue viva como objeto, pero ya no esta en el proyecto.
     *   2. `ajustarBorde()` escribia el recorte sobre esa referencia muerta.
     *   3. El pincel pintaba la mascara, `recomponerDesdeMascara()` no daba
     *      ningun error, y la foto del mockup no cambiaba NADA. El cliente veia
     *      el panel abierto y ningun efecto, igual que antes.
     *
     * Se busca primero el raster marcado como recorte y, si no, el primero
     * vivo. Nunca se devuelve una referencia que haya quedado suelta.
     */
    function resolverItemVivo() {
        try {
            const fusion = fusionEditActual();
            if (fusion) return fusion.active;
            const sel = window.selectedItem
                || (Array.isArray(window.selectedItems)
                    ? window.selectedItems[window.selectedItems.length - 1] : null);
            if (sel && sel.className === 'Raster' && sel.project) return sel;

            let marcado = null, enSesion = null, primero = null;
            const buscar = (it) => {
                if (it && it.className === 'Raster' && it.project) {
                    if (!primero) primero = it;
                    if (!marcado && it.data && it.data.quitarFondoIA) marcado = it;
                    // Con varias fotos procesadas, distingue la de la SESION
                    // en curso: la reidratacion puede dejar varias marcadas
                    // y escribir el recorte en la equivocada (v11.31).
                    if (!enSesion && it.data && it.data.ekkoFondoClave
                        && it.data.ekkoFondoClave === ESTADO.claveSesion) enSesion = it;
                }
                (it.children || []).forEach(buscar);
            };
            (paper.project.layers || []).forEach(l => l.children.forEach(buscar));
            return enSesion || marcado || primero || ESTADO.imagenProcesada || null;
        } catch (_) {
            return ESTADO.imagenProcesada || null;
        }
    }

    /**
     * Reconstruye la mascara FINAL desde la cruda del modelo cuando el perfil
     * Borde/Suavizar cambio despues de abrir/cerrar "Editar Fondo".
     *
     * El defecto medido (v11.44): al confirmar el retoque la mascara queda a
     * resolucion de trabajo con `mascaraFinal = true`. A partir de ahi
     * `componerRecorte(..., yaFinal)` NO vuelve a aplicar el perfil, asi que
     * mover Borde en la tira de parametros cambiaba el numero pero no un solo
     * pixel. Suavizar "parecia" funcionar solo por el aerografo de color.
     *
     * Aqui se recompone la BASE desde `baseCruda` + `cajaBase` con el perfil
     * NUEVO, y se le vuelve a sumar el delta que el cliente haya pintado a
     * mano (`actual - alfaIA`). Asi el trazo se conserva y el perfil vuelve a
     * mandar sobre la silueta.
     */
    function reprocesarPerfilMascara(fuente, aw, ah) {
        const firma = firmaPerfilMascara();
        if (!ESTADO.mascaraFinal || firma === ESTADO.perfilAplicado) return true;
        const bw = ESTADO.baseAncho, bh = ESTADO.baseAlto;
        const crudo8 = ESTADO.baseCruda;
        const actual = ESTADO.mascara;
        const baseAnterior = ESTADO.alfaIA;
        const cajaBase = ESTADO.cajaBase;
        if (!fuente || !(aw > 0) || !(ah > 0) || !crudo8
            || !(bw > 0) || !(bh > 0) || crudo8.length !== bw * bh
            || !cajaBase || !actual || actual.length !== aw * ah
            || !baseAnterior || baseAnterior.length !== aw * ah) return false;

        try {
            const crudo = new Float32Array(crudo8.length);
            for (let i = 0; i < crudo.length; i++) crudo[i] = crudo8[i] / 255;
            const lienzo = componerRecorte(crudo, bw, bh, fuente, aw, ah, cajaBase, false);
            const nuevaBase = alfaDesdeLienzo(lienzo, aw, ah);
            const nueva = new Float32Array(nuevaBase.length);
            for (let i = 0; i < nueva.length; i++) {
                const delta = actual[i] - baseAnterior[i];
                const v = nuevaBase[i] + delta;
                nueva[i] = v < 0 ? 0 : v > 1 ? 1 : v;
            }
            ESTADO.mascara = nueva;
            ESTADO.mascaraAncho = aw;
            ESTADO.mascaraAlto = ah;
            ESTADO.mascaraFinal = true;
            ESTADO.caja = { ox: 0, oy: 0, dw: aw, dh: ah };
            ESTADO.alfaIA = nuevaBase;
            ESTADO.perfilAplicado = firma;
            RETOQUE.capasClave = '';
            RETOQUE.capasSucias = true;
            RETOQUE.capaRecorte = null;
            RETOQUE.capaMascara = null;
            RETOQUE.mascaraClave = '';
            historialRebasarPerfil(nuevaBase, baseAnterior);
            return true;
        } catch (e) {
            ESTADO.ultimoError = e;
            return false;
        }
    }

    function ajustarBorde(clave, valor) {
        const v = Math.max(0, Math.min(1, Number(valor)));
        // 'recomponer' no cambia ningun parametro: es la via para que el retoque
        // refresque el recorte tras alterar la mascara, sin tocar BORDE ni
        // SUAVIZADO. Sin aceptarla aqui, el pincel no tendria forma de
        // actualizar lo que el cliente ve.
        if (clave === 'borde') CFG.BORDE = v;
        else if (clave === 'suavizado') CFG.SUAVIZADO = v;
        // 'defringe' es color, no silueta: entra por la misma via porque se
        // recompone el recorte entero y la salida tiene que salir con el
        // borde desmechado. Ver `defringueEn`.
        else if (clave === 'defringe') CFG.DEFRINGE = v;
        else if (clave !== 'recomponer') return false;

        // El valor SI se guarda aunque aun no haya recorte: asi el cliente ve
        // el numero movido y no Cree que el control esta roto.
        if (!ESTADO.mascara || !ESTADO.imagenOriginal || !ESTADO.imagenProcesada) return false;

        const original = ESTADO.imagenOriginal;
        const elemento = original && original.getElement && original.getElement();
        // Se recompone desde la COPIA de la original, no desde el item. El item
        // ya tiene el recorte puesto (el cambio fue en el sitio), asi que leerlo
        // como original no solo no restaura: no puede, los pixeles no estan.
        // Ver la nota de `ESTADO.lienzoOriginal` en `quitarFondo`.
        const fuente = ESTADO.lienzoOriginal || elemento;
        if (!fuente) return false;

        const { aw, ah } = ESTADO.lienzoTrabajo;
        // El destino es el item VIVO, no la referencia guardada: ver
        // `resolverItemVivo`. Ademas se refresca la referencia para que las
        // siguientes llamadas no vuelvan a la pieza suelta.
        const procesada = resolverItemVivo();
        if (!procesada) return false;
        ESTADO.imagenProcesada = procesada;
        ESTADO.rasterOriginal = procesada;

        // Serializado: arrastrar el control dispara decenas de eventos y cada
        // uno recomponia a la vez. Con una foto grande eso congelaba el lienzo
        // y el cliente perdia el hilo. Ahora se encola y se procesa de a uno.
        ESTADO.pendientes = (ESTADO.pendientes || 0) + 1;
        if (ESTADO.recomponiendo) return true;

        const fusion = fusionEditActual();
        if (fusion && fusion.active !== procesada) return false;
        const procesar = () => {
            if (!ESTADO.pendientes) return;
            ESTADO.pendientes--;
            ESTADO.recomponiendo = true;
            try {
                if (fusion && !fusionSigueViva(fusion, procesada)) {
                    ESTADO.pendientes = 0;
                    ESTADO.recomponiendo = false;
                    return;
                }
                if (!reprocesarPerfilMascara(fuente, aw, ah) && ESTADO.mascaraFinal) {
                    ESTADO.ultimoError = new Error('No se pudo recalcular el perfil sobre la máscara original.');
                }
                const lienzo = componerRecorte(
                    ESTADO.mascara, ESTADO.mascaraAncho, ESTADO.mascaraAlto, fuente, aw, ah,
                    ESTADO.caja, ESTADO.mascaraFinal);
                // Transfer the canvas reference directly. Reading .source or
                // calling toDataURL here serialized the full image on the UI.
                asignarFuenteRaster(procesada, componerCalidad(lienzo, fuente, aw, ah));
                if (fusion) {
                    window.EKKO_FUSION_EDIT.markDirty();
                    seleccionarResultado(procesada, fusion);
                }
            } catch (e) {
                ESTADO.ultimoError = e;
            } finally {
                ESTADO.recomponiendo = false;
                procesar();
            }
        };
        procesar();
        return true;
    }

    EKKO.BackgroundRemover = {
        quitarFondo,
        // La seleccion completa en cadena (varias imagenes a la vez).
        loteQuitarFondo,
        deshacer,
        precargar,
        alProgresar,
        ajustarBorde,
        abrirRetoque,
        elegirPincel,
        modoAsistido,
        modoManual,
        verLoQuitado,
        pintarPincel,
        deshacerRetoque,
        rehacerRetoque,
        cerrarRetoque,
        // Salida profesional (PNG con alfa / JPG con fondo).
        exportarRecorte,
        // Lectura para el banco de medicion: cuanto mide el recorte final y
        // cuanto mide SIN el margen transparente. No escribe nada.
        medirRecorte: () => {
            const c = lienzoRecorteFinal();
            if (!c) return null;
            const caja = cajaAlfa();
            return {
                ancho: c.width,
                alto: c.height,
                caja: caja ? {
                    x0: Math.round(caja.x0 * c.width),
                    y0: Math.round(caja.y0 * c.height),
                    w: Math.max(1, Math.round((caja.x1 - caja.x0) * c.width)),
                    h: Math.max(1, Math.round((caja.y1 - caja.y0) * c.height))
                } : null
            };
        },
        estadoRetoque: () => ({
            activo: RETOQUE.activo,
            modo: RETOQUE.modo,
            manual: RETOQUE.manual,
            radio: RETOQUE.radio,
            verQuitado: RETOQUE.verQuitado,
            // Zoom de la ventana (1 = encaje; 24 = maximo) y desplazamiento.
            // Se expone para poder MEDIRLO en los bancos, no para la UI.
            zoom: RETOQUE.zoomVentana || 1,
            pan: { ...(RETOQUE.panVentana || { x: 0, y: 0 }) },
            // Historial: `pasos` es cuantos estados hay y `paso` en cual se
            // esta. Deshacer se puede mientras `paso > 0` y Rehacer mientras
            // `paso < pasos - 1`.
            pasos: HISTORIAL.pasos.length + 1,
            paso: HISTORIAL.indice,
            // Sesion de edicion en curso (v11.31): sirve para medir en los
            // bancos que "Editar fondo" abrio la foto SELECCIONADA.
            sesionClave: ESTADO.claveSesion
        }),
        // LECTURA DEL DIAGNOSTICO. SOLO LEE, no escribe nada.
        //
        // Se agrega porque dos veces se perdio tiempo buscando un fallo que era
        // la MEDICION y no el codigo (ver "La leccion de esta sesion" en
        // ESTADO-QUITAR-FONDO.md): sin poder ver la mascara real no se puede
        // saber si un valor fuera de 0..1 existe de verdad o solo se supone.
        // `fueraDeRango` es el contador que delata un pincel o un relleno que
        // escribe 255 en una mascara que va de 0 a 1.
        //
        // NOTA al que siga: este bloque se rompio una vez por una variable
        // declarada como `partiales` y usada como `parciales`. Node y Chromium
        // tiraron ReferenceError y el archivo entero dejaba de cargar, con un
        // error que no senala ninguna de las dos palabras. Si se toca este
        // modulo, correr el chequeo de sintaxis antes de entregar.
        diagnosticoRetoque: () => {
            const m = ESTADO.mascara;
            let min = Infinity;
            let max = -Infinity;
            let fuera = 0;
            let suma = 0;
            let n = 0;
            let blandos = 0;
            if (m && m.length) {
                for (let i = 0; i < m.length; i++) {
                    const v = m[i];
                    if (v < min) min = v;
                    if (v > max) max = v;
                    if (v < 0 || v > 1) fuera++;
                    if (v > 0.004 && v < 0.996) blandos++;
                    suma = suma + v;
                    n = n + 1;
                }
            }
            if (n === 0) { min = 0; max = 0; }
            return {
                mascaraAncho: ESTADO.mascaraAncho,
                mascaraAlto: ESTADO.mascaraAlto,
                min: min,
                max: max,
                fueraDeRango: fuera,
                blandos: blandos,
                promedio: n ? suma / n : 0,
                lienzoTrabajo: ESTADO.lienzoTrabajo ? { ...ESTADO.lienzoTrabajo } : null,
                caja: ESTADO.caja ? { ...ESTADO.caja } : null,
                ventanaCaja: ESTADO.ventanaCaja ? { ...ESTADO.ventanaCaja } : null,
                zoomVentana: RETOQUE.zoomVentana || 1,
                panVentana: { ...(RETOQUE.panVentana || { x: 0, y: 0 }) },
                ultimoError: ESTADO.ultimoError ? String(ESTADO.ultimoError && ESTADO.ultimoError.message || ESTADO.ultimoError) : null
            };
        },
        estado: () => ({
            listo: ESTADO.listo,
            cargando: ESTADO.cargando,
            fase: ESTADO.fase,
            progreso: ESTADO.progreso
        }),
        config: CFG
    };

    /**
     * Estilos de la TIRA DE LOTE (v11.36-C).
     *
     * Van inyectados desde el modulo y no en `styles.css` a proposito:
     * `styles.css` lo edita el cliente en paralelo y es un archivo espejo del
     * guardia (se sobrescribe con la version del remoto). Lo que es de esta
     * ventana viaja con la ventana.
     */
    function inyectarEstilosTira() {
        if (document.getElementById('ekko-estilos-tira')) return;
        const st = document.createElement('style');
        st.id = 'ekko-estilos-tira';
        st.textContent = [
            '.vfond__tira{display:flex;gap:6px;overflow-x:auto;overflow-y:hidden;padding:0 0 2px;scrollbar-width:thin}',
            '.vfond__tira[hidden]{display:none !important}',
            '.vfond__tira-item{flex:0 0 auto;width:46px;height:46px;padding:0;border:1px solid rgba(255,255,255,.14);border-radius:8px;background:#1e222a;overflow:hidden;cursor:pointer}',
            '.vfond__tira-item img{width:100%;height:100%;object-fit:cover;display:block}',
            '.vfond__tira-item:hover{border-color:rgba(255,255,255,.34)}',
            '.vfond__tira-item.is-activo{border-color:#6d5cf0;box-shadow:inset 0 0 0 2px rgba(109,92,240,.45)}',
            '.vfond__tira-item:focus-visible{outline:2px solid #7aa7ff;outline-offset:1px}'
        ].join('');
        document.head.appendChild(st);
    }

    /** Estilos de la VISTA PREVIA DE SALIDA (v11.36-D). Mismo motivo que la
        tira: `styles.css` es espejo del guardia y lo que es de esta ventana
        viaja con la ventana. */
    function inyectarEstilosSalida() {
        if (document.getElementById('ekko-estilos-salida')) return;
        const st = document.createElement('style');
        st.id = 'ekko-estilos-salida';
        st.textContent = [
            '.vfond__salida{display:grid;gap:5px;margin:0 0 8px}',
            '.vfond__salida[hidden]{display:none !important}',
            '.vfond__salida-caja{display:grid;place-items:center;max-height:132px;overflow:hidden;' +
                'border:1px solid rgba(255,255,255,.14);border-radius:8px;background-color:#20242c;' +
                'background-image:conic-gradient(#2a2f38 0 25%,#20242c 0 50%,#2a2f38 0 75%,#20242c 0);' +
                'background-size:16px 16px}',
            '.vfond__salida-caja img{max-width:100%;max-height:132px;display:block}',
            '.vfond__salida-datos{font:500 11px/1.3 system-ui,sans-serif;color:#9aa6b2;text-align:center}'
        ].join('');
        document.head.appendChild(st);
    }

    // Botón contextual: sustituye el alert() por un mensaje en la barra.
    document.addEventListener('DOMContentLoaded', function () {
        const btn = document.getElementById('btnCtxRemoveBg');
        const btnBarra = document.querySelector('[data-fusion-btn="removeBg"]');
        const aviso = document.createElement('div');
        aviso.id = 'ekko-bg-aviso';
        aviso.style.cssText = 'position:fixed;left:50%;bottom:22px;transform:translateX(-50%);' +
            'background:#111827;color:#f9fafb;padding:10px 16px;border-radius:10px;' +
            'font:500 13px/1.35 system-ui,sans-serif;z-index:99999;display:none;' +
            'box-shadow:0 10px 30px rgba(0,0,0,.35);max-width:min(520px,92vw)';
        document.body.appendChild(aviso);
        const barra = document.getElementById('pro-progress-bg');
        if (barra) {
            barra.style.cssText = 'height:5px;background:#e5e7eb;border-radius:3px;overflow:hidden;margin-top:8px';
            const relleno = document.createElement('div');
            relleno.style.cssText = 'height:100%;width:0;background:#7c3aed;transition:width .18s';
            barra.appendChild(relleno);
        }

        alProgresar(ev => {
            if (!aviso.style) return;
            if (ev.fase === 'error') {
                aviso.textContent = '⚠️ ' + ev.detalle;
                aviso.style.display = 'block';
                if (barra) barra.style.display = 'none';
                // 9 s: con 5,2 s el mensaje se borraba antes de que el cliente
                // -que en ese momento mira la foto, no el pie de pantalla-
                // llegara a leerlo, y solo veia que "no paso nada".
                setTimeout(() => { aviso.style.display = 'none'; }, 9000);
                return;
            }
            if (ev.fase === 'listo') {
                aviso.textContent = '✅ Fondo eliminado';
                aviso.style.display = 'block';
                setTimeout(() => { aviso.style.display = 'none'; }, 2200);
            } else {
                const pct = ev.total > 0 ? Math.round(ev.carga / ev.total * 100) + '%' : '';
                aviso.textContent = 'Quitar fondo: ' + (ev.detalle || ev.fase) + ' ' + pct;
                aviso.style.display = 'block';
            }
            if (barra) {
                barra.style.display = ev.fase === 'listo' || ev.fase === 'error' ? 'none' : 'block';
                const rel = barra.querySelector('div');
                if (rel) rel.style.width = Math.round((ev.progreso || 0) * 100) + '%';
            }
        });

        const ejecutar = async () => {
            const fusion = fusionEditActual();
            const sel = (fusion ? [fusion.active] : (paper.project.selectedItems || [])).filter(Boolean);
            if (!sel.length) {
                aviso.textContent = '⚠️ Seleccioná primero una imagen';
                aviso.style.display = 'block';
                setTimeout(() => { aviso.style.display = 'none'; }, 2600);
                return;
            }
            // Toda la seleccion, no la primera imagen: con varias fotos el
            // lote las recorta de a una (ver `loteQuitarFondo`). Antes este
            // boton buscaba UN Raster y con dos imagenes cargadas solo
            // procesaba la primera; ademas, si la eleccion era un grupo
            // envoltorio, `instanceof paper.Raster` no daba ninguno y el boton
            // avisaba "selecciona una imagen" aunque la hubiera.
            try { await EKKO.BackgroundRemover.loteQuitarFondo(sel); }
            catch (_) { /* el aviso ya muestra el error */ }
        };
        // index.html historically also has inline onclick on the top button.
        // Remove that property at runtime so this module owns exactly one route.
        if (btnBarra) btnBarra.removeAttribute('onclick');
        if (btn && !btn.__ekkoRemoveBgWired) {
            btn.__ekkoRemoveBgWired = true;
            btn.addEventListener('click', ejecutar);
        }
        if (btnBarra && !btnBarra.__ekkoRemoveBgWired) {
            btnBarra.__ekkoRemoveBgWired = true;
            btnBarra.addEventListener('click', ejecutar);
        }
    });

    /* =====================================================================
       RETOQUE CON PINCELES
       ---------------------------------------------------------------------
       La IA acierta casi siempre, pero en una foto con bigotes, pelo o
       un carton con los bordes rotos siempre queda algo por corregir. Sin
       esto el cliente tiene dos salidas: aceptar un recorte con errores o
       empezar de cero.

       Se trabaja sobre la MASCARA que la IA ya guardo, no sobre los pixeles
       de la imagen. Ventaja: no hay que volver a inferir, y mover BORDE o
       SUAVIZADO mas tarde sigue funcionando sobre el mismo recorte.

       Por eso "Deshacer" devuelve la mascara original: el cliente puede
       retocar, arrepentirse y volver al resultado de la IA sin recalcular.
       ===================================================================== */

    // Zoom de la ventana de edicion, RELATIVO AL ENCAJE (zoom 1 = la foto
    // entra completa). 24x deja cada pixel de la foto en ~15 px de pantalla
    // con la foto de referencia: suficiente para pelo y detalles minimos.
    // Antes el techo era 8x y el cliente no llegaba al detalle.
    const ZOOM_MIN = 1;
    const ZOOM_MAX = 24;

    const RETOQUE = {
        activo: false,
        modo: 'borrar',        // 'borrar' quita, 'restaurar' devuelve
        radio: 25,
        // La copia de la mascara de la IA, para el boton *Deshacer*.
        //
        // MEDIDO, y era un fallo de fondo: era `Uint8ClampedArray`, y esa clase
        // convierte cada valor al ENTERO mas cercano. La mascara va de 0 a 1 en
        // coma flotante, asi que al copiarla todo 0.73 se convertible en 1 y
        // todo 0.21 en 0: la mascara entera quedaba BINARIA.
        //
        // MEDIDO en el banco: tras un Deshacer, los pixeles de alfa parciales
        // (los que hacen el borde suave) pasaban de 7241 a CERO. O sea que
        // deshacia el recorte y de paso devolvia la mascara escalonada, que es
        // justo lo que se estaba trying de arreglar.
        //
        // Ahora es Float32Array, que copia el valor tal cual. El nombre
        // `original` se conserva; lo que cambia es el tipo.
        original: null,        // Float32Array con la mascara de la IA, intacta
        capa: null,            // canvas de trabajo
        puntero: false,

        // --- Modo Asistido / Manual (estructura de "Edit Cutout") ---
        //
        // manual=false: un toque y la zona se elige sola por color (asistido).
        // manual=true:  se pinta con el pincel del tamaño que se elija.
        //
        // Arranca en ASISTIDO: es lo que pidio el cliente. Manual queda a un
        // clic y con atajo de teclado.
        manual: false,
        // Pintar solo se permite en manual: en asistido el puntero no debe
        // pintar, porque el cliente quiere "marcar" una zona, no hacer un rayado.
        permitirPintado: true,
        // Intensidad con que el modo asistido decide que dos pixeles son "lo
        // mismo". El fondo de una foto suele ser UNIFORME, asi que con una
        // tolerancia alta un solo toque repone el fondo entero de una vez
        // (medido: 673.604 pixeles de golpe), y eso no es retocar una cabeza
        // comida, es deshacer el trabajo del cliente de un saque.
        tolerancia: 62,
        // RETIRADO (v11.29): el alcance del toque vivo ahora es
        // `RETOQUE.radio` (la ventana de muestreo del color); la zona
        // detectada ya no depende de un disco de radio fijo. El campo queda
        // para no romper lecturas viejas, pero nadie lo usa.
        alcance: 143,
        // Colores de la foto a la resolucion de la mascara. Se calculan una
        // sola vez por imagen (la foto no cambia mientras se retoquea) y son
        // lo que permite que el modo asistido mire la imagen y no solo el
        // recorte.
        colorGrid: null,
        colorClave: '',
        // "Ver lo que se quito": capa translucida sobre lo que ya quedo
        // transparente, para poder precisar que restaurar.
        verQuitado: false,
        // Capa CACHEADAS de la vista previa, a resolucion de trabajo:
        //   `capaRecorte` = foto con la alfa aplicada (lo que queda)
        //
        // Antes la vista se armaba de dos maneras: durante el arrastre con la
        // mascara cruda y al soltar con la composicion refinada. Ese cambio de
        // camino hacia que TODO el contorno se redibujara al soltar un punto,
        // y el cliente lo leia como "el manual restaura/borra cosas que no
        // pinte". Con la capa cacheada la vista es SIEMPRE la misma; el
        // pincel solo actualiza su circulo (ver `pintarPincel`).
        //
        // El "velo blanco" que habia antes se elimino: ahora lo quitado se
        // muestra con el tablero de transparencia + un fantasma de la foto
        // original, que es la senal universal de "aca no hay imagen".
        capaRecorte: null,
        capasClave: '',
        capasSucias: true,
        // --- Como se MUESTRA la edicion (no cambia el arte, solo el dibujo) ---
        //   'compuesto' = tablero de transparencia + recorte: lo que se graba.
        //   'mascara'   = la alfa en blanco y negro, como la mascara rapida de
        //                 los editores de retoque (blanco = queda, negro = se va). Es la unica
        //                 vista con la que se puede juzgar un pelo fino o un
        //                 borde sucio, porque el ojo no tiene que adivinar la
        //                 transparencia contra un cuadriculado.
        //   'original'  = la foto sin recortar, para comparar A/B sin cerrar la
        //                 ventana ni volver a quitar el fondo.
        //   'comparar'  = las dos a la vez, separadas por una linea que el
        //                 cliente arrastra (recorte a la izquierda, original a
        //                 la derecha). Es el "swipe" de comparación de las apps
        //                 de retoque.
        vista: 'compuesto',
        // Posicion de esa linea, de 0 a 1 sobre el rectangulo de la FOTO (no
        // sobre la ventana): asi no se mueve al hacer zoom ni al paneo.
        split: 0.5,
        // Espera de la miniatura de Salida: componer a resolucion natural en
        // cada pointermove trabaria el pincel.
        salidaTimer: 0,
        // Capa de la vista 'mascara'. Se construye AL ENTRAR en esa vista y se
        // descarta al salir: una capa mas a resolucion de trabajo (una 1600x1200
        // son ~7,7 MB) no vale la pena mientras se trabaja en compuesto.
        capaMascara: null,
        mascaraClave: '',
        // Clave de la sesion que se esta reconstruyendo desde el almacen. Dos
        // clics seguidos en "Editar Fondo" disparian dos lecturas de la misma
        // foto y la segunda abria la ventana con el estado a medio montar.
        recargando: null,
        // Zoom PROPIO de la ventana de edicion. No toca `paper.view` a
        // proposito: si tocara el del editor se moveria todo el mockup y se
        // romperia el encuadre. El tamanio del pincel ya se ajusta con su
        // control, asi que la rueda queda libre para el zoom, que es lo que
        // sirve para trabajar detalle fino.
        zoomVentana: 1,
        panVentana: { x: 0, y: 0 },
    };

    /**
     * HISTORIAL del retoque: deshacer y rehacer ACCION POR ACCION.
     *
     * Los editores de retoque no deshacen "todo el retoque": retroceden UN paso
     * por vez. EKKO solo tenia un boton que volvia de golpe al recorte de la
     * IA, asi que un trazo mal dado obligaba a perder todos los anteriores.
     *
     * COMO SE GUARDA (esto cambio con el retoque a resolucion de trabajo):
     *
     *   Antes cada paso era una copia completa de la mascara. Con la mascara
     *   de 320 (0,4 MB) eso era barato, pero ahora la mascara es la de trabajo
     *   (900x1600 = 5,8 MB) y 40 copias serian 230 MB: en la maquina del
     *   cliente se comia la memoria. Ahora cada paso guarda SOLO el recuadro
     *   que cambio, con sus valores antes y despues. Un trazo ocupa unos pocos
     *   KB y se conservan los 40 pasos de siempre.
     *
     *   `base` es el estado 0 (la IA ya procesada) y `pasos[k]` es la
     *   transicion del estado k al k+1:
     *     - Deshacer desde j aplica `pasos[j-1].antes`
     *     - Rehacer desde j aplica `pasos[j].despues`
     *   Al pasarse de memoria se tira el paso MAS VIEJO, pero su efecto se
     *   absorbe en `base`, asi que el estado 0 sigue siendo coherente.
     */
    const HISTORIAL = {
        base: null,           // Float32Array: estado 0
        pasos: [],            // [{ x0, y0, w, h, antes, despues }]
        indice: 0,            // estado actual (0 = base)
        ultimo: null,         // copia de la mascara en el estado actual
        LIMITE_PASOS: 40,
        LIMITE_BYTES: 48 * 1024 * 1024,
    };

    function imagenEnRetoque() {
        const fusion = fusionEditActual();
        if (fusion) return fusion.active;
        const seleccion = Array.isArray(window.selectedItems) && window.selectedItems.length
            ? window.selectedItems
            : (window.selectedItem ? [window.selectedItem] : []);
        // v11.32 (2026-10-28): EL RECORTE YA HECHO GANA. La barra muestra
        // "Editar Fondo" si AL MENOS un seleccionado tiene recorte, y con
        // una seleccion mixta (1 recorte + 1 imagen con fondo) ESTA funcion
        // debe devolver el marcado, no el primer raster crudo: antes el
        // pincel se frenaba en el sin recorte y abrirRetoque sacaba el
        // aviso equivocado. Sin recorte en la seleccion queda el primer
        // raster: abrirRetoque lo rechaza con su aviso, igual que siempre.
        let primero = null;
        let marcado = null;
        // Un item de FONDO (el grupo que se inserta detras del recorte) nunca es
        // la imagen que se edita: si el cliente lo tiene seleccionado, la
        // ventana abriria el raster del fondo en vez del sujeto.
        const esFondo = (it) => {
            let n = it;
            for (let i = 0; n && i < 4; i++) {
                if (n.data && n.data.ekkoFondoPara) return true;
                n = n.parent;
            }
            return false;
        };
        const tomar = r => {
            if (!r || !r.project) return;
            if (esFondo(r)) return;
            if (!primero) primero = r;
            if (!marcado && r.data && r.data.quitarFondoIA) marcado = r;
        };
        for (const item of seleccion) {
            if (marcado) break;
            try { if (item instanceof paper.Raster) tomar(item); } catch (_) {}
            if (marcado) break;
            // La app envuelve la pieza: se baja hasta el Raster de adentro.
            const pila = item && item.children ? [...item.children] : [];
            while (pila.length) {
                const c = pila.shift();
                try { if (c instanceof paper.Raster) tomar(c); } catch (_) { continue; }
                if (marcado) break;
                if (c && c.children) pila.push(...c.children);
            }
        }
        return marcado || primero || ESTADO.imagenProcesada || null;
    }

    /**
     * Elige el modo del pincel y deja el retoque activo.
     *
     * Es la UNICA via para cambiar de modo. Antes el puente de comandos y los
     * botones del panel activaban el pincel por separado: el puente ejecutaba
     * un marcado por CSS DESPUES de que este modulo ya lo hubiera hecho, y el
     * segundo marcado pisaba al primero dejando RETOQUE.activo en false. El
     * boton quedaba resaltado pero el lienzo no recibia el trazo.
     */
    function elegirPincel(modo) {
        if (!abrirRetoque()) return false;
        RETOQUE.modo = modo === 'restaurar' ? 'restaurar' : 'borrar';
        RETOQUE.activo = true;
        marcarPincelActivo();
        // Se repinta al cambiar de herramienta para que el cursor y la vista
        // queden sincronizados. El boton de la ventana ya lo hacia, pero este
        // camino (el que usa el panel flotante) NO: al cambiar de pincel desde
        // el panel, la vista se quedaba con el estado anterior hasta el
        // siguiente trazo.
        try { pintarLienzoVentana(); }
        catch (e) {
            ESTADO.ultimoError = e;
            console.warn('[EKKO RETOQUE] no se pudo repintar al elegir pincel:', e);
        }
        return true;
    }

    /**
     * Cambia entre Asistido y Manual desde fuera (lo usa el panel de
     * parametros y el atajo de teclado).
     */
    function ponerModoRetoque(manual) {
        if (!abrirRetoque()) return false;
        RETOQUE.manual = !!manual;
        marcarPincelActivo();
        return true;
    }

    /** Enciende o apaga el tinte de lo que se quito. */
    function verLoQuitado(encendido) {
        if (!ESTADO.imagenProcesada || !ESTADO.mascara) return false;
        RETOQUE.verQuitado = !!encendido;
        marcarVerQuitado();
        dibujarCapaQuitado();
        return true;
    }

    /** El boton de tinte refleja SIEMPRE el estado real, no al reves. */
    function marcarVerQuitado() {
        const vq = document.getElementById('ver-quitado');
        if (!vq) return;
        vq.classList.toggle('is-activo', !!RETOQUE.verQuitado);
        vq.setAttribute('aria-pressed', RETOQUE.verQuitado ? 'true' : 'false');
    }

    /**
     * Vista de la ventana: Compuesto / Mascara / Original.
     *
     * Es solo como se MUESTRA el estado, no el estado: el pincel, el historial
     * y el recorte final son exactamente los mismos en las tres vistas. En
     * Mascara se descarta la capa cacheada al salir, que es la unica que
     * cuesta memoria.
     */
    function ponerVista(nueva) {
        const vistas = ['compuesto', 'mascara', 'original', 'comparar'];
        RETOQUE.vista = vistas.indexOf(nueva) >= 0 ? nueva : 'compuesto';
        if (RETOQUE.vista !== 'mascara') {
            RETOQUE.capaMascara = null;
            RETOQUE.mascaraClave = '';
        }
        marcarVistaActiva();
        try { pintarLienzoVentana(); }
        catch (e) { ESTADO.ultimoError = e; }
        return true;
    }

    function marcarVistaActiva() {
        const botones = [
            ['vista-compuesto', 'compuesto'],
            ['vista-mascara', 'mascara'],
            ['vista-original', 'original'],
            ['vista-comparar', 'comparar']
        ];
        for (const [id, clave] of botones) {
            const el = document.getElementById(id);
            if (!el) continue;
            const on = RETOQUE.vista === clave;
            el.classList.toggle('is-activo', on);
            el.setAttribute('aria-pressed', on ? 'true' : 'false');
        }
    }

    /** Numbero de zoom de la ventana: el deslizador y el numero dicen lo mismo. */
    function marcarZoom() {
        const z = RETOQUE.zoomVentana || 1;
        const et = document.getElementById('valor-zoom-ventana');
        if (et) et.textContent = Math.round(z * 100) + '%';
        const pista = document.getElementById('zoom-pista');
        if (pista) pista.value = String(Math.round(z * 100));
    }

    /** Abre el panel de retoque. El recorte ya tiene que estar hecho. */
    /**
     * Vista de edicion: la foto ocupa la pantalla y solo quedan las
     * herramientas.
     *
     * Se guarda la vista previa para devolverla exactamente al salir con
     * "Listo": si el cliente cierra sin querer, el editor no queda movido.
     */
    function entrarEnVistaCompleta() {
        if (RETOQUE.vistaGuardada) return;
        try {
            const r = imagenEnRetoque() || ESTADO.imagenProcesada;
            if (!r || !paper.view) return;
            const b = r.getBounds();
            if (!b || !(b.width > 0) || !(b.height > 0)) return;
            if (![b.x, b.y, b.width, b.height].every(Number.isFinite)) return;

            RETOQUE.vistaGuardada = {
                center: paper.view.center.clone(),
                zoom: paper.view.zoom
            };
            const vs = paper.view.viewSize;
            const margen = 1.08;                       // aire alrededor
            const z = Math.min(vs.width / (b.width * margen), vs.height / (b.height * margen));
            paper.view.zoom = Math.max(0.05, Math.min(40, z));
            paper.view.center = b.center;
            paper.view.update();
        } catch (e) { ESTADO.ultimoError = e; }
    }

    function salirDeVistaCompleta() {
        const v = RETOQUE.vistaGuardada;
        RETOQUE.vistaGuardada = null;
        if (!v || !paper.view) return;
        try {
            paper.view.center = v.center;
            paper.view.zoom = v.zoom;
            paper.view.update();
        } catch (_) {}
    }

    // Modo Asistido: tocas una zona y se selecciona sola.
    function modoAsistido() { return ponerModoRetoque(false); }

    // Modo Manual: pintás con el pincel del tamaño que elijas.
    function modoManual() { return ponerModoRetoque(true); }

    /**
     * Zoom de la ventana de edicion.
     *
     * La rueda hace zoom y el arrastre con Alt, con el boton central o con
     * ESPACIO apretado desplaza. El zoom ancla en el punto donde esta el
     * puntero, que es lo que se necesita para detalle fino: uno acerca justo
     * la zona que quiere corregir.
     *
     * No toca `paper.view`: el encuadre del editor y del mockup queda intacto.
     */
    function zoomEn(ev, factor) {
        const cv = document.getElementById('lienzo-editar-fondo');
        const caja = ESTADO.ventanaCaja;
        if (!cv || !caja || !caja.esc) return;
        const pan = RETOQUE.panVentana || { x: 0, y: 0 };
        const antes = RETOQUE.zoomVentana || 1;
        const despues = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, antes * factor));
        if (despues === antes) return;
        const rc = cv.getBoundingClientRect();
        // Punto de la imagen bajo el puntero, para que no se mueva al zoomear.
        const px = (ev.clientX - rc.left - caja.ox) / caja.esc;
        const py = (ev.clientY - rc.top - caja.oy) / caja.esc;
        RETOQUE.zoomVentana = despues;
        pintarLienzoVentana();
        const c2 = ESTADO.ventanaCaja;
        if (c2) {
            RETOQUE.panVentana = {
                x: pan.x + (ev.clientX - rc.left - (c2.ox + px * c2.esc)),
                y: pan.y + (ev.clientY - rc.top - (c2.oy + py * c2.esc))
            };
            pintarLienzoVentana();
        }
        marcarZoom();
        actualizarCursor();
    }

    /**
     * Clave de validez de las capas cacheadas. Si cambia el tamaño de la
     * mascara o del lienzo, hay que reconstruirlas.
     */
    function claveCapas() {
        const aw = ESTADO.lienzoTrabajo ? ESTADO.lienzoTrabajo.aw : 0;
        const ah = ESTADO.lienzoTrabajo ? ESTADO.lienzoTrabajo.ah : 0;
        // DEFRINGE entra en la clave porque cambia PIXELES de la capa, no solo
        // la mascara: sin el numero, al mover el control "Halo" la capa cacheada
        // seguiria mostrando el color viejo y el deslizador no daria senal.
        return ESTADO.tokenImagen + '@' + aw + 'x' + ah + '|' + ESTADO.mascaraAncho + 'x' + ESTADO.mascaraAlto +
            '|' + (ESTADO.mascaraFinal ? 'final' : 'modelo') + '|d' + (CFG.DEFRINGE || 0);
    }

    /**
     * Reconstruye la capa cacheada de la vista previa a resolucion de trabajo:
     *
     *   capaRecorte = foto con la alfa aplicada (lo que queda)
     *
     * El resto de la vista (tablero de transparencia + fantasma de la foto)
     * se dibuja directo en `pintarLienzoVentana`: no hace falta otra capa.
     *
     * Se recalcula al abrir, al deshacer y al soltar el pincel. Mientras se
     * arrastra NO se reconstruye: `pintarPincel` actualiza solo su circulo.
     */
    function reconstruirCapas() {
        const aw = ESTADO.lienzoTrabajo ? ESTADO.lienzoTrabajo.aw : 0;
        const ah = ESTADO.lienzoTrabajo ? ESTADO.lienzoTrabajo.ah : 0;
        if (!(aw > 0) || !(ah > 0) || !ESTADO.mascara) return false;
        const r = imagenEnRetoque() || ESTADO.imagenProcesada;
        const ref = ESTADO.imagenOriginal || r;
        const src = ESTADO.lienzoOriginal || (ref && ref.getElement && ref.getElement());
        if (!src) return false;
        try {
            RETOQUE.capaRecorte = componerRecorte(
                ESTADO.mascara, ESTADO.mascaraAncho, ESTADO.mascaraAlto,
                src, aw, ah, ESTADO.caja, ESTADO.mascaraFinal);
            // La vista previa se defringe IGUAL que la salida. Sin esto el
            // control "Halo" movia el numero y el cliente no veia nada en la
            // ventana, que es exactamente el "control muerto" de la cinta.
            try { defringueEn(RETOQUE.capaRecorte, src, aw, ah, CFG.DEFRINGE || 0); }
            catch (e) { ESTADO.ultimoError = e; }
            RETOQUE.capasClave = claveCapas();
            RETOQUE.capasSucias = false;
            // La capa de mascara se descarta: su contenido sale de la MISMA
            // `ESTADO.mascara`, asi que la vista la reconstruye sola si hace
            // falta. Dejarla vieja mostraria una mascara que no coincide con
            // el recorte que se esta viendo.
            RETOQUE.capaMascara = null;
            return true;
        } catch (e) {
            ESTADO.ultimoError = e;
            RETOQUE.capaRecorte = null;
            return false;
        }
    }

    /**
     * Actualiza en la capa cacheada SOLO el recuadro que acaba de pintar el
     * pincel. La alfa sale del mismo valor de mascara, asi que sigue
     * coincidiendo con una reconstruccion completa.
     */
    function actualizarCapasEn(x0, y0, x1, y1) {
        const capa = RETOQUE.capaRecorte;
        const w = ESTADO.mascaraAncho, h = ESTADO.mascaraAlto;
        if (!capa || RETOQUE.capasSucias) return;
        if (capa.width !== w || capa.height !== h) return;
        const bw = x1 - x0, bh = y1 - y0;
        if (!(bw > 0) || !(bh > 0)) return;
        try {
            const cctx = capa.getContext('2d', { willReadFrequently: true });

            // El canvas 2D NO conserva el color de los pixeles transparentes:
            // al consultarlos devuelve 0,0,0. Si solo se cambia la alfa al
            // restaurar, lo restaurado sale NEGRO. MEDIDO en `banco-vista`:
            // el punto restaurado daba (0,0,0) en vez del color de la foto.
            //
            // Se repinta el RGB desde la foto ORIGINAL en el recuadro del
            // pincel antes de aplicar la alfa. Es barato (el recuadro es el
            // circulo pintado) y el RGB del recorte es la misma foto: el
            // matteado y el refinado solo tocan la alfa.
            const r = imagenEnRetoque() || ESTADO.imagenProcesada;
            const ref = ESTADO.imagenOriginal || r;
            const src = ESTADO.lienzoOriginal || (ref && ref.getElement && ref.getElement());
            const natW = src && (src.naturalWidth || src.width);
            const natH = src && (src.naturalHeight || src.height);
            if (src && natW > 0 && natH > 0) {
                cctx.drawImage(
                    src,
                    (x0 / w) * natW, (y0 / h) * natH,
                    (bw / w) * natW, (bh / h) * natH,
                    x0, y0, bw, bh);
            }

            const ci = cctx.getImageData(x0, y0, bw, bh);
            for (let y = 0; y < bh; y++) {
                for (let x = 0; x < bw; x++) {
                    const a = ESTADO.mascara[(y0 + y) * w + (x0 + x)];
                    const av = Math.max(0, Math.min(255, Math.round(a * 255)));
                    const o = (y * bw + x) * 4;
                    ci.data[o + 3] = av;
                }
            }
            cctx.putImageData(ci, x0, y0);

            // La capa de la vista Mascara se actualiza en el MISMO recuadro y
            // con el MISMO valor de alfa, para que las dos vistas nunca se
            // separen mientras se arrastra el pincel.
            const cm = RETOQUE.capaMascara;
            if (cm && RETOQUE.mascaraClave === claveCapas()
                && cm.width === w && cm.height === h) {
                try {
                    const mctx = cm.getContext('2d', { willReadFrequently: true });
                    const mi = mctx.createImageData(bw, bh);
                    for (let y = 0; y < bh; y++) {
                        for (let x = 0; x < bw; x++) {
                            const a = ESTADO.mascara[(y0 + y) * w + (x0 + x)];
                            const v = Math.max(0, Math.min(255, Math.round(a * 255)));
                            const o = (y * bw + x) * 4;
                            mi.data[o] = v; mi.data[o + 1] = v; mi.data[o + 2] = v;
                            mi.data[o + 3] = 255;
                        }
                    }
                    mctx.putImageData(mi, x0, y0);
                } catch (_) { RETOQUE.capaMascara = null; }
            }
        } catch (e) { ESTADO.ultimoError = e; }
    }

    /**
     * Capa de la vista Mascara: la alfa actual como imagen en blanco y negro.
     *
     * Blanco = se queda, negro = se va. Es la lectura directa del borde: en
     * compuesto el cuadriculado y el fantasma de la foto tapan la informacion
     * que hace falta para decidir si un pelo quedo bien cortado.
     *
     * Se arma a la resolucion de `ESTADO.mascara`, que dentro de la ventana ya
     * es la resolucion de trabajo (ver `mascaraATrabajo`), asi que ocupa el
     * mismo rectangulo que `capaRecorte` y se mapea igual.
     */
    function reconstruirCapaMascara() {
        const w = ESTADO.mascaraAncho, h = ESTADO.mascaraAlto;
        if (!(w > 0) || !(h > 0) || !ESTADO.mascara) return null;
        if (ESTADO.mascara.length !== w * h) return null;
        try {
            const c = document.createElement('canvas');
            c.width = w; c.height = h;
            const ctx = c.getContext('2d', { willReadFrequently: true });
            const img = ctx.createImageData(w, h);
            const d = img.data;
            const m = ESTADO.mascara;
            for (let i = 0, n = w * h; i < n; i++) {
                const v = Math.max(0, Math.min(255, Math.round(m[i] * 255)));
                const o = i * 4;
                d[o] = v; d[o + 1] = v; d[o + 2] = v; d[o + 3] = 255;
            }
            ctx.putImageData(img, 0, 0);
            RETOQUE.capaMascara = c;
            RETOQUE.mascaraClave = claveCapas();
            return c;
        } catch (e) {
            ESTADO.ultimoError = e;
            RETOQUE.capaMascara = null;
            return null;
        }
    }

    // Lienzo auxiliar del tinte "ver lo quitado". Se reutiliza y se dimensiona
    // al rectangulo VISIBLE de pantalla, no a la foto: a 24x el rectangulo de
    // la foto seria de decenas de megapixeles.
    let capaTinte = null;
    function lienzoTinte(anchoPx, altoPx) {
        const wPx = Math.max(1, Math.min(4096, Math.round(anchoPx)));
        const hPx = Math.max(1, Math.min(4096, Math.round(altoPx)));
        if (!capaTinte) capaTinte = document.createElement('canvas');
        if (capaTinte.width !== wPx || capaTinte.height !== hPx) {
            capaTinte.width = wPx; capaTinte.height = hPx;
        }
        return capaTinte;
    }

    // Tablero de transparencia de la ventana: cuadros claros, como el fondo
    // de transparencia de los editores graficos. Se genera UNA vez y se reutiliza; cada cuadro mide
    // TABLERO_CELDA px de PANTALLA, no de imagen, asi no cambia con el zoom.
    const TABLERO_CELDA = 10;
    const FANTASMA_ALFA = 0.38;
    let tableroCanvas = null;
    let tableroPatron = null;
    let tableroPatronCtx = null;
    function patronTablero(ctx) {
        if (!tableroCanvas) {
            tableroCanvas = document.createElement('canvas');
            tableroCanvas.width = TABLERO_CELDA * 2;
            tableroCanvas.height = TABLERO_CELDA * 2;
            const g = tableroCanvas.getContext('2d');
            g.fillStyle = '#e8ecf1';
            g.fillRect(0, 0, TABLERO_CELDA * 2, TABLERO_CELDA * 2);
            g.fillStyle = '#c6ccd4';
            g.fillRect(0, 0, TABLERO_CELDA, TABLERO_CELDA);
            g.fillRect(TABLERO_CELDA, TABLERO_CELDA, TABLERO_CELDA, TABLERO_CELDA);
        }
        if (!tableroPatron || tableroPatronCtx !== ctx) {
            tableroPatron = ctx.createPattern(tableroCanvas, 'repeat');
            tableroPatronCtx = ctx;
        }
        return tableroPatron;
    }

    /**
     * Dibuja la vista de edicion:
     *   fondo neutro en toda la ventana,
     *   tablero de transparencia + fantasma de la foto SOLO dentro de la foto,
     *   y encima el recorte real.
     *
     * El lienzo es PROPIO de la ventana y no toca `paper.view`: el encuadre
     * del editor y del mockup queda intacto mientras se retoca.
     */
    function pintarLienzoVentana(refinado) {
        const cv = document.getElementById('lienzo-editar-fondo');
        if (!cv) return;
        const ancho = cv.clientWidth, alto = cv.clientHeight;
        if (!(ancho > 0) || !(alto > 0)) return;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        if (cv.width !== Math.round(ancho * dpr) || cv.height !== Math.round(alto * dpr)) {
            cv.width = Math.round(ancho * dpr);
            cv.height = Math.round(alto * dpr);
        }
        const ctx = cv.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        // En el comparador el puntero es la linea: se avisa con el cursor.
        cv.style.cursor = ((RETOQUE.vista || 'compuesto') === 'comparar') ? 'ew-resize' : '';
        // Fondo NEUTRO de toda la ventana. Antes se limpiaba y quedaba a la
        // vista el fondo del editor: al hacer zoom se veia NEGRO alrededor de
        // la foto y el cliente lo confundia con "lo que borre". Ahora el
        // unico negro es el marco, siempre igual.
        ctx.fillStyle = '#0e1218';
        ctx.fillRect(0, 0, ancho, alto);

        const r = imagenEnRetoque() || ESTADO.imagenProcesada;
        if (!r) return;

        // Se dibuja la foto ORIGINAL, no el recorte.
        //
        // MEDIDO: con el recorte como fondo de contexto, la zona quitada ya no
        // tiene pixeles (es transparente) y se veia el fondo oscuro de la
        // ventana. El cliente pedia ver la foto con lo quitado DESVANECIDO, no
        // un agujero. Con la original de fondo, lo que quedo fuera se ve
        // apagado y el sujeto, arriba, con su color natural.
        const ref = ESTADO.imagenOriginal || r;
        const src = ESTADO.lienzoOriginal || (ref.getElement && ref.getElement());
        if (!src) return;

        const natW = src.naturalWidth || src.width;
        const natH = src.naturalHeight || src.height;
        const mw = ESTADO.mascaraAncho, mh = ESTADO.mascaraAlto;
        if (!(natW > 0) || !(natH > 0)) return;

        // Encajar la imagen en el lienzo de la ventana, con el ZOOM de la ventana.
        //
        // El zoom es PROPIO de la ventana y NO toca `paper.view`: si tocara el
        // del editor se moveria todo el mockup y se romperia el encuadre que ya
        // anda. MEDIDO: la caja se guarda con la escala y el desplazamiento ya
        // calculados, asi que `pantallaAMascara` y el cursor no necesitan
        // saber nada del zoom.
        const escBase = Math.min(ancho / natW, alto / natH);
        const zoom = RETOQUE.zoomVentana || 1;
        const esc = escBase * zoom;
        const w = natW * esc, h = natH * esc;
        const pan = RETOQUE.panVentana || { x: 0, y: 0 };
        const ox = (ancho - w) / 2 + pan.x;
        const oy = (alto - h) / 2 + pan.y;

        // La caja se calcula ANTES de cualquier salida por la mascara. MEDIDO:
        // con la salida de `!ESTADO.mascara` antes de esta linea, la caja nunca
        // se guardaba, `pantallaAMascara` devolvia null y el pincel NO PINTABA
        // sin dar ningun error. Es el mapeo que necesita el trazo.
        ESTADO.ventanaCaja = { ox, oy, w, h, esc, natW, natH };

        if (!(mw > 0) || !(mh > 0) || !ESTADO.mascara) return;

        // COMO SE MUESTRA LA FOTO (esto es lo que se lee de un vistazo):
        //
        //   - Lo que se MANTIENE: color pleno.
        //   - Lo que se QUITO: TABLERO DE TRANSPARENCIA (cuadros) + un
        //     fantasma tenue de la foto original.
        //
        // El tablero es la senal universal de "aca no hay imagen"
        // (tablero de transparencia). El fantasma deja ver que hay debajo para poder
        // restaurar sin adivinar. Antes se lavaba la zona quitada con blanco:
        // eso producia un parche blanco, y cuando el zoom dejaba ver el fondo
        // de la ventana aparecia negro. Ninguno de los dos decia "transparente".
        // Solo se dibuja la parte VISIBLE de la foto.
        //
        // MEDIDO: a 24x el rectangulo de destino mide ~13500x24000 px. Con
        // `drawImage(src, ox, oy, w, h)` el navegador recorria la foto entera
        // en cada movimiento y el paneo costaba 49 ms (20 fps). Recortando al
        // area visible, el destino baja a 1332x1000 y el paneo queda fluido.
        const dx0 = Math.max(ox, 0);
        const dy0 = Math.max(oy, 0);
        const dx1 = Math.min(ox + w, ancho);
        const dy1 = Math.min(oy + h, alto);
        if (!(dx1 > dx0) || !(dy1 > dy0)) return;   // la foto quedo fuera
        const dw = dx1 - dx0, dh = dy1 - dy0;
        const sx = ((dx0 - ox) / w) * natW;
        const sy = ((dy0 - oy) / h) * natH;
        const sw = (dw / w) * natW;
        const sh = (dh / h) * natH;

        ctx.save();
        ctx.beginPath();
        ctx.rect(ox, oy, w, h);
        ctx.clip();

        const vista = RETOQUE.vista || 'compuesto';
        // El recorte se mapea con la MISMA proporcion que la foto: la capa de
        // trabajo ocupa el rectangulo del foto, pero a su propia resolucion.
        const capaDe = (capa) => ({
            sx: (sx / natW) * capa.width,
            sy: (sy / natH) * capa.height,
            sw: (sw / natW) * capa.width,
            sh: (sh / natH) * capa.height
        });

        if (vista === 'original') {
            // A/B: la foto tal como entro, sin recorte. Comprobar el borde
            // contra el original sin cerrar la ventana es lo que hace
            // editores de retoque con la vista de mascara; aca alcanza con dibujar la
            // fuente que ya esta en memoria.
            ctx.drawImage(src, sx, sy, sw, sh, dx0, dy0, dw, dh);
        } else if (vista === 'mascara') {
            ctx.fillStyle = '#000000';
            ctx.fillRect(dx0, dy0, dw, dh);
            let cm = RETOQUE.capaMascara;
            if (!cm || RETOQUE.mascaraClave !== claveCapas()) cm = reconstruirCapaMascara();
            if (cm) {
                const r = capaDe(cm);
                ctx.drawImage(cm, r.sx, r.sy, r.sw, r.sh, dx0, dy0, dw, dh);
            }
        } else {
            // 1) El fondo elegido, o el tablero de transparencia si no hay.
            //
            //    MEDIDO de diseno: la vista previa se arma con el MISMO lienzo
            //    que se aplica a la escena (`lienzoFondoCompleto`), a escala del
            //    rectangulo completo de la foto y recortando solo la parte
            //    visible. Si se dibujara en el rectangulo visible, al hacer zoom
            //    el degradado y la sombra se correrian del sujeto y el cliente
            //    confirmaria un fondo que no es el que vio.
            if (fondoActivo()) {
                const lienzoPrev = fondoParaVista(w, h);
                if (lienzoPrev) {
                    ctx.drawImage(
                        lienzoPrev,
                        ((dx0 - ox) / w) * lienzoPrev.width,
                        ((dy0 - oy) / h) * lienzoPrev.height,
                        (dw / w) * lienzoPrev.width,
                        (dh / h) * lienzoPrev.height,
                        dx0, dy0, dw, dh);
                } else {
                    ctx.fillStyle = patronTablero(ctx);
                    ctx.fillRect(dx0, dy0, dw, dh);
                }
            } else {
                ctx.fillStyle = patronTablero(ctx);
                ctx.fillRect(dx0, dy0, dw, dh);
            }

            // 2) Fantasma de la foto ORIGINAL. Va siempre debajo del recorte: en
            //    el sujeto opaco no se ve (lo tapa) y en lo quitado deja ver el
            //    pelo/fondo que se puede devolver.
            ctx.globalAlpha = FANTASMA_ALFA;
            ctx.drawImage(src, sx, sy, sw, sh, dx0, dy0, dw, dh);
            ctx.globalAlpha = 1;

            // 3) El recorte real, con su alfa. Es la unica capa que se cachea, a
            //    resolucion de trabajo, para que el arrastre y el "soltar"
            //    muestren exactamente lo mismo.
            const cacheValida = !refinado
                && RETOQUE.capaRecorte
                && !RETOQUE.capasSucias
                && RETOQUE.capasClave === claveCapas();
            if (!cacheValida && !reconstruirCapas()) { ctx.restore(); return; }
            const capa = RETOQUE.capaRecorte;
            if (!capa) { ctx.restore(); return; }
            const r = capaDe(capa);
            ctx.drawImage(capa, r.sx, r.sy, r.sw, r.sh, dx0, dy0, dw, dh);

            // 4) Tinte "ver lo quitado": rojo SOLO donde el recorte es
            //    transparente de verdad.
            //
            //    MEDIDO: el tinte anterior se calculaba con `255 - alfa` sobre
            //    una rejilla propia y teñia tambien el pelo y el borde suave
            //    (alfa parcial), que NO estan quitados; el cliente lo veto. El
            //    recorte ya tiene el alfa final en su propio canal, asi que se
            //    saca el tinte restandole esa capa a un rojo plano con
            //    `destination-out`: lo que queda es exactamente el hueco.
            if (RETOQUE.verQuitado) {
                const t = lienzoTinte(dw, dh);
                const tc = t.getContext('2d', { willReadFrequently: false });
                tc.setTransform(1, 0, 0, 1, 0, 0);
                tc.globalCompositeOperation = 'source-over';
                tc.clearRect(0, 0, t.width, t.height);
                tc.fillStyle = 'rgba(239,83,80,.45)';
                tc.fillRect(0, 0, t.width, t.height);
                tc.globalCompositeOperation = 'destination-out';
                tc.drawImage(capa, r.sx, r.sy, r.sw, r.sh, 0, 0, t.width, t.height);
                tc.globalCompositeOperation = 'source-over';
                ctx.drawImage(t, 0, 0, t.width, t.height, dx0, dy0, dw, dh);
            }

            // 5) COMPARADOR (v11.36-B). El recorte se dibuja igual que en
            //    Compuesto y encima, a la DERECHA de la linea, va la foto
            //    original a plena opacidad: a la izquierda se ve el resultado y
            //    a la derecha lo que habia. El fantasma del paso 2 se tapa con
            //    el original, asi que el lado derecho queda limpio.
            //
            //    La linea se guarda como fraccion del rectangulo de la FOTO y
            //    no de la ventana: al hacer zoom o mover la foto, la division
            //    sigue cortando el mismo punto de la imagen.
            if (vista === 'comparar') {
                const xs = ox + w * (RETOQUE.split ?? 0.5);
                const xi = Math.max(dx0, Math.min(dx1, xs));
                if (xi < dx1) {
                    ctx.save();
                    ctx.beginPath();
                    ctx.rect(xi, dy0, dx1 - xi, dh);
                    ctx.clip();
                    // Mismo origen que la foto dibujada: la parte de `src` que
                    // cae a la derecha, sin reescalar ni repetir.
                    const px = ((xi - ox) / w) * natW;
                    const py = ((dy0 - oy) / h) * natH;
                    const pw = ((dx1 - xi) / w) * natW;
                    const ph = ((dy1 - dy0) / h) * natH;
                    ctx.drawImage(src, px, py, pw, ph, xi, dy0, dx1 - xi, dh);
                    ctx.restore();
                }
            }
        }

        ctx.restore();

        // La linea del comparador va FUERA del recorte de la foto: si se
        // dibujara dentro, al hacer zoom la mitad se perderia contra el borde.
        if ((vista === 'comparar')) {
            const xs = ox + w * (RETOQUE.split ?? 0.5);
            const y0 = Math.max(dy0, oy), y1 = Math.min(dy1, oy + h);
            if (xs >= dx0 - 1 && xs <= dx1 + 1 && y1 > y0) {
                ctx.save();
                ctx.strokeStyle = 'rgba(255,255,255,.92)';
                ctx.lineWidth = 2;
                ctx.beginPath();
                ctx.moveTo(xs, y0);
                ctx.lineTo(xs, y1);
                ctx.stroke();

                const cy = (y0 + y1) / 2;
                ctx.beginPath();
                ctx.arc(xs, cy, 12, 0, Math.PI * 2);
                ctx.fillStyle = 'rgba(17,24,39,.88)';
                ctx.fill();
                ctx.lineWidth = 2;
                ctx.strokeStyle = 'rgba(255,255,255,.92)';
                ctx.stroke();

                ctx.strokeStyle = 'rgba(255,255,255,.92)';
                ctx.lineWidth = 2;
                ctx.lineCap = 'round';
                for (const s of [-1, 1]) {
                    const bx = xs + s * 3;
                    ctx.beginPath();
                    ctx.moveTo(bx + s * 4, cy);
                    ctx.lineTo(bx, cy - 4);
                    ctx.moveTo(bx + s * 4, cy);
                    ctx.lineTo(bx, cy + 4);
                    ctx.stroke();
                }
                ctx.restore();
            }
        }
        ctx.strokeStyle = 'rgba(255,255,255,.14)';
        ctx.lineWidth = 1;
        ctx.strokeRect(ox + 0.5, oy + 0.5, w - 1, h - 1);

        ESTADO.ventanaCaja = { ox, oy, w, h, esc, natW, natH };
        // La vista previa de Salida se recalcula con retraso: pintar con el
        // pincel dispara esto en cada pointermove.
        miniSalidaProgramar();
    }

    /* =========================================================================
       SALIDA CON MINIATURA REAL (v11.36-D)
       --------------------------------------------------------
       Los botones de Salida descargaban a ciegas. La ventana muestra el recorte
       sobre transparencia, con el zoom y la vista que el cliente haya elegido,
       asi que el archivo podia salir con otro encuadre (margen recortado) o
       con el fondo encima y eso se descubria recien al abrir el PNG.

       La miniatura se arma con la MISMA funcion que exporta
       (`lienzoRecorteFinal`), no con una copia de lo que se ve: lo que muestra
       el cuadro es el archivo. Sin fondo muestra el PNG (con o sin margen,
       segun el boton); con fondo muestra el JPG, que es el encuadre completo.
       ========================================================================= */

    function miniSalidaProgramar(ms) {
        clearTimeout(RETOQUE.salidaTimer);
        const espera = ms === undefined ? 320 : ms;
        RETOQUE.salidaTimer = setTimeout(() => {
            RETOQUE.salidaTimer = 0;
            try { pintarMiniSalida(); } catch (e) { ESTADO.ultimoError = e; }
        }, espera);
    }

    function pintarMiniSalida() {
        const caja = document.getElementById('salida-vista');
        const img = document.getElementById('salida-mini');
        const medida = document.getElementById('salida-medida');
        if (!caja || !img || !medida) return;
        if (!RETOQUE.activo) { caja.hidden = true; return; }
        const recorte = lienzoRecorteFinal();
        if (!recorte) { caja.hidden = true; return; }
        const W = recorte.width, H = recorte.height;
        const botonAjuste = document.getElementById('exportar-ajustado');
        const ajustado = !botonAjuste || botonAjuste.getAttribute('aria-pressed') !== 'false';
        const conFondo = fondoActivo();
        // El JPG no se recorta nunca (el fondo ocupa todo el cuadro), asi que
        // con fondo la miniatura muestra el encuadre completo.
        let sx = 0, sy = 0, sw = W, sh = H;
        const margen = (!conFondo && ajustado) ? cajaAlfa() : null;
        if (margen) {
            sx = Math.floor(margen.x0 * W);
            sy = Math.floor(margen.y0 * H);
            sw = Math.max(1, Math.ceil((margen.x1 - margen.x0) * W));
            sh = Math.max(1, Math.ceil((margen.y1 - margen.y0) * H));
        }
        const lado = 264;               // 2x de los 132 px de presentacion
        const esc = Math.min(lado / sw, lado / sh, 1);
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(sw * esc));
        c.height = Math.max(1, Math.round(sh * esc));
        const g = c.getContext('2d');
        try {
            if (conFondo) g.drawImage(lienzoFondoCompleto(sw, sh), 0, 0, c.width, c.height);
            g.drawImage(recorte, sx, sy, sw, sh, 0, 0, c.width, c.height);
        } catch (e) {
            ESTADO.ultimoError = e;
            caja.hidden = true;
            return;
        }
        img.src = c.toDataURL('image/png');
        img.alt = 'Vista previa del archivo: ' + sw + '×' + sh + ' px';
        medida.textContent = conFondo
            ? 'JPG ' + W + '×' + H + ' px · con fondo'
            : 'PNG ' + sw + '×' + sh + ' px' + (ajustado ? ' · sin margen' : ' · con margen');
        caja.hidden = false;
    }

    /**
     * "Listo": aplica lo editado a la imagen del mockup y cierra la ventana.
     *
     * La ventana edita la MASCARA. Al confirmar se recompone el contenido del
     * MISMO item que ya esta dentro del mockup: mismo id, mismo padre, misma
     * transformacion. Por eso el recorte no se mueve nunca del producto y el
     * arrastre sigue funcionando (ver la nota de arquitectura en quitarFondo).
     */
    function confirmarEdicion() {
        try {
            recomponerDesdeMascara();
        } catch (e) {
            ESTADO.ultimoError = e;
        }
        // El fondo y la sombra se aplican dentro de `cerrarRetoque`, que es el
        // unico camino de salida (Listo, la X y las teclas): si se hiciera aqui
        // tambien, cada "Listo" hornearia el PNG del fondo dos veces.
        cerrarRetoque();
        // NO se guarda historia aqui a proposito: se conserva lo que hacia antes
        // (cerrar y ya). `quitarFondo` guarda su propio historial, asi que el
        // recorte por IA sigue siendo un paso de undo, y dentro de la ventana
        // el deshacer del recorte lo da el boton `Deshacer`, que es lo que el
        // cliente espera de el. Guardar ademas rehidrata la escena, y dentro de
        // una ventana que esta por cerrarse conviene no tocar la escena.
        return true;
    }

    /**
     * Lleva la mascara del modelo a la RESOLUCION DE TRABAJO, ya procesada.
     *
     * Por que: el pincel escribia sobre la grilla del modelo (320x320) y la
     * ventana la estiraba a 900x1600. A zoom alto cada pixel de mascara son
     * ~7 px de pantalla, y el trazo se ve escalonado: es el "muy pixelado" que
     * reporto el cliente. Ademas, al recomponer se volvian a aplicar la
     * erosion de `solidificarInterior` y el filtro guiado a TODA la mascara en
     * cada toque, de modo que pintar un punto cambiaba el contorno entero.
     *
     * Solucion: se corre el post-proceso UNA vez (el mismo que produce el
     * recorte final) y se conserva su alfa a tamano de trabajo. Desde ahi:
     *   - el pincel pinta pixel a pixel de la foto (sin escalera)
     *   - recomponer no erosiona ni filtra: lo unico que cambia es lo pintado
     *
     * El estado 0 del historial es la mascara ACTUAL ya procesada (no
     * `alfaIA`): Deshacer devuelve al recorte que el cliente ve en el lienzo,
     * con el perfil Borde/Suavizar actual. Usar `alfaIA` creaba un paso
     * fantasma al abrir con los sliders movidos y ademas el paso 0 revertia
     * el ajuste a 50/20.
     */
    function mascaraATrabajo() {
        const aw = ESTADO.lienzoTrabajo ? ESTADO.lienzoTrabajo.aw : 0;
        const ah = ESTADO.lienzoTrabajo ? ESTADO.lienzoTrabajo.ah : 0;
        if (!ESTADO.mascara || !(aw > 0) || !(ah > 0)) return false;
        if (ESTADO.mascaraFinal && ESTADO.mascaraAncho === aw && ESTADO.mascaraAlto === ah) {
            if (!ESTADO.perfilAplicado) ESTADO.perfilAplicado = firmaPerfilMascara();
            return true;
        }

        // MEDIDO con clics reales: el camino rapido copiaba `alfaIA`, que es la
        // alfa del perfil con el que se recorto (Borde/Suavizar de ese momento).
        // Si el cliente movia los sliders, Editar Fondo abria con el perfil
        // VIEJO y al pulsar Listo el recorte cambiaba solo (195.281 opacos
        // volvian a 181.910). Ahora se reconstruye con el perfil ACTUAL:
        // `componerRecorte(..., false)` es exactamente lo que se ve en el lienzo.
        //
        // Si no hay alfa guardada (por ejemplo, se reabrio una sesion vieja),
        // se procesa ahora. Es el unico momento caro; despues todo es local.
        const fuente = ESTADO.lienzoOriginal ||
            (ESTADO.imagenOriginal && ESTADO.imagenOriginal.getElement &&
                ESTADO.imagenOriginal.getElement());
        if (!fuente) return false;
        try {
            const lienzo = componerRecorte(
                ESTADO.mascara, ESTADO.mascaraAncho, ESTADO.mascaraAlto,
                fuente, aw, ah, ESTADO.caja, false);
            const px = lienzo.getContext('2d', { willReadFrequently: true })
                .getImageData(0, 0, aw, ah).data;
            const alfa = new Float32Array(aw * ah);
            for (let i = 0; i < alfa.length; i++) alfa[i] = px[i * 4 + 3] / 255;
            ESTADO.mascara = alfa;
            ESTADO.mascaraAncho = aw;
            ESTADO.mascaraAlto = ah;
            ESTADO.caja = { ox: 0, oy: 0, dw: aw, dh: ah };
            ESTADO.mascaraFinal = true;
            // La mascara recien compuesta ES la base del perfil ACTUAL: no hay
            // delta pintado todavia. Guardar la firma evita reprocesar de mas
            // y deja `reprocesarPerfilMascara` con una base correcta.
            ESTADO.alfaIA = new Float32Array(alfa);
            ESTADO.perfilAplicado = firmaPerfilMascara();
        } catch (e) {
            ESTADO.ultimoError = e;
            return false;
        }
        return true;
    }

    /**
     * SESION DE EDICION POR IMAGEN (v11.31).
     *
     * Hasta v11.30 el modulo tenia UNA sola sesion de retoque (el estado de
     * la ULTIMA foto procesada) y "Editar fondo" abria siempre esa ultima:
     * el cliente procesa dos fotos, pulsa "Editar fondo" sobre la primera
     * (seleccionada) y la ventana abria la segunda: retocaba sin saberlo la
     * otra foto (reporte 2026-10-24, con capturas).
     *
     * La clave vive en `data.ekkoFondoClave` (texto simple, sobrevive a
     * saveHistory y a la rehidratacion de la escena, igual que la marca
     * `quitarFondoIA`); el paquete pesado (mascaras, lienzos) vive aqui en el
     * modulo, por eso cada foto procesada tiene su entrada.
     */
    const SESIONES = new Map();   // clave (string) -> paquete de estado
    // La clave TAMBIEN es la clave en disco (IndexedDB) y el disco sobrevive a
    // la pestana: si cada carga arrancara en F1, la foto de un proyecto nuevo
    // pisaria la sesion guardada del proyecto anterior (mascara y fondo).
    // MEDIDO (2026-10-29): tras recargar la pagina, la segunda foto salio F1
    // otra vez. La base sale del reloj; el contador sigue incrementando dentro
    // de la carga, como antes.
    const BASE_CLAVE = 'F' + Date.now().toString(36);
    let SECUENCIA = 0;            // claves unicas por corrida de quitarFondo
    const SESION_TOPE = 8;        // fotos con sesion viva al mismo tiempo

    function sesionClaveDe(item) {
        return (item && item.data && item.data.ekkoFondoClave) || null;
    }

    function sesionCapturar() {
        return {
            mascara: ESTADO.mascara,
            mascaraAncho: ESTADO.mascaraAncho,
            mascaraAlto: ESTADO.mascaraAlto,
            mascaraFinal: ESTADO.mascaraFinal,
            alfaIA: ESTADO.alfaIA,
            caja: ESTADO.caja,
            lienzoOriginal: ESTADO.lienzoOriginal,
            lienzoTrabajo: ESTADO.lienzoTrabajo,
            urlOriginal: ESTADO.urlOriginal,
            fuenteOriginal: ESTADO.fuenteOriginal || null,
            baseCruda: ESTADO.baseCruda,
            baseAncho: ESTADO.baseAncho,
            baseAlto: ESTADO.baseAlto,
            cajaBase: ESTADO.cajaBase,
            perfilAplicado: ESTADO.perfilAplicado,
            params: paramsRecorte()
        };
    }

    function sesionGuardar() {
        // Guarda el estado ACTUAL como paquete de la sesion en curso (se
        // llama al cerrar la ventana y al terminar quitarFondo).
        if (!ESTADO.claveSesion) return;
        if (SESIONES.size >= SESION_TOPE && !SESIONES.has(ESTADO.claveSesion)) {
            SESIONES.delete(SESIONES.keys().next().value);
        }
        SESIONES.set(ESTADO.claveSesion, sesionCapturar());
        // ...y en disco. Nadie espera el resultado: una foto de 4 MB tarda
        // decenas de milisegundos en decodificarse y la interfaz no se puede
        // cortar por guardar.
        try { sesionPersistir(ESTADO.claveSesion).catch(() => false); } catch (_) {}
    }

    function sesionRecortar() {
        // Huerfanos: reprocesar una foto cambia la clave en `data` y el
        // paquete viejo quedaria sin dueno.
        while (SESIONES.size > SESION_TOPE) {
            SESIONES.delete(SESIONES.keys().next().value);
        }
    }

    function aplicarParamsRecorte(params) {
        if (!params) return;
        const numericos = [
            ['borde', 'BORDE'], ['suavizado', 'SUAVIZADO'], ['defringe', 'DEFRINGE'],
            ['filo', 'FILO'], ['afinado', 'AFINADO'], ['refinarRadio', 'REFINAR_RADIO'],
            ['contraste', 'BORDE_CONTRASTE']
        ];
        for (const [clave, destino] of numericos) {
            if (Number.isFinite(Number(params[clave]))) CFG[destino] = Number(params[clave]);
        }
        for (const [clave, destino] of [['geo', 'GEO'], ['solidificar', 'SOLIDIFICAR'], ['refinar', 'REFINAR_BORDE']]) {
            if (params[clave] != null) CFG[destino] = !!params[clave];
        }
    }

    function sesionCargar(clave, item) {
        const paquete = SESIONES.get(clave);
        if (!paquete) return false;
        aplicarParamsRecorte(paquete.params);
        // Las referencias SIEMPRE vienen del item vivo que pide la sesion:
        // las guardadas pueden quedar desconectadas tras saveHistory (ver
        // `resolverItemVivo`).
        ESTADO.imagenProcesada = item;
        ESTADO.imagenOriginal = item;
        ESTADO.rasterOriginal = item;
        ESTADO.mascara = paquete.mascara;
        ESTADO.mascaraAncho = paquete.mascaraAncho;
        ESTADO.mascaraAlto = paquete.mascaraAlto;
        ESTADO.mascaraFinal = paquete.mascaraFinal;
        ESTADO.alfaIA = paquete.alfaIA;
        ESTADO.caja = paquete.caja;
        ESTADO.lienzoOriginal = paquete.lienzoOriginal;
        ESTADO.lienzoTrabajo = paquete.lienzoTrabajo;
        ESTADO.urlOriginal = paquete.urlOriginal;
        ESTADO.fuenteOriginal = paquete.fuenteOriginal || null;
        ESTADO.baseCruda = paquete.baseCruda || null;
        ESTADO.baseAncho = paquete.baseAncho || 0;
        ESTADO.baseAlto = paquete.baseAlto || 0;
        ESTADO.cajaBase = paquete.cajaBase || (paquete.params && paquete.params.cajaBase) || null;
        ESTADO.perfilAplicado = paquete.perfilAplicado || '';
        ESTADO.claveSesion = clave;
        // De la foto ANTERIOR nada puede quedar en caches del retoque:
        RETOQUE.colorGrid = null;
        RETOQUE.colorClave = '';
        RETOQUE.capasClave = '';
        RETOQUE.capasSucias = true;
        RETOQUE.original = null;
        ESTADO.ventanaCaja = null;
        ESTADO.tokenImagen = (ESTADO.tokenImagen || 0) + 1;
        return true;
    }

    /**
     * TIRA DE LOTE (v11.36-C).
     *
     * Toda foto recortada por la tanda queda con su propia sesion, pero hasta
     * ahora solo habia dos formas de abrirlas: seleccionarla en el lienzo y
     * pulsar "Editar Fondo", o cerrar y volver a entrar. Con una tanda de seis
     * fotos eso es ir y venir. La tira muestra las que ya tienen recorte y
     * cambia la ventana de foto sin cerrarla, como en Pestanas.
     */
    function esRasterDeFondo(it) {
        let n = it;
        for (let i = 0; n && i < 4; i++) {
            if (n.data && n.data.ekkoFondoPara) return true;
            n = n.parent;
        }
        return false;
    }

    function fotosDelLote() {
        const fotos = [];
        const vistos = new Set();
        try {
            const pila = (paper.project.layers || []).slice();
            while (pila.length) {
                const it = pila.shift();
                if (!it) continue;
                if (it.className === 'Raster' && it.project && it.data
                    && it.data.quitarFondoIA === true && !esRasterDeFondo(it)) {
                    const clave = it.data.ekkoFondoClave;
                    if (clave && !vistos.has(clave)) {
                        vistos.add(clave);
                        fotos.push({ clave, raster: it, nombre: it.name || '' });
                    }
                }
                if (it.children) pila.push(...it.children);
            }
        } catch (_) { return []; }
        return fotos;
    }

    /** Miniatura cuadrada de la foto ya recortada (fondo transparente incluido). */
    function miniaturaDe(raster, lado) {
        const n = Math.max(32, Number(lado) || 46);
        try {
            const el = raster.getElement && raster.getElement();
            if (!el) return '';
            const w = el.naturalWidth || el.width, h = el.naturalHeight || el.height;
            if (!(w > 0) || !(h > 0)) return '';
            const c = document.createElement('canvas');
            c.width = n * 2; c.height = n * 2;
            const g = c.getContext('2d');
            const esc = Math.max((n * 2) / w, (n * 2) / h);
            const dw = w * esc, dh = h * esc;
            g.drawImage(el, ((n * 2) - dw) / 2, ((n * 2) - dh) / 2, dw, dh);
            return c.toDataURL('image/png');
        } catch (_) { return ''; }
    }

    function pintarTira() {
        const tira = document.getElementById('tira-lote');
        if (!tira) return;
        const fotos = fotosDelLote();
        // Con una sola foto no hay nada que elegir: la tira no existe.
        if (fotos.length < 2) { tira.hidden = true; tira.textContent = ''; return; }
        tira.hidden = false;
        const hecho = [];
        for (const f of fotos) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'vfond__tira-item' + (f.clave === ESTADO.claveSesion ? ' is-activo' : '');
            b.title = f.nombre ? ('Editar ' + f.nombre) : 'Editar esta imagen';
            const url = miniaturaDe(f.raster, 46);
            if (url) {
                const img = document.createElement('img');
                img.alt = '';
                img.src = url;
                b.appendChild(img);
            }
            b.addEventListener('click', (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                cambiarFotoDeRetoque(f.clave);
            });
            hecho.push(b);
        }
        tira.textContent = '';
        hecho.forEach(b => tira.appendChild(b));
    }

    /**
     * Cambia la foto que se esta retocando SIN cerrar la ventana.
     *
     * Lo editado de la foto actual se aplica ANTES de cambiar (`recomponer`):
     * cambiar de foto no puede ser una forma silenciosa de perder el trazo.
     */
    function cambiarFotoDeRetoque(clave) {
        if (!RETOQUE.activo) return false;
        if (!clave || clave === ESTADO.claveSesion) return true;
        try { recomponerDesdeMascara(); } catch (e) { ESTADO.ultimoError = e; }
        // El paquete de la foto que se deja se guarda ANTES de cargar la otra:
        // si solo lo guardara el cierre de la ventana, ir y volver en la tira
        // devolveria la mascara de antes de los trazos.
        sesionGuardar();
        const foto = fotosDelLote().find(f => f.clave === clave);
        if (!foto) return false;
        if (!SESIONES.has(clave)) {
            // La pagina se recargo: el paquete vive en IndexedDB. Se recupera y
            // se vuelve a entrar sola, igual que en `abrirRetoque`.
            if (RETOQUE.recargando === clave) return false;
            RETOQUE.recargando = clave;
            avisar('Recuperando la edición de esta imagen…', { kind: 'info' });
            sesionReconstruir(clave, foto.raster).then((ok) => {
                RETOQUE.recargando = null;
                if (!ok) {
                    avisar('No se pudo recuperar la edición de esta imagen.', { kind: 'warn' });
                    return;
                }
                cambiarFotoDeRetoque(clave);
            }).catch((e) => {
                RETOQUE.recargando = null;
                ESTADO.ultimoError = e;
                avisar('No se pudo recuperar la edición de esta imagen.', { kind: 'error' });
            });
            return false;
        }
        if (!sesionCargar(clave, foto.raster)) return false;
        // La ventana arranca limpia para la foto nueva: mismo zoom, misma
        // vista y un historial propio, igual que al abrirla.
        RETOQUE.zoomVentana = 1;
        RETOQUE.panVentana = { x: 0, y: 0 };
        marcarZoom();
        RETOQUE.vista = 'compuesto';
        RETOQUE.split = 0.5;
        marcarVistaActiva();
        RETOQUE.capasSucias = true;
        RETOQUE.capaMascara = null;
        RETOQUE.verQuitado = true;
        marcarVerQuitado();
        if (!mascaraATrabajo()) return false;
        historialReiniciar();
        if (!leerEspec(foto.raster)) fondoReiniciar();
        pintarControlesFondo();
        marcarPincelActivo();
        actualizarBotonesRetoque();
        try { pintarLienzoVentana(); } catch (e) { ESTADO.ultimoError = e; }
        pintarTira();
        try { if (typeof window.selectItem === 'function') window.selectItem(foto.raster); } catch (_) {}
        return true;
    }

    // ----------------------------------------------------------------------
    // Persistencia de la sesion (IndexedDB). Ver el encabezado de fondoStore.js:
    // lo que vive en la escena es solo la clave; lo pesado va aca.
    // ----------------------------------------------------------------------

    // URLs de objeto de las fotos originales recuperadas. Se conservan porque
    // `deshacer()` vuelve a poner `raster.source` en la foto de origen, y una
    // URL revocada deja el item roto.
    const URLS_ORIG = new Map();

    function imagenDesde(src) {
        return new Promise((res, rej) => {
            const img = new Image();
            const t = setTimeout(() => rej(new Error('no cargo a tiempo')), 20000);
            img.onload = () => { clearTimeout(t); res(img); };
            img.onerror = () => { clearTimeout(t); rej(new Error('no se pudo leer la imagen guardada')); };
            img.src = src;
        });
    }

    function esperarElemento(el) {
        if (el && el.complete && (el.naturalWidth || el.width) > 0) return Promise.resolve();
        return new Promise(res => {
            const t = setTimeout(res, 4000);
            if (!el) { clearTimeout(t); res(); return; }
            el.addEventListener('load', () => { clearTimeout(t); res(); }, { once: true });
            el.addEventListener('error', () => { clearTimeout(t); res(); }, { once: true });
        });
    }

    /** Parametros que producen ESTE recorte: la receta, no la foto. */
    function paramsRecorte() {
        return {
            modelo: CFG.MODELO_CLAVE,
            ladoEntrada: ESTADO.ladoEntrada || CFG.LADO_ENTRADA,
            borde: CFG.BORDE,
            suavizado: CFG.SUAVIZADO,
            defringe: CFG.DEFRINGE,
            filo: CFG.FILO,
            afinado: CFG.AFINADO,
            geo: CFG.GEO ? 1 : 0,
            solidificar: CFG.SOLIDIFICAR ? 1 : 0,
            refinar: CFG.REFINAR_BORDE ? 1 : 0,
            refinarRadio: CFG.REFINAR_RADIO,
            contraste: CFG.BORDE_CONTRASTE,
            cajaBase: ESTADO.cajaBase ? { ...ESTADO.cajaBase } : null
        };
    }

    /**
     * La alfa CRUDA del modelo como PNG de 8 bits (blanco = queda, negro = se va).
     *
     * Es el peso minimo posible: la grilla del modelo no pasa de 896x512 y un
     * PNG de un canal de esos tamanos sale de 20-60 KB. Con eso, mas la foto
     * original, la edicion se puede reconstruir entera despues de recargar.
     */
    function pngMascaraCruda(paquete) {
        const w = paquete.baseAncho, h = paquete.baseAlto;
        const crudo = paquete.baseCruda;
        if (!crudo || !(w > 0) || !(h > 0) || crudo.length !== w * h) return null;
        try {
            const c = document.createElement('canvas');
            c.width = w; c.height = h;
            const ctx = c.getContext('2d');
            const img = ctx.createImageData(w, h);
            for (let i = 0, n = w * h; i < n; i++) {
                const v = crudo[i];
                const o = i * 4;
                img.data[o] = v; img.data[o + 1] = v; img.data[o + 2] = v; img.data[o + 3] = 255;
            }
            ctx.putImageData(img, 0, 0);
            return c.toDataURL('image/png');
        } catch (e) { ESTADO.ultimoError = e; return null; }
    }

    async function mascaraCrudaDesdePng(dataUrl) {
        if (!dataUrl) return null;
        try {
            const img = await imagenDesde(dataUrl);
            const w = img.naturalWidth, h = img.naturalHeight;
            if (!(w > 0) || !(h > 0)) return null;
            const c = document.createElement('canvas');
            c.width = w; c.height = h;
            const ctx = c.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(img, 0, 0, w, h);
            const px = ctx.getImageData(0, 0, w, h).data;
            const out = new Uint8Array(w * h);
            for (let i = 0, n = w * h; i < n; i++) out[i] = px[i * 4];
            return { crudo: out, ancho: w, alto: h };
        } catch (e) { ESTADO.ultimoError = e; return null; }
    }

    /**
     * Escribe el paquete de la sesion en disco.
     *
     * Se llama al terminar `quitarFondo`, al cerrar la ventana y al cambiar el
     * perfil: son los tres momentos en que el recorte queda definido. No bloquea
     * la interfaz (nadie espera su resultado para pintar).
     */
    async function sesionPersistir(clave) {
        const k = clave || ESTADO.claveSesion;
        if (!k) return false;
        const paquete = SESIONES.get(k) || (k === ESTADO.claveSesion ? sesionCapturar() : null);
        if (!paquete || !paquete.mascara) return false;
        const r = ESTADO.imagenProcesada || ESTADO.rasterOriginal;
        const el = r && r.getElement && r.getElement();
        if (!el) return false;
        let original = null;
        try {
            // Los bytes EXACTOS de la importacion: `urlOriginal` es el data URL
            // que leyo el FileReader, asi que fetch lo resuelve sin red.
            const src = paquete.urlOriginal || ESTADO.urlOriginal;
            if (src) original = await (await fetch(src)).blob();
        } catch (e) { ESTADO.ultimoError = e; }
        if (!original || !(original.size > 0)) return false;
        const guardado = await FONDO.guardar(k, {
            original,
            basePng: pngMascaraCruda(paquete),
            base: [paquete.baseAncho || 0, paquete.baseAlto || 0],
            ancho: el.naturalWidth || el.width || 0,
            alto: el.naturalHeight || el.height || 0,
            params: paramsRecorte()
        });
        return !!guardado;
    }

    /**
     * Reconstruye la sesion de una foto que ya no la tiene en memoria.
     *
     * Es el camino que antes terminaba en "La edicion de esta imagen se perdi6
     * al recargar la pagina". Cambios de fondo respecto de `quitarFondo`:
     *
     *   - La mascara que se monta es la alfa ACTUAL del recorte (la del PNG del
     *     item), no la cruda del modelo. MEDIDO: si se montara la cruda,
     *     reabrir despues de recargar borraria los trazos del pincel, que es
     *     justo el trabajo que el cliente hizo. Con `mascaraFinal = true` y la
     *     resolucion de trabajo ya puesta, `mascaraATrabajo()` entra en su
     *     camino rapido y no vuelve a erosionar ni a perfilar nada.
     *   - La foto ORIGINAL sale del almacen: sin ella el pincel Restaurar no
     *     tiene de donde tomar el color (el canvas 2D no conserva el RGB de los
     *     pixeles transparentes). Si tampoco esta, se degrada a "solo borrar" y
     *     se avisa, en vez de abrir una ventana que miente.
     */
    async function sesionReconstruir(clave, item) {
        const paquete = await FONDO.leer(clave);
        if (!paquete) return false;
        const raster = resolverImagen(item) || item;
        if (!raster || !raster.project) return false;
        const el = raster.getElement && raster.getElement();
        if (!el) return false;
        await esperarElemento(el);
        const W = el.naturalWidth || el.width || 0;
        const H = el.naturalHeight || el.height || 0;
        if (!(W > 0) || !(H > 0)) return false;

        // El mismo techo de trabajo que en `quitarFondo`, para que la resolucion
        // de la mascara reconstruida coincida con la de una sesion viva.
        const esc = Math.min(1, CFG.MAX_LADO / Math.max(W, H));
        const aw = Math.max(1, Math.round(W * esc));
        const ah = Math.max(1, Math.round(H * esc));

        let alfa = null;
        try {
            const t = document.createElement('canvas');
            t.width = aw; t.height = ah;
            const tc = t.getContext('2d', { willReadFrequently: true });
            tc.drawImage(el, 0, 0, aw, ah);
            const px = tc.getImageData(0, 0, aw, ah).data;
            alfa = new Float32Array(aw * ah);
            for (let i = 0, n = aw * ah; i < n; i++) alfa[i] = px[i * 4 + 3] / 255;
        } catch (e) { ESTADO.ultimoError = e; return false; }
        if (!alfa) return false;

        let lienzoOriginal = null;
        let urlOriginal = null;
        let sinOriginal = false;
        if (paquete.original && paquete.original.size > 0) {
            try {
                let url = URLS_ORIG.get(clave);
                if (!url) { url = URL.createObjectURL(paquete.original); URLS_ORIG.set(clave, url); }
                const img = await imagenDesde(url);
                const o = document.createElement('canvas');
                o.width = img.naturalWidth || W;
                o.height = img.naturalHeight || H;
                o.getContext('2d').drawImage(img, 0, 0, o.width, o.height);
                lienzoOriginal = o;
                urlOriginal = url;
            } catch (e) { ESTADO.ultimoError = e; }
        }
        if (!lienzoOriginal) {
            sinOriginal = true;
            const o = document.createElement('canvas');
            o.width = W; o.height = H;
            o.getContext('2d').drawImage(el, 0, 0, W, H);
            lienzoOriginal = o;
            urlOriginal = el.src || null;
        }

        aplicarParamsRecorte(paquete.params);
        let base = null;
        if (paquete.basePng) base = await mascaraCrudaDesdePng(paquete.basePng);
        const params = paquete.params || {};
        const cajaBase = params.cajaBase
            || (base && base.ancho === aw && base.alto === ah
                ? { ox: 0, oy: 0, dw: aw, dh: ah }
                : null);
        // `alfaIA` tiene que ser la BASE del perfil, no el recorte ya pintado:
        // `reprocesarPerfilMascara` calcula el delta del pincel contra esta.
        let alfaIA = new Float32Array(alfa);
        let perfilAplicado = '';
        if (base && cajaBase && !sinOriginal) {
            try {
                const crudo = new Float32Array(base.crudo.length);
                for (let i = 0; i < crudo.length; i++) crudo[i] = base.crudo[i] / 255;
                const baseLienzo = componerRecorte(
                    crudo, base.ancho, base.alto, lienzoOriginal, aw, ah, cajaBase, false);
                alfaIA = alfaDesdeLienzo(baseLienzo, aw, ah);
                perfilAplicado = firmaPerfilMascara();
            } catch (e) { ESTADO.ultimoError = e; }
        }

        ESTADO.imagenProcesada = raster;
        ESTADO.imagenOriginal = raster;
        ESTADO.rasterOriginal = raster;
        ESTADO.mascara = alfa;
        ESTADO.mascaraAncho = aw;
        ESTADO.mascaraAlto = ah;
        ESTADO.mascaraFinal = true;
        ESTADO.caja = { ox: 0, oy: 0, dw: aw, dh: ah };
        ESTADO.cajaBase = cajaBase;
        ESTADO.lienzoTrabajo = { aw, ah };
        ESTADO.lienzoOriginal = lienzoOriginal;
        ESTADO.urlOriginal = urlOriginal;
        ESTADO.alfaIA = alfaIA;
        ESTADO.perfilAplicado = perfilAplicado;
        ESTADO.baseCruda = base ? base.crudo : null;
        ESTADO.baseAncho = base ? base.ancho : 0;
        ESTADO.baseAlto = base ? base.alto : 0;
        ESTADO.claveSesion = clave;
        ESTADO.tokenImagen = (ESTADO.tokenImagen || 0) + 1;
        // Nada de la foto anterior puede quedar en las caches (misma lista que
        // `sesionCargar`, mas la capa de la vista Mascara).
        RETOQUE.original = null;
        RETOQUE.colorGrid = null;
        RETOQUE.colorClave = '';
        RETOQUE.capasClave = '';
        RETOQUE.capasSucias = true;
        RETOQUE.capaMascara = null;
        RETOQUE.mascaraClave = '';
        ESTADO.ventanaCaja = null;
        SESIONES.set(clave, sesionCapturar());
        sesionRecortar();
        if (sinOriginal) {
            avisar('No se encontró la foto original guardada: podés seguir borrando, pero no devolver zonas que ya estaban transparentes.', { kind: 'warn' });
        }
        return true;
    }

    /* =====================================================================
       FONDO NUEVO Y SOMBRA DE CONTACTO (lo que hace la app de retoque al final)
       ---------------------------------------------------------------------
       La eleccion de arquitectura, y es la que pidio el cliente: el fondo es
       un OBJETO APARTE, no se hornea en el recorte.

       Por que separado:
         - El recorte conserva su alfa intacta. Cambiar el fondo cien veces
           sigue dejando la misma imagen recortada, y "Quitar el fondo" vuelve
           a la transparencia sin reprocesar nada.
         - Para grabar a laser eso es fundamental: el sujeto tiene que seguir
           siendo editable por su cuenta (contorno, calado, tamano real) y el
           fondo es informacion de presentacion, no geometria del producto.
         - Al ser vectores (rectangulo, degradado, elipse) el JSON de la escena
             no crece: `exportJSON` guarda color y sueltos, no pixeles.
             Solo el tipo "imagen" y "desenfocar" meten un Raster, y ese es el
             mismo peso que tendria la foto si el cliente la importara a mano.

       El objeto se arma SIEMPRE en el MISMO padre del recorte y justo detras
       (`insertAbove` de nada / `insertBelow` del item), con la marca
       `data.ekkoFondoPara = clave` para poder reemplazarlo sin duplicar.
       ===================================================================== */

    const FONDO_ESPEC = {
        tipo: 'ninguno',
        color: '#ffffff',
        degA: '#f1f5f9',
        degB: '#94a3b8',
        degAngulo: 90,
        desenfoque: 18,
        imagen: null,          // { url, nombre }
        escala: 100,           // % de cobertura de la imagen de fondo
        opacidad: 100
    };

    const SOMBRA_ESPEC = {
        opacidad: 0,           // 0 = sin sombra
        suavidad: 55,          // 0 dura .. 100 muy difusa
        direccion: 180,        // 180 = cae hacia abajo
        aplastar: 30           // % de altura respecto del ancho
    };

    const TIPOS_FONDO = ['ninguno', 'color', 'degradado', 'desenfoque', 'imagen'];

    // Copia de los valores de arranque. Sirve para volver de CERO una foto que
    // nunca tuvo fondo: si solo se cambiara el tipo, quedaria puesto el
    // degradado (o la sombra) elegido para la foto anterior.
    const FONDO_CERO = { ...FONDO_ESPEC };
    const SOMBRA_CERO = { ...SOMBRA_ESPEC };

    /** Lee la eleccion guardada en el item, si es que ya tiene fondo. */
    function leerEspec(item) {
        const d = item && item.data && item.data.ekkoFondo;
        if (!d) return false;
        if (TIPOS_FONDO.indexOf(d.tipo) >= 0) FONDO_ESPEC.tipo = d.tipo;
        if (typeof d.color === 'string') FONDO_ESPEC.color = d.color;
        if (Array.isArray(d.deg)) {
            FONDO_ESPEC.degA = d.deg[0] || FONDO_ESPEC.degA;
            FONDO_ESPEC.degB = d.deg[1] || FONDO_ESPEC.degB;
            FONDO_ESPEC.degAngulo = Number(d.deg[2]) || 0;
        }
        if (Number.isFinite(d.desenfoque)) FONDO_ESPEC.desenfoque = d.desenfoque;
        if (d.imagen && d.imagen.url) FONDO_ESPEC.imagen = { url: d.imagen.url, nombre: d.imagen.nombre || 'imagen' };
        if (Number.isFinite(d.escala)) FONDO_ESPEC.escala = d.escala;
        if (Number.isFinite(d.opacidad)) FONDO_ESPEC.opacidad = d.opacidad;
        const s = d.sombra;
        if (s) {
            if (Number.isFinite(s.opacidad)) SOMBRA_ESPEC.opacidad = s.opacidad;
            if (Number.isFinite(s.suavidad)) SOMBRA_ESPEC.suavidad = s.suavidad;
            if (Number.isFinite(s.direccion)) SOMBRA_ESPEC.direccion = s.direccion;
            if (Number.isFinite(s.aplastar)) SOMBRA_ESPEC.aplastar = s.aplastar;
        }
        return true;
    }

    /** Lo que va en `data` del recorte: la receta, chica y sin pixeles. */
    function especParaData() {
        return {
            v: 1,
            tipo: FONDO_ESPEC.tipo,
            color: FONDO_ESPEC.color,
            deg: [FONDO_ESPEC.degA, FONDO_ESPEC.degB, FONDO_ESPEC.degAngulo],
            desenfoque: FONDO_ESPEC.desenfoque,
            escala: FONDO_ESPEC.escala,
            opacidad: FONDO_ESPEC.opacidad,
            imagen: FONDO_ESPEC.imagen ? { nombre: FONDO_ESPEC.imagen.nombre } : null,
            sombra: { ...SOMBRA_ESPEC }
        };
    }

    function fondoActivo() {
        if (SOMBRA_ESPEC.opacidad > 0) return true;
        if (FONDO_ESPEC.tipo === 'ninguno') return false;
        // "Imagen" sin imagen todavia no es un fondo: tratandolo como fondo la
        // ventana perderia el tablero de transparencia y la escena recibiria un
        // PNG vacio.
        if (FONDO_ESPEC.tipo === 'imagen') return !!(FONDO_ESPEC.imagen && FONDO_ESPEC.imagen.elemento);
        return true;
    }

    /**
     * Caja APRETADA del sujeto, en proporcion de la foto (0..1).
     *
     * Se necesita dos veces: para apoyar la sombra de contacto donde termina
     * el objeto (no donde termina el rectangulo de la foto) y para el recorte
     * de margen en la salida (paquete de exportacion).
     */
    function cajaAlfa() {
        const w = ESTADO.mascaraAncho, h = ESTADO.mascaraAlto;
        const m = ESTADO.mascara;
        if (!m || !(w > 0) || !(h > 0)) return null;
        let x0 = w, y0 = h, x1 = -1, y1 = -1;
        for (let y = 0; y < h; y++) {
            const fila = y * w;
            for (let x = 0; x < w; x++) {
                if (m[fila + x] < 0.5) continue;
                if (x < x0) x0 = x;
                if (x > x1) x1 = x;
                if (y < y0) y0 = y;
                if (y > y1) y1 = y;
            }
        }
        if (x1 < x0 || y1 < y0) return null;
        return { x0: x0 / w, y0: y0 / h, x1: (x1 + 1) / w, y1: (y1 + 1) / h };
    }

    /**
     * Dibuja el fondo elegido en un lienzo.
     *
     * El MISMO codigo sirve para la vista previa de la ventana y para el
     * raster que se aplica a la escena, asi que lo que se ve es lo que queda.
     */
    function pintarFondoEn(ctx, ancho, alto) {
        const t = FONDO_ESPEC.tipo;
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, FONDO_ESPEC.opacidad / 100));
        if (t === 'color') {
            ctx.fillStyle = FONDO_ESPEC.color;
            ctx.fillRect(0, 0, ancho, alto);
        } else if (t === 'degradado') {
            // El angulo se traduce a los dos extremos del eje, como el CSS.
            const a = (FONDO_ESPEC.degAngulo * Math.PI) / 180;
            const dx = Math.sin(a), dy = -Math.cos(a);
            const g = ctx.createLinearGradient(
                ancho / 2 - dx * ancho / 2, alto / 2 - dy * alto / 2,
                ancho / 2 + dx * ancho / 2, alto / 2 + dy * alto / 2);
            g.addColorStop(0, FONDO_ESPEC.degA);
            g.addColorStop(1, FONDO_ESPEC.degB);
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, ancho, alto);
        } else if (t === 'desenfoque') {
            const src = ESTADO.lienzoOriginal;
            if (src) {
                // `ctx.filter` esta soportado en Chrome, Firefox y Safari 16+.
                // Sin soporte, el filtro se ignora y queda la foto nitida de
                // fondo: peor que el desenfoque, pero no roto.
                const radio = Math.max(1, (FONDO_ESPEC.desenfoque / 100) * Math.min(ancho, alto) * 0.12);
                try { ctx.filter = 'blur(' + radio.toFixed(2) + 'px)'; } catch (_) {}
                cubrir(ctx, src, ancho, alto, 100);
                try { ctx.filter = 'none'; } catch (_) {}
            } else {
                ctx.fillStyle = FONDO_ESPEC.color;
                ctx.fillRect(0, 0, ancho, alto);
            }
        } else if (t === 'imagen') {
            const img = FONDO_ESPEC.imagen && FONDO_ESPEC.imagen.elemento;
            if (img) cubrir(ctx, img, ancho, alto, FONDO_ESPEC.escala);
        }
        ctx.restore();
    }

    /** Dibuja `src` centrado y recortado al rectangulo, con un % de tamano. */
    function cubrir(ctx, src, ancho, alto, escalaPct) {
        const sw = src.naturalWidth || src.width || 0;
        const sh = src.naturalHeight || src.height || 0;
        if (!(sw > 0) || !(sh > 0) || !(ancho > 0) || !(alto > 0)) return;
        const base = Math.max(ancho / sw, alto / sh);
        const e = base * Math.max(0.1, (escalaPct || 100) / 100);
        const dw = sw * e, dh = sh * e;
        ctx.drawImage(src, (ancho - dw) / 2, (alto - dh) / 2, dw, dh);
    }

    /**
     * Sombra de contacto, dibujada en el MISMO lienzo que el fondo.
     *
     * Geometria en unidades 0..1 del rectangulo de la foto, escalada al lienzo
     * que se le pase: asi la vista previa de la pantalla y el objeto que queda
     * en la escena salen del mismo calculo y con el mismo aspecto. Se apoya en
     * la caja APRETADA del sujeto (`cajaAlfa`), no en el rectangulo: si no, la
     * sombra flotaria en el aire cuando la foto tiene margen arriba y abajo.
     *
     * MEDIDO de diseño: la version vectorial (Path.Ellipse con degradado
     * radial de Paper) depende del marco unitario del relleno, que no se
     * comporta igual entre versiones, y el `shadowBlur` de canvas obliga a
     * hornear un bitmap grande. Un raster chico con degradado radial propio es
     * lo mas parecido al comportamiento de una app de retoque y lo mas predecible.
     *
     * Para grabar a laser la opacidad arranca en cero: si el cliente no la
     * sube, no se agrega NADA y el recorte queda igual que hoy.
     */
    function pintarSombraEn(ctx, ancho, alto) {
        const o = SOMBRA_ESPEC.opacidad;
        if (!(o > 0) || !(ancho > 0) || !(alto > 0)) return;
        const dentro = cajaAlfa();
        const x0 = dentro ? dentro.x0 * ancho : 0;
        const x1 = dentro ? dentro.x1 * ancho : ancho;
        const y1 = dentro ? dentro.y1 * alto : alto;
        const rx = Math.max(2, (x1 - x0) * 0.52);
        const ry = Math.max(2, rx * Math.max(0.05, SOMBRA_ESPEC.aplastar / 100));
        const ang = (SOMBRA_ESPEC.direccion * Math.PI) / 180;
        const caida = rx * 0.18;
        const cx = (x0 + x1) / 2 + Math.cos(ang) * caida;
        const cy = y1 - ry * 0.35 + Math.abs(Math.sin(ang)) * caida * 0.4;
        const alfa = Math.max(0, Math.min(0.9, o / 100));
        // `suavidad` corre el nucleo opaco de la campana: 0 = borde duro,
        // 100 = apenas un halo.
        const nucleo = Math.max(0.04, Math.min(0.9, 1 - SOMBRA_ESPEC.suavidad / 100));
        const g = ctx.createRadialGradient(cx, cy, Math.max(1, rx * 0.04), cx, cy, rx);
        g.addColorStop(0, 'rgba(0,0,0,' + alfa.toFixed(3) + ')');
        g.addColorStop(nucleo, 'rgba(0,0,0,' + (alfa * 0.55).toFixed(3) + ')');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(1, ry / rx);
        ctx.translate(-cx, -cy);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(cx, cy, rx, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
    }

    /** Fondo + sombra en un solo lienzo, listo para la escena o la ventana. */
    function lienzoFondoCompleto(ancho, alto) {
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(ancho));
        c.height = Math.max(1, Math.round(alto));
        const ctx = c.getContext('2d');
        pintarFondoEn(ctx, c.width, c.height);
        pintarSombraEn(ctx, c.width, c.height);
        return c;
    }

    // La vista previa del fondo se cachea: rehacer un lienzo con filtro de
    // desenfoque en cada cuadro de un arrastre cuesta decenas de milisegundos,
    // y el paneo con zoom se volveria a 20 fps (medido en otra ocasion por el
    // mismo motivo).
    let fondoVistaCache = null;

    function fondoFirma() {
        return [
            FONDO_ESPEC.tipo, FONDO_ESPEC.color, FONDO_ESPEC.degA, FONDO_ESPEC.degB,
            FONDO_ESPEC.degAngulo, FONDO_ESPEC.desenfoque, FONDO_ESPEC.escala,
            FONDO_ESPEC.opacidad, (FONDO_ESPEC.imagen && FONDO_ESPEC.imagen.nombre) || '-',
            SOMBRA_ESPEC.opacidad, SOMBRA_ESPEC.suavidad, SOMBRA_ESPEC.direccion,
            SOMBRA_ESPEC.aplastar,
            // La sombra se apoya en la caja del sujeto, que cambia con el
            // pincel: la resolucion de la mascara entra en la firma.
            ESTADO.mascaraAncho + 'x' + ESTADO.mascaraAlto
        ].join('|');
    }

    /** Lienzo del fondo al tamano de PANTALLA de la foto, para la ventana. */
    function fondoParaVista(anchoFoto, altoFoto) {
        if (!(anchoFoto > 0) || !(altoFoto > 0)) return null;
        const escala = Math.min(1, 2048 / Math.max(anchoFoto, altoFoto));
        const pw = Math.max(1, Math.round(anchoFoto * escala));
        const ph = Math.max(1, Math.round(altoFoto * escala));
        const firma = fondoFirma() + '@' + pw + 'x' + ph;
        if (fondoVistaCache && fondoVistaCache.firma === firma) return fondoVistaCache.lienzo;
        const lienzo = lienzoFondoCompleto(pw, ph);
        fondoVistaCache = { firma, lienzo };
        return lienzo;
    }

    /**
     * Crea o reemplaza el grupo de fondo del recorte en curso.
     *
     * Se llama al pulsar "Listo" y al cambiar cualquier control (para que la
     * escena y la ventana no se lleven nunca con dos fondos distintos).
     */
    function aplicarFondoEnEscena() {
        const r = imagenEnRetoque() || ESTADO.imagenProcesada;
        if (!r || !r.project || !paper || !paper.project) return false;
        const fusion = fusionEditActual();
        if (fusion && fusion.active !== r) return false;
        const clave = sesionClaveDe(r) || ESTADO.claveSesion;
        if (!clave) return false;
        // Primero se quita el grupo ANTERIOR de ESTA foto: si no, cada cambio de
        // control agregaria un fondo encima del viejo.
        quitarFondoEnEscena(clave);
        // La receta vive en el item recortado, no en el grupo: el grupo es
        // descartable (el cliente lo puede mover o borrar a mano) y la eleccion
        // no se pierde.
        try { r.data = { ...(r.data || {}), ekkoFondo: especParaData() }; } catch (e) { ESTADO.ultimoError = e; }
        if (!fondoActivo()) return true;
        if (fusion) window.EKKO_FUSION_EDIT.markDirty();

        const caja = r.getBounds();
        if (!caja || !(caja.width > 0) || !(caja.height > 0)) return false;
        if (![caja.x, caja.y, caja.width, caja.height].every(Number.isFinite)) return false;

        const grupo = new paper.Group({ insertFirst: false });
        grupo.name = 'ekko-fondo';
        grupo.data = { ekkoFondoPara: clave, ekkoFondoTipo: FONDO_ESPEC.tipo, source: 'fondo-ia' };

        // Resolucion del lienzo: PXELES, no unidades de proyecto. La capa de
        // diseno trabaja en milimetros (MEDIDO: una foto de 640 px ocupaba 22
        // unidades), asi que pedir el lienzo al tamano de la caja daba un fondo
        // de 22x22 px: bien para un color plano, basura para degradado,
        // desenfoque o imagen.
        //
        // El tope es 768 en el lado largo (no 2048): ESTE objeto vive en la
        // escena, dentro del historial y del proyecto guardado, y un degradado
        // de 1416 px pesaba 2 MB en base64 por cada cambio de control. La
        // SALIDA se hornea aparte y a resolucion completa (exportarRecorte pide
        // lienzoFondoCompleto al tamano natural de la foto), asi que el limite
        // de la escena no le cuesta un pixel al archivo que se entrega.
        const unidades = Math.max(caja.width, caja.height);
        const pxLado = Math.max(256, Math.min(768, Math.max(r.width || 0, r.height || 0)));
        const densidad = pxLado / unidades;
        const lienzo = lienzoFondoCompleto(
            Math.max(1, Math.round(caja.width * densidad)),
            Math.max(1, Math.round(caja.height * densidad)));
        let url;
        try { url = lienzo.toDataURL('image/png'); }
        catch (e) { ESTADO.ultimoError = e; return false; }

        // El mismo patron con el que la app importa una imagen (editor.js):
        // Raster por su 'source' y la colocacion en onLoad, porque el tamano real
        // del item no existe hasta que la imagen termina de decodificar.
        const rast = new paper.Raster({ source: url });
        // MEDIDO (2026-10-29): el Raster NACE en la capa activa, asi que siempre
        // tiene `parent`. Con `if (!rast.parent)` el raster nunca entraba al
        // grupo: el grupo quedaba vacio (0x0) y el fondo flotaba suelto en la
        // capa de diseno. Se agrega ya, antes de que decodifique.
        try { grupo.addChild(rast); } catch (e) { ESTADO.ultimoError = e; }
        const colocar = () => {
            try {
                rast.position = caja.center;
                rast.opacity = Math.max(0, Math.min(1, FONDO_ESPEC.opacidad / 100));
                if (paper.view) paper.view.update();
            } catch (e) { ESTADO.ultimoError = e; }
        };
        rast.onLoad = colocar;
        setTimeout(colocar, 0);

        // Detras del recorte y en su MISMO padre: asi comparte la contencion y el
        // recorte contra el mockup que la app ya hace con la pieza.
        try {
            const padre = r.parent;
            if (padre && padre.addChild) {
                const i = padre.children.indexOf(r);
                padre.insertChild(Math.max(0, i), grupo);
            } else {
                grupo.insertBelow(r);
            }
        } catch (e) { ESTADO.ultimoError = e; }
        try { if (paper.view) paper.view.update(); } catch (_) {}
        return true;
    }

    /** Quita el grupo de fondo de una foto (o de todas, si no hay clave). */
    function quitarFondoEnEscena(clave) {
        try {
            const capas = (paper.project && paper.project.layers) || [];
            const pila = [];
            for (const c of capas) pila.push(c);
            let tocados = 0;
            while (pila.length) {
                const it = pila.pop();
                if (!it) continue;
                const d = it.data;
                if (d && d.ekkoFondoPara && (!clave || d.ekkoFondoPara === clave)) {
                    try { it.remove(); tocados++; continue; } catch (_) {}
                }
                if (it.children) for (const h of it.children) pila.push(h);
            }
            return tocados;
        } catch (e) { ESTADO.ultimoError = e; return 0; }
    }

    /** Cambia el tipo de fondo desde la ventana (o desde fuera). */
    function ponerTipoFondo(tipo) {
        const t = TIPOS_FONDO.indexOf(tipo) >= 0 ? tipo : 'ninguno';
        FONDO_ESPEC.tipo = t;
        marcarTipoFondo();
        try { pintarLienzoVentana(); } catch (_) {}
        return true;
    }

    /** Mezcla cambios en la receta y refresca vista previa y escena. */
    function cambiarFondo(cambios, sinAplicar) {
        Object.assign(FONDO_ESPEC, cambios || {});
        try { pintarLienzoVentana(); } catch (_) {}
        if (!sinAplicar) { try { aplicarFondoEnEscena(); } catch (_) {} }
        return true;
    }

    function cambiarSombra(cambios) {
        Object.assign(SOMBRA_ESPEC, cambios || {});
        try { aplicarFondoEnEscena(); } catch (_) {}
        return true;
    }

    /** Estado visible de los botones de tipo y de las filas que corresponden. */
    function marcarTipoFondo() {
        const t = FONDO_ESPEC.tipo;
        for (const id of TIPOS_FONDO) {
            const el = document.getElementById('fondo-' + id);
            if (!el) continue;
            const on = t === id;
            el.classList.toggle('is-activo', on);
            el.setAttribute('aria-pressed', on ? 'true' : 'false');
        }
        const ver = (id, on) => { const el = document.getElementById(id); if (el) el.hidden = !on; };
        ver('fondo-fila-color', t === 'color');
        ver('fondo-fila-degradado', t === 'degradado');
        ver('fondo-fila-degradadoAngulo', t === 'degradado');
        ver('fondo-fila-desenfoque', t === 'desenfoque');
        ver('fondo-fila-imagen', t === 'imagen');
        ver('fondo-fila-ajuste', t === 'imagen' || t === 'desenfoque');
        ver('fondo-fila-opacidad', t !== 'ninguno');
    }

    /** Sincroniza los controles del panel con la receta (al abrir la ventana). */
    function pintarControlesFondo() {
        marcarTipoFondo();
        const set = (id, valor) => { const el = document.getElementById(id); if (el) el.value = valor; };
        const texto = (id, valor) => { const el = document.getElementById(id); if (el) el.textContent = valor; };
        set('fondo-color-valor', FONDO_ESPEC.color);
        set('fondo-deg-a', FONDO_ESPEC.degA);
        set('fondo-deg-b', FONDO_ESPEC.degB);
        set('fondo-deg-angle', String(FONDO_ESPEC.degAngulo));
        texto('fondo-deg-angle-val', FONDO_ESPEC.degAngulo + '°');
        set('fondo-desenfoque-cant', String(FONDO_ESPEC.desenfoque));
        texto('fondo-desenfoque-val', String(FONDO_ESPEC.desenfoque));
        set('fondo-imagen-escala', String(FONDO_ESPEC.escala));
        texto('fondo-imagen-escala-val', FONDO_ESPEC.escala + '%');
        set('fondo-opacidad', String(FONDO_ESPEC.opacidad));
        texto('fondo-opacidad-val', FONDO_ESPEC.opacidad + '%');
        const nombre = document.getElementById('fondo-imagen-nombre');
        if (nombre) nombre.textContent = (FONDO_ESPEC.imagen && FONDO_ESPEC.imagen.nombre) || 'Sin imagen';
        set('sombra-opacidad', String(SOMBRA_ESPEC.opacidad));
        texto('sombra-opacidad-val', SOMBRA_ESPEC.opacidad + '%');
        set('sombra-suavidad', String(SOMBRA_ESPEC.suavidad));
        texto('sombra-suavidad-val', String(SOMBRA_ESPEC.suavidad));
        set('sombra-direccion', String(SOMBRA_ESPEC.direccion));
        texto('sombra-direccion-val', SOMBRA_ESPEC.direccion + '°');
        set('sombra-aplastar', String(SOMBRA_ESPEC.aplastar));
        texto('sombra-aplastar-val', SOMBRA_ESPEC.aplastar + '%');
        // El halo no vive en una receta propia: es un parametro del motor
        // (CFG.DEFRINGE) que aplica a TODA la edicion. Al abrir la ventana el
        // deslizador tiene que mostrar el numero que el motor ya tiene puesto,
        // no el 0 que dice el HTML.
        const porcentajeHalo = Math.round(Math.max(0, Math.min(1, CFG.DEFRINGE || 0)) * 100);
        set('borde-halo', String(porcentajeHalo));
        texto('borde-halo-val', porcentajeHalo + '%');
    }

    /** Carga una imagen de fondo elegida por el cliente. */
    async function cargarImagenFondo(archivo) {
        if (!archivo) return false;
        const url = await new Promise((res, rej) => {
            const fr = new FileReader();
            fr.onload = () => res(String(fr.result));
            fr.onerror = () => rej(fr.error || new Error('no se pudo leer el archivo'));
            fr.readAsDataURL(archivo);
        });
        const elemento = await imagenDesde(url);
        FONDO_ESPEC.imagen = {
            url,
            nombre: archivo.name || 'imagen',
            elemento
        };
        FONDO_ESPEC.tipo = 'imagen';
        // La firma de la vista cacheada solo mira el NOMBRE del archivo: dos
        // imágenes distintas con el mismo nombre darian la vuelta anterior.
        fondoVistaCache = null;
        marcarTipoFondo();
        pintarControlesFondo();
        try { aplicarFondoEnEscena(); } catch (_) {}
        return true;
    }

    /** Clave del registro de fondo, emparejada con la clave de sesion. */
    function fondoClave(clave) {
        return String(clave) + '::fondo';
    }

    /**
     * Guarda la eleccion de fondo de la foto en curso en IndexedDB.
     *
     * La receta va en `data` del recorte (chica, viaja con el proyecto), pero
     * los PIXELES de una imagen de fondo no: un data URL dentro de `data`
     * engordaria el `.ekko.json`. La imagen vive aqui, y al reabrir se recupera
     * de la clave de sesion, que si esta en el proyecto.
     */
    function fondoPersistir() {
        const k = ESTADO.claveSesion;
        if (!k) return Promise.resolve(false);
        const img = FONDO_ESPEC.imagen;
        return FONDO.guardar(fondoClave(k), {
            receta: especParaData(),
            imagen: img && img.url ? { nombre: img.nombre || 'imagen', url: img.url } : null
        }).catch((e) => { ESTADO.ultimoError = e; return false; });
    }

    /**
     * Recupera la imagen de fondo despues de recargar o de abrir el proyecto
     * en otra maquina: la receta dice "imagen" pero los pixeles no viajan en
     * el JSON del proyecto.
     */
    async function fondoRestaurarImagen(clave) {
        if (FONDO_ESPEC.tipo !== 'imagen') return false;
        if (FONDO_ESPEC.imagen && FONDO_ESPEC.imagen.elemento) return false;
        if (!clave) return false;
        let guardado = null;
        try { guardado = await FONDO.leer(fondoClave(clave)); } catch (_) { guardado = null; }
        const url = guardado && guardado.imagen && guardado.imagen.url;
        if (!url) return false;
        try {
            FONDO_ESPEC.imagen = {
                url,
                nombre: (guardado.imagen && guardado.imagen.nombre) || 'imagen',
                elemento: await imagenDesde(url)
            };
        } catch (e) { ESTADO.ultimoError = e; return false; }
        fondoVistaCache = null;
        if (RETOQUE.activo) {
            pintarControlesFondo();
            try { pintarLienzoVentana(); } catch (_) {}
        }
        try { aplicarFondoEnEscena(); } catch (_) {}
        return true;
    }

    /** Vuelve a la eleccion por defecto: fondo transparente, sin sombra. */
    function fondoReiniciar() {
        Object.assign(FONDO_ESPEC, FONDO_CERO);
        Object.assign(SOMBRA_ESPEC, SOMBRA_CERO);
        fondoVistaCache = null;
    }

    /* =========================================================================
       SALIDA PROFESIONAL
       --------------------------------------------------------
       Los editores de retoque terminan con UN ARCHIVO, no con un objeto suelto en
       el lienzo. Para grabar a laser eso es lo que importa: el PNG con alfa es
       el recorte limpio, y el JPG con fondo es lo que se entrega o se cotiza.

       No tocan la escena: arman un lienzo aparte con la mascara EN CURSO, a la
       resolucion natural del arte (la misma con la que el recorte vive en el
       proyecto, ver `componerCalidad`). Por eso exportar nunca obliga a pulsar
       "Listo", y "Listo" nunca exporta nada.
       ========================================================================= */

    /** El recorte actual, en un lienzo a resolucion natural. */
    function lienzoRecorteFinal() {
        if (!ESTADO.mascara || !ESTADO.lienzoTrabajo) return null;
        const original = ESTADO.imagenOriginal;
        const elemento = original && original.getElement && original.getElement();
        const fuente = ESTADO.lienzoOriginal || elemento;
        if (!fuente) return null;
        const aw = ESTADO.lienzoTrabajo.aw, ah = ESTADO.lienzoTrabajo.ah;
        if (!(aw > 0) || !(ah > 0)) return null;
        const lienzo = componerRecorte(
            ESTADO.mascara, ESTADO.mascaraAncho, ESTADO.mascaraAlto, fuente, aw, ah,
            ESTADO.caja, ESTADO.mascaraFinal);
        return componerCalidad(lienzo, fuente, aw, ah);
    }

    /** Nombre de archivo derivado del item, sin caracteres que molestan. */
    function nombreDelRecorte(ext) {
        const r = imagenEnRetoque() || ESTADO.imagenProcesada;
        let base = (r && typeof r.name === 'string' && r.name.trim()) || '';
        base = base.replace(/\.(png|jpe?g|webp|gif|bmp|svg)$/i, '').replace(/[^\w\-. ]+/g, '');
        base = base.trim().replace(/\s+/g, '-').slice(0, 60);
        if (!base) base = 'ekko-recorte';
        return base + '-' + (ext === 'jpg' ? 'con-fondo' : 'sin-fondo') + '.' + ext;
    }

    function descargar(url, nombre) {
        const a = document.createElement('a');
        a.href = url;
        a.download = nombre;
        document.body.appendChild(a);
        a.click();
        a.remove();
        return true;
    }

    /**
     * Exporta el recorte. `formato` es 'png' (alfa) o 'jpg' (plano con fondo).
     *
     * `ajustado` recorta el margen transparente del PNG: el objeto queda justo
     * en el borde del archivo, que es lo que quiere el software de laser y lo
     * en una descarga. El JPG siempre conserva el encuadre de la
     * foto, porque el fondo ocupa todo el cuadro.
     */
    function exportarRecorte(formato, ajustado) {
        const recorte = lienzoRecorteFinal();
        if (!recorte) {
            avisar('No hay recorte que exportar todavía.', { kind: 'warn' });
            return false;
        }
        const W = recorte.width, H = recorte.height;
        let url = '', nombre = '';
        // MEDIDO (2026-10-29): el tamaño final se avisaba leyendo `sw`/`sh`, que
        // viven dentro del bloque del PNG. En 'png' el ReferenceError saltaba
        // DESPUES de la descarga: el archivo salia bien, pero el aviso nunca
        // aparecia y el click terminaba en error.
        let anchoFinal = W, altoFinal = H;
        try {
            if (formato === 'jpg') {
                const c = document.createElement('canvas');
                c.width = W; c.height = H;
                const g = c.getContext('2d');
                // El JPEG no tiene canal alfa: lo que no se pinte sale negro.
                // Sin fondo elegido se aplasta sobre blanco, que es la plancha
                // que se entrega.
                if (!fondoActivo()) { g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, H); }
                else g.drawImage(lienzoFondoCompleto(W, H), 0, 0, W, H);
                g.drawImage(recorte, 0, 0, W, H);
                url = c.toDataURL('image/jpeg', 0.92);
                nombre = nombreDelRecorte('jpg');
            } else {
                const caja = ajustado ? cajaAlfa() : null;
                let sx = 0, sy = 0, sw = W, sh = H;
                if (caja) {
                    sx = Math.floor(caja.x0 * W);
                    sy = Math.floor(caja.y0 * H);
                    sw = Math.max(1, Math.ceil((caja.x1 - caja.x0) * W));
                    sh = Math.max(1, Math.ceil((caja.y1 - caja.y0) * H));
                }
                const c = document.createElement('canvas');
                c.width = sw; c.height = sh;
                const g = c.getContext('2d');
                g.drawImage(recorte, sx, sy, sw, sh, 0, 0, sw, sh);
                url = c.toDataURL('image/png');
                nombre = nombreDelRecorte('png');
                anchoFinal = sw; altoFinal = sh;
            }
        } catch (e) {
            ESTADO.ultimoError = e;
            avisar('El navegador no pudo generar ese archivo. Probá con "Listo" y exportá desde el editor.', { kind: 'error' });
            return false;
        }
        descargar(url, nombre);
        const lado = anchoFinal + '×' + altoFinal;
        avisar('Descargando ' + nombre + ' (' + lado + ' px).', { kind: 'info' });
        return true;
    }

    function abrirRetoque() {
        const ventana = document.getElementById('ventana-editar-fondo');
        // Si YA esta abierto, no se reinicia NADA: ni zoom, ni paneo, ni
        // historial. MEDIDO: `elegirPincel()` (el camino del panel flotante)
        // llamaba a esta funcion y al cambiar de herramienta se perdia el
        // zoom y el paneo, el historial volvia al recorte de la IA y el
        // cartel quedaba en 2400% mientras la foto volvia al encaje.
        if (RETOQUE.activo && ventana && ventana.classList.contains('vf-visible')) return true;
        // El zoom de la ventana arranca limpio en cada apertura.
        RETOQUE.zoomVentana = 1;
        RETOQUE.panVentana = { x: 0, y: 0 };
        marcarZoom();
        // La vista arranca en Compuesto en cada apertura. MEDIDO: dejar la
        // ultima vista del cliente (por ejemplo Mascara) hacia que al volver a
        // abrir "Editar Fondo" la foto se viera en blanco y negro y el aviso
        // natural era "se rompio la imagen".
        RETOQUE.vista = 'compuesto';
        RETOQUE.split = 0.5;
        RETOQUE.capaMascara = null;
        marcarVistaActiva();
        // QUE imagen se edita (v11.31): la SELECCIONADA si tiene recorte
        // guardado; sin seleccion, la ultima procesada. ANTES se abria
        // SIEMPRE la ultima procesada: el cliente procesa dos fotos, pulsa
        // "Editar fondo" sobre la primera (seleccionada) y la ventana abria
        // la segunda: retocaba sin saberlo la otra foto (reporte 2026-10-24).
        const rSel = imagenEnRetoque();
        const sinSeleccion = !window.selectedItem
            && !(Array.isArray(window.selectedItems) && window.selectedItems.length);
        if (rSel && !sinSeleccion) {
            if (!(rSel.data && rSel.data.quitarFondoIA)) {
                // Seleccion sin recorte: NO abrir otra foto por debajo, eso
                // era exactamente el reporte del cliente.
                avisar('La imagen seleccionada todavía no tiene fondo quitado. Procesála primero.', { kind: 'warn' });
                return false;
            }
            const claveSel = sesionClaveDe(rSel);
            if (!claveSel) {
                // Marca sin sesion: solo pasa tras recargar la pagina (el
                // paquete vive en memoria del modulo). Nunca abrir "otra foto
                // por debajo" en silencio: eso era el reporte del cliente.
                avisar('No hay sesión de edición para esta imagen. Quitá el fondo de nuevo para retocarla.', { kind: 'warn' });
                return false;
            }
            if (claveSel !== ESTADO.claveSesion) {
                if (!SESIONES.has(claveSel)) {
                    // La pagina se recargo (o el modulo perdio la memoria).
                    // Antes esto terminaba en un aviso de "edicion perdida" y
                    // habia que volver a quitar el fondo: se perdia el recorte
                    // de la IA y TODO el retoque a mano. Ahora el paquete esta
                    // en IndexedDB y se reconstruye solo.
                    //
                    // `abrirRetoque` sigue siendo sincrona a proposito: la
                    // llaman los botones, los atajos y el puente de comandos, y
                    // todos miran su `true`/`false`. La reconstruccion va en un
                    // `then` y reentra sola cuando termina; el `recargando`
                    // corta la carrera de dos clics seguidos.
                    if (RETOQUE.recargando === claveSel) return false;
                    RETOQUE.recargando = claveSel;
                    avisar('Recuperando la edición de esta imagen…', { kind: 'info' });
                    sesionReconstruir(claveSel, rSel).then((ok) => {
                        RETOQUE.recargando = null;
                        if (!ok) {
                            avisar('No se pudo recuperar la edición de esta imagen. El recorte sigue igual; volvé a quitar el fondo para retocarlo.', { kind: 'warn' });
                            return;
                        }
                        try { abrirRetoque(); } catch (e) { ESTADO.ultimoError = e; }
                    }).catch((e) => {
                        RETOQUE.recargando = null;
                        ESTADO.ultimoError = e;
                        avisar('No se pudo recuperar la edición de esta imagen.', { kind: 'error' });
                    });
                    return false;
                }
                if (!sesionCargar(claveSel, rSel)) {
                    avisar('Primero quitá el fondo, después retocá el recorte.', { kind: 'warn' });
                    return false;
                }
            }
        }
        if (!ESTADO.imagenProcesada || !ESTADO.mascara) {
            avisar('Primero quitá el fondo, después retocá el recorte.', { kind: 'warn' });
            return false;
        }
        if (!RETOQUE.original) {
            // Float32Array y NO Uint8ClampedArray: ver la nota de
            // `RETOQUE.original`. Con Uint8ClampedArray la copia redondeaba la
            // mascara entera a 0/1.
            RETOQUE.original = new Float32Array(ESTADO.mascara);
        }
        // La mascara de retoque pasa a la resolucion de trabajo, ya procesada:
        // el pincel deja de pintar sobre la grilla de 320 (que se veia
        // escalonada) y recomponer deja de alterar el contorno entero.
        if (!mascaraATrabajo()) {
            avisar('No se pudo preparar la máscara para editar.', { kind: 'error' });
            return false;
        }
        // El historial arranca en el recorte de la IA: Deshacer y Rehacer
        // trabajan sobre este retoque, no sobre la escena del editor.
        historialReiniciar();
        if (!ventana) {
            avisar('No se encontró la ventana de editar.', { kind: 'error' });
            return false;
        }
        RETOQUE.activo = true;

        // La barra REEMPLAZA a la contextual: ocupa su misma banda y se queda
        // sola. Antes convivan las dos con los mismos botones duplicados, y la
        // contextual seguia apareciendo encima.
        // La ventana es a pantalla completa: lienzo a la izquierda, panel a la
        // derecha. Reemplaza por completo a la barra contextual, asi que nunca
        // hay dos superficies con los mismos botones a la vez.
        ventana.style.display = 'grid';
        ventana.classList.add('vf-visible');

        // Vista de edicion: la foto a pantalla completa y solo las
        // herramientas. Es lo que pidio el cliente; antes seguian viéndose el
        // producto entero y los paneles de al lado, que para retocar el pelo
        // sobran y estorban.
        document.body.classList.add('ekko-modo-retoque');
        entrarEnVistaCompleta();

        // La tira de parametros se cierra. MEDIDO en el navegador: al pasar
        // de "Quitar Fondo" a "Editar Fondo" se quedaban las dos barras a la
        // vez, la de parametros abajo y la de edicion arriba.
        //
        // El cierre va en un turno siguiente a proposito: el boton dispara su
        // cadena de manejadores DESPUES de este retorno, y si se cierra ahora
        // el mismo boton la vuelve a abrir. Cerrando en el siguiente turno se
        // gana esa carrera.
        try {
            setTimeout(() => {
                try {
                    if (typeof window.EKKO_PARAMETROS?.cerrar === 'function') {
                        window.EKKO_PARAMETROS.cerrar();
                    }
                } catch (_) {}
            }, 0);
        } catch (_) {}

        // La transparencia de lo quitado se ENCIENDE SOLA al entrar a editar.
        // Antes era un interruptor que el cliente tenia que encontrar y
        // activar, y no era lo pedido: lo que quiere ver es QUE quito la
        // automatica sin tener que pedirlo.
        RETOQUE.verQuitado = true;
        marcarVerQuitado();

        // La seccion Fondo arranca con LO QUE YA TIENE esta foto, no con la
        // eleccion de la foto anterior: si no, "Editar Fondo" mostraria un
        // degradado puesto sobre una imagen que nunca lo tuvo.
        const itemAbierto = imagenEnRetoque() || ESTADO.imagenProcesada;
        if (!leerEspec(itemAbierto)) fondoReiniciar();
        pintarControlesFondo();

        // La receta vive en `data` del recorte, pero los pixeles de una imagen
        // de fondo no: un data URL ahi pesaria medio proyecto. Se recuperan de
        // IndexedDB con la clave de sesion, que si viaja en el proyecto.
        if (FONDO_ESPEC.tipo === 'imagen' && !(FONDO_ESPEC.imagen && FONDO_ESPEC.imagen.elemento)) {
            const claveAbierta = sesionClaveDe(itemAbierto) || ESTADO.claveSesion;
            fondoRestaurarImagen(claveAbierta).then((ok) => {
                if (ok || !RETOQUE.activo) return;
                if (FONDO_ESPEC.tipo !== 'imagen') return;
                FONDO_ESPEC.imagen = null;
                ponerTipoFondo('ninguno');
                try { aplicarFondoEnEscena(); } catch (_) {}
                avisar('No se encontró la imagen de fondo de esta foto. Volvé a elegirla si la querías puesta.', { kind: 'warn' });
            }).catch(() => {});
        }

        marcarPincelActivo();
        try { pintarTira(); } catch (e) { ESTADO.ultimoError = e; }
        try { pintarLienzoVentana(); }
        catch (e) { ESTADO.ultimoError = e; try { console.warn('[EKKO RECORTE] no se pudo pintar la ventana:', e); } catch (_) {} }
        return true;
    }

    /**
     * Recorta el rectangulo que cambio entre dos mascaras.
     *
     * Devuelve `{ x0, y0, w, h, antes, despues }` con SOLO ese recuadro, o
     * `null` si no cambio ningun pixel. Es lo que mantiene barato el historial
     * a resolucion de trabajo: un trazo guarda su circulo, no 1,4 M de pixeles.
     */
    function historialRegion(antes, despues) {
        const w = ESTADO.mascaraAncho, h = ESTADO.mascaraAlto;
        if (!antes || !despues || antes.length !== despues.length) return null;
        if (antes.length !== w * h) return null;
        let x0 = w, y0 = h, x1 = -1, y1 = -1;
        for (let y = 0; y < h; y++) {
            const f = y * w;
            for (let x = 0; x < w; x++) {
                if (antes[f + x] === despues[f + x]) continue;
                if (x < x0) x0 = x;
                if (x > x1) x1 = x;
                if (y < y0) y0 = y;
                if (y > y1) y1 = y;
            }
        }
        if (x1 < 0) return null;
        const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
        const a = new Float32Array(cw * ch);
        const d = new Float32Array(cw * ch);
        for (let y = 0; y < ch; y++) {
            const src = (y0 + y) * w + x0;
            a.set(antes.subarray(src, src + cw), y * cw);
            d.set(despues.subarray(src, src + cw), y * cw);
        }
        return { x0, y0, w: cw, h: ch, antes: a, despues: d };
    }

    function historialBytes() {
        let b = HISTORIAL.base ? HISTORIAL.base.byteLength : 0;
        for (const p of HISTORIAL.pasos) b += p.antes.byteLength + p.despues.byteLength;
        return b;
    }

    /**
     * Tira el paso mas viejo SIN perder el estado 0: su efecto se aplica a
     * `base`, que pasa a representar el estado siguiente. Asi se puede seguir
     * deshaciendo hasta el nuevo estado 0 sin guardar copias completas.
     */
    function historialAbsorberPrimero() {
        if (!HISTORIAL.pasos.length || HISTORIAL.indice <= 0) return;
        const p = HISTORIAL.pasos.shift();
        const w = ESTADO.mascaraAncho;
        for (let y = 0; y < p.h; y++) {
            HISTORIAL.base.set(
                p.despues.subarray(y * p.w, y * p.w + p.w),
                (p.y0 + y) * w + p.x0);
        }
        HISTORIAL.indice -= 1;
    }

    /**
     * Re-basa TODO el historial del retoque cuando cambia el perfil.
     *
     * Si Borde/Suavizar se mueve con la ventana abierta o despues de cerrarla,
     * la base de la mascara cambia. Los pasos guardados son DELTAS de pincel:
     * se conservan, pero hay que volver a expresarlos sobre la base nueva. Sin
     * esto, Deshacer devolveria el contorno con el perfil viejo y el siguiente
     * trazo se anotaria contra una base que ya no existe.
     */
    function historialRebasarPerfil(nuevaBase, baseAnterior) {
        const n = nuevaBase ? nuevaBase.length : 0;
        if (!n || !baseAnterior || baseAnterior.length !== n
            || !HISTORIAL.base || HISTORIAL.base.length !== n
            || !HISTORIAL.ultimo || HISTORIAL.ultimo.length !== n) {
            historialReiniciar();
            return;
        }
        const valor = (v, j) => {
            const x = nuevaBase[j] + (v - baseAnterior[j]);
            return x < 0 ? 0 : x > 1 ? 1 : x;
        };
        const mapearCompleto = (origen) => {
            const salida = new Float32Array(n);
            for (let i = 0; i < n; i++) salida[i] = valor(origen[i], i);
            return salida;
        };
        HISTORIAL.base = mapearCompleto(HISTORIAL.base);
        HISTORIAL.ultimo = mapearCompleto(HISTORIAL.ultimo);
        const ancho = ESTADO.mascaraAncho;
        HISTORIAL.pasos = HISTORIAL.pasos.map((paso) => {
            const mapearRegion = (origen) => {
                const salida = new Float32Array(origen.length);
                for (let y = 0; y < paso.h; y++) {
                    const destino = y * paso.w;
                    const global = (paso.y0 + y) * ancho + paso.x0;
                    for (let x = 0; x < paso.w; x++) {
                        salida[destino + x] = valor(origen[destino + x], global + x);
                    }
                }
                return salida;
            };
            return {
                ...paso,
                antes: mapearRegion(paso.antes),
                despues: mapearRegion(paso.despues)
            };
        });
        actualizarBotonesRetoque();
    }

    /**
     * Deja el historial en el estado actual.
     *
     * El paso 0 es la mascara con la que se ABRE la ventana: el recorte
     * ACTUAL, ya con el perfil Borde/Suavizar que el cliente ve en el lienzo.
     * No se usa `alfaIA` porque es el perfil del momento de Quitar Fondo: si
     * despues movio los sliders, Deshacer lo devolveria a un recorte que ya
     * no ve. Al abrir, base y actual son la misma mascara, asi que no hay
     * paso inicial (pasos = 0, paso = 0).
     */
    function historialReiniciar() {
        HISTORIAL.pasos = [];
        HISTORIAL.indice = 0;
        HISTORIAL.base = null;
        HISTORIAL.ultimo = null;
        if (!ESTADO.mascara || !(ESTADO.mascara.length > 0)) return;
        HISTORIAL.base = new Float32Array(ESTADO.mascara);
        HISTORIAL.ultimo = new Float32Array(ESTADO.mascara);
        actualizarBotonesRetoque();
    }

    /**
     * Guarda el estado ACTUAL como un paso nuevo. Se llama al SOLTAR el pincel
     * (un trazo = un paso) y al aplicar una zona en Asistido (un toque = un paso).
     */
    function historialAnotar() {
        if (!ESTADO.mascara || !(ESTADO.mascara.length > 0)) return;
        if (!HISTORIAL.base) {
            HISTORIAL.base = new Float32Array(ESTADO.mascara);
            HISTORIAL.ultimo = new Float32Array(ESTADO.mascara);
            HISTORIAL.pasos = [];
            HISTORIAL.indice = 0;
            actualizarBotonesRetoque();
            return;
        }
        // Si se habia deshecho, lo que estaba "adelante" se descarta: no se
        // puede rehacer sobre una rama nueva (comportamiento de historial ramificado).
        if (HISTORIAL.indice < HISTORIAL.pasos.length) {
            HISTORIAL.pasos.length = HISTORIAL.indice;
        }
        const paso = historialRegion(HISTORIAL.ultimo, ESTADO.mascara);
        if (!paso) {
            // El trazo no cambio ningun pixel (por ejemplo un toque fuera del
            // sujeto): no se anota un paso vacio.
            actualizarBotonesRetoque();
            return;
        }
        HISTORIAL.pasos.push(paso);
        HISTORIAL.indice = HISTORIAL.pasos.length;
        HISTORIAL.ultimo.set(ESTADO.mascara);
        // Recorte por memoria: se tiran los MAS VIEJOS, nunca el actual y
        // nunca el estado 0.
        while (HISTORIAL.pasos.length > 1
            && (HISTORIAL.pasos.length + 1 > HISTORIAL.LIMITE_PASOS
                || historialBytes() > HISTORIAL.LIMITE_BYTES)) {
            historialAbsorberPrimero();
        }
        actualizarBotonesRetoque();
    }

    /** Lleva la mascara al paso `i` del historial y repinta. */
    function historialIr(i) {
        if (!ESTADO.mascara || !HISTORIAL.base) return false;
        if (i < 0 || i > HISTORIAL.pasos.length) return false;
        if (i === HISTORIAL.indice) return false;
        const w = ESTADO.mascaraAncho;
        const escribir = (vals, paso) => {
            for (let y = 0; y < paso.h; y++) {
                ESTADO.mascara.set(
                    vals.subarray(y * paso.w, y * paso.w + paso.w),
                    (paso.y0 + y) * w + paso.x0);
            }
        };
        if (i < HISTORIAL.indice) {
            for (let k = HISTORIAL.indice; k > i; k--) {
                escribir(HISTORIAL.pasos[k - 1].antes, HISTORIAL.pasos[k - 1]);
            }
            if (i === 0) ESTADO.mascara.set(HISTORIAL.base);
        } else {
            for (let k = HISTORIAL.indice; k < i; k++) {
                escribir(HISTORIAL.pasos[k].despues, HISTORIAL.pasos[k]);
            }
        }
        HISTORIAL.indice = i;
        HISTORIAL.ultimo.set(ESTADO.mascara);
        recomponerDesdeMascara();
        dibujarCapaQuitado();
        try { pintarLienzoVentana(true); } catch (_) {}
        actualizarBotonesRetoque();
        try { if (window.saveHistory) window.saveHistory(); } catch (_) {}
        return true;
    }

    /** Pinta el estado de los botones: apagados cuando no queda nada que hacer. */
    function actualizarBotonesRetoque() {
        const d = document.getElementById('btn-deshacer-fondo');
        const r = document.getElementById('btn-rehacer-fondo');
        if (d) d.disabled = !(HISTORIAL.indice > 0);
        if (r) r.disabled = !(HISTORIAL.indice < HISTORIAL.pasos.length);
    }

    /**
     * "Deshacer" DENTRO del retoque: retrocede UN paso, como en las apps de
     * retoque. Cuando se agotan los pasos llega al recorte de la IA, que es
     * lo que este boton hacia antes; no se pierde el trabajo de fondo ni se
     * vuelve a correr la inferencia.
     */
    function deshacerRetoque() {
        if (!HISTORIAL.base) {
            avisar('Todavía no retocaste nada.', { kind: 'info' });
            return false;
        }
        if (HISTORIAL.indice <= 0) {
            avisar('No hay más pasos para deshacer.', { kind: 'info' });
            return false;
        }
        return historialIr(HISTORIAL.indice - 1);
    }

    /** "Rehacer": vuelve al paso que se acaba de deshacer. */
    function rehacerRetoque() {
        if (!HISTORIAL.base) return false;
        if (HISTORIAL.indice >= HISTORIAL.pasos.length) {
            avisar('No hay nada para rehacer.', { kind: 'info' });
            return false;
        }
        return historialIr(HISTORIAL.indice + 1);
    }

    function cerrarRetoque() {
        RETOQUE.activo = false;
        RETOQUE.puntero = false;
        RETOQUE.verQuitado = false;
        // Al abrir la ventana el lienzo se acerca al recorte (entrarEnVistaCompleta).
        // Faltaba volver: el cliente cerraba Editar Fondo y el editor quedaba
        // con un zoom que no eligio. Se devuelve la vista exacta que tenia.
        salirDeVistaCompleta();
        const vf = document.getElementById('ventana-editar-fondo');
        if (vf) { vf.style.display = 'none'; vf.classList.remove('vf-visible'); }
        document.body.classList.remove('ekko-modo-retoque');
        marcarVerQuitado();
        RETOQUE.capaMascara = null;
        RETOQUE.mascaraClave = '';
        const cur = document.getElementById('cursor-pincel');
        if (cur) { cur.style.display = 'none'; cur.dataset.visible = ''; }
        marcarPincelActivo();
        // El fondo y la sombra se escriben en la escena AL CERRAR, por cualquier
        // via (Listo, la X o el Esc). Los deslizadores solo repintan la ventana
        // mientras se arrastran; si el ultimo movimiento no se soltaba con
        // `change`, sin esto el editor quedaria con un fondo distinto del que el
        // cliente vio hasta el ultimo pixel.
        try { aplicarFondoEnEscena(); } catch (e) { ESTADO.ultimoError = e; }
        // La sesion de la foto que se cierra queda guardada: reabrirla mas
        // tarde (o editar otra y volver a esta) conserva su mascara y sus
        // retoques (v11.31). Sirve para el cierre por Listo y por la X.
        if (ESTADO.claveSesion) sesionGuardar();
        try { if (window.saveHistory) window.saveHistory(); } catch (_) {}
        return true;
    }

    /**
     * Marca que herramienta esta activa.
     *
     * Antes se hacia con `outline: 3px solid #0f172a`: un contorno azul casi
     * negro sobre una interfaz oscura, que de noche no se ve. Y el color del
     * boton no cambiaba, asi que la unica senal de cual brush estaba activo
     * era ese contorno casi invisible. Era exactamente la duda que el cliente
     * planteo: "no puedo identificar cual borra o cual restaura".
     *
     * Ahora el estado se marca en la clase `is-activo` y en `aria-pressed`, y
     * el CSS pinta el boton entero (fondo y borde tintados por herramienta) con
     * el MISMO color que el cursor sobre el lienzo.
     */
    function marcarPincelActivo() {
        const par = [
            [document.getElementById('pincel-borrar'), 'borrar'],
            [document.getElementById('pincel-restaurar'), 'restaurar']
        ];
        for (const [el, clave] of par) {
            if (!el) continue;
            const on = RETOQUE.activo && RETOQUE.modo === clave;
            el.classList.toggle('is-activo', on);
            el.setAttribute('aria-pressed', on ? 'true' : 'false');
        }
        // El modo (asistido/manual) tambien es estado visible, por el mismo
        // motivo: si no se ve, el cliente no sabe por que el toque no pintó.
        const ma = document.getElementById('modo-asistido');
        const mm = document.getElementById('modo-manual');
        if (ma) { ma.classList.toggle('is-activo', !RETOQUE.manual); ma.setAttribute('aria-pressed', RETOQUE.manual ? 'false' : 'true'); }
        if (mm) { mm.classList.toggle('is-activo', RETOQUE.manual); mm.setAttribute('aria-pressed', RETOQUE.manual ? 'true' : 'false'); }

        // Mientras se edita el recorte, la tira de parametros flotante deja de
        // recibir el puntero: esta `position: fixed` y se monta encima del
        // lienzo, con lo que se comia cada trazo del pincel. MEDIDO: sin esto
        // `pintarPincel` se llamaba 0 veces y el pincel no hacia nada.
        const tira = document.querySelector('.ekko-param-surface');
        if (tira) tira.classList.toggle('ekko-sin-puntero', RETOQUE.activo);

        // El tamaño del pincel se ve SIEMPRE, en los dos modos. MEDIDO: antes solo
        // aparecia en Manual y el cliente lo pidió así: en Asistido
        // también se pincel, y sin el control no se sabe qué tan fina va a ser
        // la pasada.
        const grupo = document.getElementById('grupo-tamano');
        if (grupo) grupo.hidden = false;

        // La ayuda tiene que explicar el modo que esta activo. MEDIDO: el texto
        // se quedaba siempre en el de Asistido y en Manual el cliente leia que
        // los objetos se detectaban solos, que es justo lo que ese modo no hace.
        const ayuda = document.getElementById('ayuda-modo');
        if (ayuda) {
            ayuda.textContent = RETOQUE.manual
                ? 'Pinta para quitar. Con Restaurar vuelve lo que se ve bajo los cuadros.'
                : 'Tocá una zona y se detecta sola por colores similares: crece hasta el borde real. El círculo es la ventana de donde se toma el color.';
        }
    }

    /**
     * Pixeles de MASCARA por pixel de PANTALLA, en la ventana de edicion.
     *
     * Es el INVERSO EXACTO del mapeo de `pantallaAMascara`: ahi un pixel de
     * pantalla son `caja.esc` pixeles naturales de la foto, y un pixel natural
     * son `c.dw/nW` pixeles de mascara. Con eso, un pixel de pantalla vale
     * `c.dw / (nW * caja.esc)` pixeles de mascara.
     *
     * MEDIDO, y era la causa del defecto que reporto el cliente ("el circulo
     * pintado sale mas grande que el anillo del cursor", y "el pincel no mide
     * lo que dice"): el radio se convertia con
     * `esc * (anchoFoto / mascaraAncho)`, que SOLO coincide con esto cuando la
     * foto llena el ancho de la mascara (foto apaisada) y da otro numero en
     * las demas. Con este factor, el circulo pintado y el anillo del cursor
     * salen del MISMO numero y no pueden separarse.
     */
    function factorPantallaAMascara() {
        const caja = ESTADO.ventanaCaja;
        if (!caja || !(caja.esc > 0)) return 0;
        const c = ESTADO.caja || { ox: 0, oy: 0, dw: ESTADO.mascaraAncho, dh: ESTADO.mascaraAlto };
        // La escala es la de la foto DIBUJADA en la ventana: ventanaCaja la
        // guarda y pantallaAMascara usa la misma. Antes se le preguntaba el
        // tamano natural al item SELECCIONADO del mockup: si la seleccion era
        // otra pieza, el factor mezclaba las geometrias de dos fotos y el
        // radio pintado y el anillo dejaban de coincidir.
        if (!(caja.natW > 0) || !(c.dw > 0)) return 0;
        return c.dw / (caja.natW * caja.esc);
    }

    function actualizarCursor(ev) {
        const cur = document.getElementById('cursor-pincel');
        if (!cur) return;
        // Se muestra en LOS DOS MODOS. Antes solo aparecia en Manual, asi que
        // en Asistido el cliente no tenia ninguna referencia de que herramenta
        // estaba activa ni de cuan fina seria la pasada: lo reporto como "el
        // puntero aun no se colorea ni se muestra el tamano del pincel".
        if (!RETOQUE.activo) { cur.style.display = 'none'; cur.dataset.visible = ''; return; }
        // El numero del control es el DIAMETRO del pincel EN PANTALLA, que es
        // como lo piensa cualquiera: lo que dice el numero es lo que se ve.
        //
        // MEDIDO, y este era el defecto que reporto el cliente ("el circulo
        // pintado sale mas grande que el anillo del cursor" y "el pincel no
        // mide lo que dice"): antes el numero se multiplicaba por la escala de
        // la ventana, asi que el anillo de la pantalla y el circulo que se
        // pintaba NO eran el mismo circulo. Con el numero siendo directamente
        // el diametro en pantalla, el anillo y la pintura salen del MISMO
        // numero por construccion y no pueden separarse.
        //
        // Y es lo que hace la IA de retoque, medido en su comportamiento: el circulo del
        // cursor mide en pantalla lo que dice el control y NO cambia con el
        // zoom de la ventana (medido: 24 px con zoom alto y 57 px con zoom
        // medio, con el control en el mismo lugar). O sea que el pincel se
        // mide en pixeles de pantalla, no de imagen.
        //
        // Y en ASISTIDO el anillo mide Y representa LA VENTANA DE MUESTREO del
        // color (v11.29): el radio del pincel ya no acota la zona detectada,
        // es la zona de la que se toma el color dominante (marcarZonaAsistida
        // usa exactamente este diametro via factorPantallaAMascara). El CSS lo
        // dibuja PUNTEADO ([data-modo-visual="asistido"]) para que no se
        // confunda con el pincel manual. Antes era un punto fijo de 10 px: el
        // cliente veia un "pincel chico" y el toque cubria un circulo enorme
        // (44 veces mayor, medido) - reportado 2026-10-23.
        //
        // Con la semantica v11.29 la zona detectada NO depende del tamano:
        // crece por colores similares hasta el borde real; el tamano solo
        // elige LA VENTANA DE MUESTREO (interferencia real, como el borrador
        // del muestreo del color): un pincel chico muestrea una zona fina para
        // detalles, uno grande toma el color de una zona amplia cuando no se
        // sabe bien donde cae el toque.
        const d = RETOQUE.manual ? Math.max(4, RETOQUE.radio) : Math.max(12, RETOQUE.radio * 2);
        cur.style.width = d + 'px';
        cur.style.height = d + 'px';
        cur.dataset.modo = RETOQUE.modo;
        if (ev) {
            cur.style.left = ev.clientX + 'px';
            cur.style.top = ev.clientY + 'px';
            cur.style.display = 'block';
            cur.dataset.visible = '1';
            cur.dataset.tam = String(Math.round(RETOQUE.radio));
            // En Asistido el radio es la VENTANA DE MUESTREO del color, no el
            // ancho de un pincel ni el alcance de la zona detectada. Decirlo
            // evita que se piense que se va a pintar un circulo de ese tamaño.
            cur.dataset.modoVisual = RETOQUE.manual ? 'pincel' : 'asistido';
        }
    }

    /**
     * Colores de la foto a la resolucion de la mascara (una sola vez por foto).
     *
     * El modo asistido necesita poder preguntar "este pixel se parece a
     * aquel?" mirando la FOTOGRAFIA, no solo el recorte: es lo que dice la
     * documentacion oficial de la IA de recorte ("analyses the color of the pixels and the
     * content of the image"). Sin esta rejilla no hay con que decidir.
     */
    function rejillaDeColor() {
        const r = imagenEnRetoque() || ESTADO.imagenProcesada;
        if (!r || !(ESTADO.mascaraAncho > 0)) return null;
        // La clave identifica la FOTO, no solo el tamano: la mascara de dos
        // productos cuadrados mide lo mismo y la rejilla de uno PODIA
        // sobrevivir al otro. Medido (banco V7, 2026-10-24): con la rejilla
        // de la foto anterior, un toque en el pelaje borro 143.918 px en un
        // range de 429x612 con el anillo de 120 px en la cara del gato.
        const clave = ESTADO.tokenImagen + '@' +
            String(ESTADO.mascaraAncho) + 'x' + String(ESTADO.mascaraAlto);
        if (RETOQUE.colorGrid && RETOQUE.colorClave === clave) return RETOQUE.colorGrid;

        // La rejilla describe la foto que la mascara esta procesando: sale de
        // la copia a tamano natural de Esa foto (lienzoOriginal). Antes salia
        // del item seleccionado del mockup, que puede ser otra pieza o el
        // recorte ya aplicado (con alfa y transparencia) despues de Listo.
        const src = ESTADO.lienzoOriginal ||
            (r.canvas || (typeof r.getElement === 'function' ? r.getElement() : null) || r.image);
        if (!src) return null;
        const w = ESTADO.mascaraAncho, h = ESTADO.mascaraAlto;
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        try { ctx.drawImage(src, 0, 0, w, h); } catch (_) { return null; }
        let px;
        try { px = ctx.getImageData(0, 0, w, h).data; }
        catch (e) { return null; }

        RETOQUE.colorGrid = { w, h, px };
        RETOQUE.colorClave = clave;
        return RETOQUE.colorGrid;
    }

    /**
     * Modo ASISTIDO: elige sola la zona que se toco (v11.29).
     *
     * El color base se MUESTREA en la ventana del pincel (color dominante de
     * la ventana, contando solo el lado que la herramienta actua) y desde ahi
     * crece por inundacion POR COLORES SIMILARES, sin tope de radio, hasta el
     * borde real. Solo entra en pixeles de color parecido Y del lado correcto
     * segun la herramienta:
     *
     *   Borrar    -> solo entra donde hoy es opaco (el sujeto), y lo vuelve
     *               transparente. Asi no "borra" fondo que ya no se ve.
     *   Restaurar -> solo entra donde hoy es transparente (el fondo), y lo
     *               vuelve opaco. Asi un toque devuelve el fondo alrededor de
     *               un agujero sin comerse el pelo de al lado.
     *
     * Si la zona supera el 35% de la foto (TECHO), el toque SE DESCARTA
     * completo y se avisa: mejor no hacer nada que recortar media foto al
     * azar.
     */
    function marcarZonaAsistida(mx, my) {
        const g = rejillaDeColor();
        if (!g || !ESTADO.mascara) return 0;
        const w = g.w, h = g.h, px = g.px, m = ESTADO.mascara;
        const sx = Math.round(mx), sy = Math.round(my);
        if (sx < 0 || sy < 0 || sx >= w || sy >= h) return 0;

        const toque = sy * w + sx;
        let i0 = toque;
        const quitar = RETOQUE.modo === 'borrar';
        // La semilla tiene que estar DEL LADO que la herramienta va a tocar:
        //   Borrar    -> la semilla es opaca       (se saca parte del sujeto)
        //   Restaurar -> la semilla es transparente (se devuelve parte del fondo)
        //
        // Se define con `opacoSemilla !== quitar` porque "quitar" vale
        // justamente true cuando hay que actuar sobre lo opaco. Con la
        // comparacion al reves (la primera version) el modo Restaurar exigia
        // tocar el sujeto: el toque se rechazaba siempre y no hacia nada.
        // La mascara es un Float32Array en escala 0..1, asi que el umbral es 0.5.
// MEDIDO: decia `m[i0] > 128`, que con valores de 0 a 1 SIEMPRE da false. En
// Borrar eso hacia que el assisted saliera siempre por el aviso y no hiciera
// NADA, y el cliente reportaba que no notaba diferencia entre Manual y
// Asistido: en realidad Asistido con Borrar estaba roto.
        // El lado lo decide EL PIXEL TOCADO (la promesa de la herramienta: el
        // toque nomina la zona); el COLOR de la semilla se muestrea despues en
        // la ventana del pincel, que puede no coincidir con el pixel literal.
        const opacoSemilla = m[toque] > 0.5;
        if (opacoSemilla !== quitar) {
            avisar(quitar
                ? 'Ahí no hay nada que borrar: tocá una parte del sujeto.'
                : 'Ahí ya está el sujeto: tocá una parte del fondo.', { kind: 'info' });
            return 0;
        }

        const tol = RETOQUE.tolerancia;
        const tol2 = tol * tol;
        // Tolerancia LOCAL, para no cruzar bordes.
        //
        // MEDIDO: con 0.35 de la tolerancia la region NO crecia nada (0 pixeles
        // en cuatro toques distintos) y el assisted quedaba muerto otra vez.
        // Con 0.7 deja pasar la variacion normal de una superficie y sigue
        // frenando en los bordes reales, que son saltos mucho mas grandes.
        const tolLocal = Math.max(20, tol * 0.7);
        const tolLocal2 = tolLocal * tolLocal;
        // v11.29: SEMILLA = COLOR DOMINANTE DE LA VENTANA DEL PINCEL, y la
        // region ya no la acota el pincel.
        //
        // Antes la semilla era el pixel literal del toque y ese era el origen
        // del defecto que reporto el cliente ("puntitos negros que no estan
        // en la imagen", 2026-10-23): tocar un pliegue oscuro de la caja
        // tomaba el color de la linea, la region crecia SOLO por la linea
        // (colores parecidos) y quedaba pintado un garabato delgado que no
        // esta en la foto. Ademas la region quedaba limitada a un disco de
        // 2 x radio, asi que con el pincel grande el toque parecia un trazo
        // Manual ("si aumento el tamano se comporta como si fuera manual",
        // 2026-10-23).
        //
        // Nuevo contrato, como el borrador de fondos de los editores de retoque:
        //   - El radio del pincel = LA VENTANA DE MUESTREO del color. Esa es
        //     su interferencia real: define DE DONDE se toma el color base.
        //   - La region crece POR COLORES SIMILARES hasta el borde real, sin
        //     tope de radio.
        //   - El anillo del cursor ES esa ventana (ver actualizarCursor).
        const factorP = factorPantallaAMascara();
        const ventana = Math.max(1, Math.min(
            Math.round((RETOQUE.radio || 0) * (factorP > 0 ? factorP : 1)),
            (Math.min(w, h) / 2) | 0));
        const vent2 = ventana * ventana;

        // Color dominante de la ventana: cubetas de 4 bits por canal (16
        // niveles, 16x16x16 cubetas). Solo cuentan los pixels DEL LADO que la
        // herramienta actua: al tocar Borrar dentro del sujeto, el fondo que
        // entra en la ventana no puede ganar la votacion, y viceversa.
        let r0 = px[toque * 4], g0 = px[toque * 4 + 1], b0 = px[toque * 4 + 2];
        {
            const cub = new Uint32Array(4096);
            for (let dy = -ventana; dy <= ventana; dy++) {
                const yy = sy + dy;
                if (yy < 0 || yy >= h) continue;
                for (let dx = -ventana; dx <= ventana; dx++) {
                    const xx = sx + dx;
                    if (xx < 0 || xx >= w || dx * dx + dy * dy > vent2) continue;
                    const j = yy * w + xx;
                    if ((m[j] > 0.5) !== quitar) continue;
                    cub[((px[j * 4] >> 4) << 8) | ((px[j * 4 + 1] >> 4) << 4) | (px[j * 4 + 2] >> 4)]++;
                }
            }
            let top = -1, topN = 0;
            for (let k = 0; k < 4096; k++) if (cub[k] > topN) { topN = cub[k]; top = k; }
            if (topN > 0) {
                // Color medio de la cubeta dominante (suaviza la cuantizacion)
                // y, de paso, el ARRANQUE del flood: el pixel de la cubeta
                // dominante mas cercano al toque. Con el toque sobre el
                // pliegue, ese arranque cae dentro de la tapa.
                let sr = 0, sg = 0, sb = 0, cn = 0;
                let mejorD2 = Infinity;
                for (let dy = -ventana; dy <= ventana; dy++) {
                    const yy = sy + dy;
                    if (yy < 0 || yy >= h) continue;
                    for (let dx = -ventana; dx <= ventana; dx++) {
                        const xx = sx + dx;
                        if (xx < 0 || xx >= w || dx * dx + dy * dy > vent2) continue;
                        const j = yy * w + xx;
                        if ((m[j] > 0.5) !== quitar) continue;
                        const k = ((px[j * 4] >> 4) << 8) | ((px[j * 4 + 1] >> 4) << 4) | (px[j * 4 + 2] >> 4);
                        if (k !== top) continue;
                        sr += px[j * 4]; sg += px[j * 4 + 1]; sb += px[j * 4 + 2]; cn++;
                        const d2t = dx * dx + dy * dy;
                        if (d2t < mejorD2) { mejorD2 = d2t; i0 = j; }
                    }
                }
                r0 = Math.round(sr / cn);
                g0 = Math.round(sg / cn);
                b0 = Math.round(sb / cn);
            }
            // (topN 0 es imposible: el pixel tocado es del lado correcto y
            // esta en la ventana, asi que su cubeta vale al menos 1.)

            // La region crece DESDE el arranque sin tope de radio: no hay
            // ninguna comparacion contra la distancia al toque dentro del
            // flood (esa era la linea `alcance2`). El limite real son los
            // bordes de color y el techo de abajo.
        }

        const visto = new Uint8Array(w * h);
        const cola = new Int32Array(w * h);
        let cabeza = 0, colaN = 0;
        cola[colaN++] = i0;
        visto[i0] = 1;
        let tocados = 0;
        // Lo pintado queda anotado para poder DESCARTAR el toque completo si
        // la zona supera el techo (con el tope de radio esto no pasaba con
        // fondos grandes; ahora la region puede crecer libre).
        const pintados = [];
        // Techo de seguridad: como maximo 35% de la foto por toque. Si la
        // zona supera el techo NO se pinta nada y se avisa: un recorte
        // parcial de media foto es peor que no hacer nada ("recordarle al
        // cliente media persona de un toque es peor que no hacer nada").
        const TECHO = Math.floor(w * h * 0.35);

        while (cabeza < colaN) {
            const i = cola[cabeza++];
            const x = i % w, y = (i / w) | 0;

            // 1) EL COLOR MANDA ANTES DE PINTAR (v11.29): un pixel fuera de la
            //    tolerancia contra la semilla NO se pinta y NO deja pasar
            //    caminos. Antes el orden era pintar-primero: un camino de
            //    pequeños pasos parecidos (un pliegue) se pintaba entero aunque
            //    no se pareciera en nada al color de la zona, y con el tope de
            //    radio el conjunto quedaba restringido a un disco que escondia
            //    el desmadre. Ahora la region es EXACTAMENTE "los colores
            //    similares al dominante conectados sin cruzar un borde", que es
            //    el criterio que el cliente describe ("restaura y quita segun
            //    el criterio de colores similares").
            //
            //    La comparacion contra la semilla sigue siendo la que evita el
            //    desparramo largo ("borra para arriba", MEDIDO 2026-10: un
            //    toque en el blanco del vestido iba para arriba por crecer solo
            //    contra la semilla; la coherencia local la frena en los bordes
            //    reales), y la local es la que no deja cruzar un borde.
            const cr = px[i * 4], cg = px[i * 4 + 1], cb = px[i * 4 + 2];
            const dr = cr - r0, dg = cg - g0, db = cb - b0;
            if (dr * dr + dg * dg + db * db > tol2) continue;

            // 2) Relleno BINARIO (solo si el color pasa): restaurar manda
            //    alfa 1, borrar manda alfa 0.
            //
            //    Sin rampa radial: la suavizacion del borde la hace el
            //    AEROGRAFO (aerografoNatural) al volver al lienzo y el corte
            //    limpio re-umbraliza en 0,5 al recomponer. La rampa vieja
            //    dejaba alfas intermedios en una franja ancha del borde, que
            //    luego se cortaban y quedaban como lineas con transparencias
            //    inventadas (chapita de grabado laser, reportado 2026-10-23).
            m[i] = quitar ? 0 : 1;
            pintados.push(i);
            tocados++;

            for (let d = 0; d < 4; d++) {
                const nx = x + (d === 0 ? -1 : d === 1 ? 1 : 0);
                const ny = y + (d === 2 ? -1 : d === 3 ? 1 : 0);
                if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
                const j = ny * w + nx;
                if (visto[j]) continue;
                // Coherencia LOCAL: no se entra a un vecino que se despega del
                // actual. Ese salto es un borde real, y cruzar bordes es lo
                // que hacia que la region subiera por la ropa.
                const nr = px[j * 4], ng = px[j * 4 + 1], nb = px[j * 4 + 2];
                const lr = nr - cr, lg = ng - cg, lb = nb - cb;
                if (lr * lr + lg * lg + lb * lb > tolLocal2) continue;

                // Umbral 0.5 porque la mascara es 0..1. MEDIDO: decia `> 128`, que
                // siempre daba false, y entonces la region nunca crecia: el
                // assisted solo tocaba el pixel de la semilla y no se veia NADA.
                const oq = m[j] > 0.5;
                if (oq !== quitar) continue;          // mismo lado que la semilla
                visto[j] = 1;
                if (colaN < cola.length) cola[colaN++] = j;
            }
            // Supero el techo: se DESCARTA el toque completo (v11.29). Con la
            // region libre de radio esto pasa con fondos enormes; dejar un
            // recorte parcial gigante es lo que el cliente llama imprecision.
            if (tocados > TECHO) {
                for (let p = 0; p < pintados.length; p++) m[pintados[p]] = quitar ? 1 : 0;
                avisar('La zona detectada es demasiado grande para un toque: usá el pincel Manual o bajá la tolerancia.', { kind: 'info' });
                return 0;
            }
        }
        return tocados;
    }

    /**
     * Repinta la vista cuando cambia "ver lo quitado".
     *
     * Antes existia una capa roja aparte sobre el editor (`#capa-quitado`), con
     * su propia rejilla de tinte. MEDIDO: esa capa teñia de rojo tambien el
     * pelo y el borde suave (que tienen alfa parcial y NO estan quitados) y
     * cubria la caja de seleccion entera; el cliente la veto. El tinte ahora se
     * dibuja DENTRO de la ventana de edicion, sacado del alfa real del recorte
     * (ver `pintarLienzoVentana`), asi que marca exactamente el hueco.
     */
    function dibujarCapaQuitado() {
        if (!RETOQUE.activo) return;
        try { pintarLienzoVentana(); }
        catch (e) { ESTADO.ultimoError = e; }
    }

    /** Pinta un circulo sobre la mascara, en coordenadas de la mascara. */
    function pintarPincel(mx, my) {
        const { w, h } = { w: ESTADO.mascaraAncho, h: ESTADO.mascaraAlto };
        if (!(w > 0) || !(h > 0)) return;
        // `RETOQUE.radio` es el DIAMETRO que muestra el control, en PIXELES DE
        // PANTALLA de la ventana de edicion. Es el mismo numero que dibuja el
        // anillo del cursor, asi que lo que dice el control es lo que se pinta.
        //
        // MEDIDO, tres errores encadenados:
        //   1) el numero era el RADIO: con 25 se pintaba un circulo de 50 px.
        //   2) faltaba el cambio de escala entre pantalla y mascara.
        //   3) el cambio de escala estaba mal: se usaba
        //      `esc * (anchoFoto/mascaraAncho)`, que solo da bien cuando la
        //      foto llena el ancho de la mascara. Con el factor inverso exacto
        //      (`factorPantallaAMascara`) el circulo pintado y el anillo del
        //      cursor son SIEMPRE el mismo circulo.
        //
        // El cliente reportaba que "los pinceles no respetan el tamano" y que
        // el circulo pintado salia ~3 veces mas grande que el anillo del
        // cursor. MEDIDO en el comportamiento de la app de retoque: ahi el circulo del cursor y
        // la pintura SI coinciden, y el tamano es el que dice el control.
        const factor = factorPantallaAMascara();
        if (!(factor > 0)) return;
        const r = Math.max(1, (RETOQUE.radio / 2) * factor);
        const quitar = RETOQUE.modo === 'borrar';
        const x0 = Math.max(0, Math.floor(mx - r)), x1 = Math.min(w, Math.ceil(mx + r));
        const y0 = Math.max(0, Math.floor(my - r)), y1 = Math.min(h, Math.ceil(my + r));
        const r2 = r * r;
        for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
                const dx = x - mx, dy = y - my;
                if (dx * dx + dy * dy > r2) continue;
                // El borde del pincel se desvanece: un corte duro deja un
                // escalon en el recorte que el laser va a notar.
                const dist = Math.sqrt(dx * dx + dy * dy) / r;
                // Difuminado ANCHO y suave (smoothstep).
                //
                // MEDIDO: con el difuminado viejo el 65% interior era 1 y el
                // 35% exterior caia lineal a 0. Eso deja un corte casi duro
                // sobre una grilla de 512, y con zoom al 300% cada peldaño de la
                // grilla son ~9 px de pantalla: se ve la escalera. El cliente lo
                // reporto como "se ve escalonado".
                //
                // Ahora la rampa arranca en la mitad del pincel y es una
                // smoothstep: hay un gradiente real para que el filtro guiado
                // trabaje, y el borde sale suave a cualquier zoom.
                const t = (1 - dist) / 0.5;          // 1 en el centro, 0 en el borde
                const suave = t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
                const i = y * w + x;
                const a = ESTADO.mascara[i];
                // La mascara va de 0 a 1. MEDIDO: aqui se escribia 255 al
                // restaurar, y un 255 en un array de 0..1 rompe el filtro
                // guiado justo en la zona restaurada: por eso restaurar se veia
                // pixelado y borrar no. Es el quinto sightings del mismo error
                // de escala en este archivo.
                ESTADO.mascara[i] = quitar
                    ? Math.max(0, a * (1 - suave))
                    : Math.min(1, a + (1 - a) * suave);
            }
        }
        // La vista previa se actualiza SOLO en este recuadro: lo que no se
        // pinto no cambia ni un pixel. Es lo que separa Manual de Asistido.
        actualizarCapasEn(x0, y0, x1, y1);
    }

    /**
     * Traduce un punto de pantalla a coordenadas de la mascara.
     *
     * OJO con las unidades. `item.bounds` de Paper esta en el espacio del
     * LIENZO (con la escala y el desplazamiento del zoom ya aplicados), y
     * `ev.clientX` esta en pixeles de PANTALLA. Restarlos directamente mezcla
     * dos sistemas distintos y devuelve numeros sin sentido: con la pieza
     * desplazada salian coordenadas negativas, el pincel se salia del rango
     * en cada trazo y no pintaba NADA. Ese era el motivo por el que abrir el
     * panel de retoque no producia ningun efecto.
     *
     * La conversion correcta es en dos pasos, usando las matrices reales:
     * pantalla -> lienzo (matriz de vista) y lienzo -> pieza (matriz del
     * item), que puede traer escala, rotacion y traslacion.
     */
    function pantallaAMascara(ev) {
        // Un solo origen de verdad: la caja de la VENTANA. Es la geoemetria de
        // lo que se ve (la foto dibujada con su zoom y paneo). Antes el limite
        // y el mapeo se resolvian contra el item SELECCIONADO del mockup: al
        // agregar otra imagen la seleccion puede referir una pieza con otras
        // dimensiones naturales, y el guard (cmp contra la foto seleccionada)
        // y el mapeo (cmp contra la caja de otra foto) salian de DOS fotos
        // distintas: el trazo caia donde no era y el circle pinted no medía
        // lo que decia el anillo (reporte del cliente 2026-10-24).
        const caja = ESTADO.ventanaCaja;
        if (!caja || !caja.esc) return null;
        const cv = document.getElementById('lienzo-editar-fondo');
        if (!cv) return null;

        // Pantalla -> pixel de la foto dentro de la ventana.
        const rc = cv.getBoundingClientRect();
        const fx = (ev.clientX - rc.left - caja.ox) / caja.esc;
        const fy = (ev.clientY - rc.top - caja.oy) / caja.esc;
        if (!isFinite(fx) || !isFinite(fy)) return null;

        // El limite se mide contra el TAMANO NATURAL de la foto dibujada (la
        // que guarda la caja), no contra `caja.w/h` (que es el ancho en
        // pantalla).
        //
        // MEDIDO: `fx` ya viene en pixeles naturales, pero se comparaba con el
        // ancho mostrado. Con una foto de 1200 px dibujada a 216 de ancho, todo
        // lo que pasaba de x=238 se rechazaba y el pincel NO PINTABA NADA, sin
        // dar ningun error. Era el mismo problema de unidades que YA se habia
        // resuelto una vez para `paper.view` (ver la nota de esta funcion).
        if (fx < -caja.natW * 0.1 || fx > caja.natW * 1.1 || fy < -caja.natH * 0.1 || fy > caja.natH * 1.1) return null;

        // Pixel de la foto -> coordenada de la MASCARA, respetando el
        // rectangulo real que la foto ocupa dentro del cuadrado de entrada.
        const c = ESTADO.caja || { ox: 0, oy: 0, dw: ESTADO.mascaraAncho, dh: ESTADO.mascaraAlto };
        if (!(caja.natW > 0) || !(caja.natH > 0)) return null;
        const mx = c.ox + (fx / caja.natW) * c.dw;
        const my = c.oy + (fy / caja.natH) * c.dh;
        if (!isFinite(mx) || !isFinite(my)) return null;
        return { x: mx, y: my };
    }

    /** Version vieja, solo para el lienzo del editor. Ya no se usa para pintar. */
    function pantallaAMascaraEditor(ev) {
        if (!paper.view) return null;
        const cv = document.getElementById('editorCanvas');
        if (!cv) return null;
        const rc = cv.getBoundingClientRect();
        const m = paper.view.matrix;
        const lx = (ev.clientX - rc.left - m.tx) / m.a;
        const ly = (ev.clientY - rc.top - m.ty) / m.d;
        if (!isFinite(lx) || !isFinite(ly)) return null;

        // Lienzo -> espacio local de la pieza.
        //
        // Se usa la caja REAL de la pieza (bounds), no su matriz. Medido: la
        // matriz de un Raster recien creado con escala y posicion NO
        // coincide con la caja que Paper reporta, e invertirla daba
        // coordenadas negativas incluso con la pieza bien colocada: el
        // pincel se salia del rango en cada trazo y no pintaba nada.
        const b = r.bounds;
        if (!b || !(b.width > 0) || !(b.height > 0)) return null;
        const sx = (lx - b.x) / b.width;
        const sy = (ly - b.y) / b.height;
        // Margen del 12%: el cliente puede empezar el trazo justo en el borde.
        if (sx < -0.12 || sx > 1.12 || sy < -0.12 || sy > 1.12) return null;
        return { x: sx * ESTADO.mascaraAncho, y: sy * ESTADO.mascaraAlto };
    }

    /** Vuelve a componer el recorte desde la mascara (reutiliza el motor). */
    function recomponerDesdeMascara() {
        // Llama a ajustarBorde con la clave 'recomponer', que es el camino real
        // del motor. Antes llamaba a una funcion `recomponer()` que NO existe
        // en este archivo: el ReferenceError caia en un catch que solo imprimia
        // un aviso, con lo que el pincel pintaba la mascara pero la imagen
        // nunca cambiaba. El cliente veia el panel abierto y ningun efecto.
        try { return ajustarBorde('recomponer', 0) !== false; }
        catch (e) {
            console.error('[EKKO RETOQUE] no se pudo recomponer', e);
            return false;
        }
    }

    function conectarRetoque() {
        const vf = document.getElementById('ventana-editar-fondo');
        if (!vf || vf.__ekkoConectado) return;
        vf.__ekkoConectado = true;

        const b = document.getElementById('pincel-borrar');
        const r = document.getElementById('pincel-restaurar');
        const slider = document.getElementById('slider-tamano-pincel');
        const inputNum = document.getElementById('input-tamano-pincel');
        const aceptar = document.getElementById('btn-aceptar-fondo');
        const deshacerBtn = document.getElementById('btn-deshacer-fondo');
        const rehacerBtn = document.getElementById('btn-rehacer-fondo');
        const ma = document.getElementById('modo-asistido');
        const mm = document.getElementById('modo-manual');
        const verQuitado = document.getElementById('ver-quitado');

        const elegir = (modo) => {
            RETOQUE.modo = modo;
            RETOQUE.activo = true;
            marcarPincelActivo();
            actualizarCursor();
            // El fondo se ve mas o menos apagado segun la herramienta, asi que
            // al cambiarla hay que repintar. MEDIDO: sin esto el fondo se
            // quedaba siempre apagado y en Restaurar no se veian las sillas
            // que hay que recuperar.
            try { pintarLienzoVentana(); }
            catch (e) { ESTADO.ultimoError = e; console.warn('[EKKO RETOQUE] no se pudo repintar al cambiar de herramienta:', e); }
        };
        if (b) b.addEventListener('click', () => elegir('borrar'));
        if (r) r.addEventListener('click', () => elegir('restaurar'));

        // Asistido / Manual. Cambia lo que hace el puntero sobre el lienzo, asi
        // que el estado tiene que verse en la barra (marcarPincelActivo).
        const ponerModo = (manual) => {
            RETOQUE.manual = !!manual;
            marcarPincelActivo();
            actualizarCursor();
        };
        if (ma) ma.addEventListener('click', () => ponerModo(false));
        if (mm) mm.addEventListener('click', () => ponerModo(true));

        // "Ver lo quitado" es un BOTON, no una casilla: la barra es un sitio
        // plano y una casilla invisible obligaba a acertar el punto exacto.
        // Botones de zoom de la ventana.
        const zMas = document.getElementById('zoom-mas');
        const zMenos = document.getElementById('zoom-menos');
        const zCien = document.getElementById('zoom-100');
        const zPista = document.getElementById('zoom-pista');
        const ponZoom = (z) => {
            RETOQUE.zoomVentana = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
            marcarZoom();
            try { pintarLienzoVentana(); } catch (_) {}
            actualizarCursor();
        };
        if (zMas) zMas.addEventListener('click', () => ponZoom((RETOQUE.zoomVentana || 1) * 1.35));
        if (zMenos) zMenos.addEventListener('click', () => ponZoom((RETOQUE.zoomVentana || 1) / 1.35));
        if (zCien) zCien.addEventListener('click', () => { RETOQUE.panVentana = { x: 0, y: 0 }; ponZoom(1); });
        // El deslizador es el acceso directo al zoom: la rueda y los botones
        // quedan lejos para un numero exacto, y el rango 100..2400 es el mismo
        // techo que `ZOOM_MAX` (24x), así que no puede pedir mas de lo que el
        // lienzo aguanta.
        if (zPista) {
            zPista.addEventListener('input', function () {
                ponZoom((Number(zPista.value) || 100) / 100);
            });
        }

        // Vistas: Compuesto / Mascara / Original / Comparar.
        const vistas = [
            ['vista-compuesto', 'compuesto'],
            ['vista-mascara', 'mascara'],
            ['vista-original', 'original'],
            ['vista-comparar', 'comparar']
        ];
        for (const [id, clave] of vistas) {
            const el = document.getElementById(id);
            if (el) el.addEventListener('click', () => ponerVista(clave));
        }

        if (verQuitado) {
            verQuitado.addEventListener('click', function () {
                verLoQuitado(!RETOQUE.verQuitado);
                marcarPincelActivo();
            });
        }

        // ===================================================================
        // FONDO y SOMBRA DE CONTACTO (seccion "Fondo" de la ventana).
        //
        // Cada deslizador repinta la VISTA en `input` (el arrastre se ve al
        // instante, sin repetir el analisis) y escribe el objeto de la escena en
        // `change`, al soltar. Aplicar en cada pixel del arrastre crearia un
        // PNG nuevo por cuadro y la ventana se congelaria.
        // ===================================================================
        const slidersDe = function (tabla, aplicar) {
            for (const [id, idValor, campo, sufijo] of tabla) {
                const el = document.getElementById(id);
                if (!el) continue;
                const etiqueta = document.getElementById(idValor);
                const numero = function () {
                    const min = Number(el.min), max = Number(el.max);
                    const v = Number(el.value);
                    if (!isFinite(v)) return 0;
                    return Math.max(isFinite(min) ? min : 0, Math.min(isFinite(max) ? max : 100, v));
                };
                const escribir = function () {
                    const n = numero();
                    if (etiqueta) etiqueta.textContent = n + sufijo;
                    aplicar(campo, n);
                };
                el.addEventListener('input', escribir);
                el.addEventListener('change', escribir);
            }
        };

        const SLIDERS_FONDO = [
            ['fondo-deg-angle', 'fondo-deg-angle-val', 'degAngulo', '°'],
            ['fondo-desenfoque-cant', 'fondo-desenfoque-val', 'desenfoque', ''],
            ['fondo-imagen-escala', 'fondo-imagen-escala-val', 'escala', '%'],
            ['fondo-opacidad', 'fondo-opacidad-val', 'opacidad', '%']
        ];
        // `true` = solo la vista previa de la ventana.
        slidersDe(SLIDERS_FONDO, function (campo, valor) {
            cambiarFondo({ [campo]: valor }, true);
        });
        const fondoAplicar = function () {
            try { aplicarFondoEnEscena(); } catch (e) { ESTADO.ultimoError = e; }
            fondoPersistir();
        };
        // Al soltar, la escena queda igual que la ventana.
        for (const [id] of SLIDERS_FONDO) {
            const el = document.getElementById(id);
            if (el) el.addEventListener('change', fondoAplicar);
        }

        const SLIDERS_SOMBRA = [
            ['sombra-opacidad', 'sombra-opacidad-val', 'opacidad', '%'],
            ['sombra-suavidad', 'sombra-suavidad-val', 'suavidad', ''],
            ['sombra-direccion', 'sombra-direccion-val', 'direccion', '°'],
            ['sombra-aplastar', 'sombra-aplastar-val', 'aplastar', '%']
        ];
        slidersDe(SLIDERS_SOMBRA, function (campo, valor) {
            Object.assign(SOMBRA_ESPEC, { [campo]: valor });
            try { pintarLienzoVentana(); } catch (_) {}
        });
        for (const [id] of SLIDERS_SOMBRA) {
            const el = document.getElementById(id);
            if (el) el.addEventListener('change', function () {
                try { cambiarSombra({}); } catch (e) { ESTADO.ultimoError = e; }
                fondoPersistir();
            });
        }

        // ===================================================================
        // HALO (defringe): el control de la ventana.
        //
        // En el arrastre solo se redibuja la VISTA de la ventana. Eso reconstruye
        // la capa de trabajo (una fraccion del costo) y muestra el color nuevo
        // donde el cliente lo esta juzgando, con el zoom puesto. Al soltar se
        // recompone la pieza de la escena por el camino del motor
        // (`ajustarBorde`), que ya tiene su cola serializada: si eso corriera en
        // cada evento `input`, una foto grande congelaria el lienzo mientras se
        // mueve el deslizador.
        // ===================================================================
        const halo = document.getElementById('borde-halo');
        const haloValor = document.getElementById('borde-halo-val');
        const haloNota = document.getElementById('halo-nota');
        if (halo) {
            const pintarHalo = function (porcentaje) {
                if (haloValor) haloValor.textContent = porcentaje + '%';
                if (haloNota) {
                    haloNota.textContent = porcentaje === 0
                        ? '0% deja el color tal como esta en la foto.'
                        : porcentaje >= 90
                            ? 'Saca el tinte del fondo en toda la franja. Si el borde se ve plano, bajalo.'
                            : 'El borde toma el color real del sujeto, no el del fondo viejo.';
                }
            };
            const leerHalo = function () {
                const n = Math.max(0, Math.min(100, Math.round(Number(halo.value) || 0)));
                pintarHalo(n);
                return n;
            };
            halo.addEventListener('input', function () {
                CFG.DEFRINGE = leerHalo() / 100;
                // La clave de las capas incluye DEFRINGE, asi que esta pasada
                // reconstruye la capa en vez de reutilizar la vieja.
                try { pintarLienzoVentana(); } catch (e) { ESTADO.ultimoError = e; }
            });
            halo.addEventListener('change', function () {
                ajustarBorde('defringe', leerHalo() / 100);
            });
        }

        const COLORES_FONDO = [
            ['fondo-color-valor', 'color'],
            ['fondo-deg-a', 'degA'],
            ['fondo-deg-b', 'degB']
        ];
        for (const [id, campo] of COLORES_FONDO) {
            const el = document.getElementById(id);
            if (!el) continue;
            el.addEventListener('input', function () { cambiarFondo({ [campo]: el.value }, true); });
            el.addEventListener('change', function () { cambiarFondo({ [campo]: el.value }); fondoPersistir(); });
        }

        // Los cinco tipos de fondo son botones de eleccion unica.
        for (const tipo of TIPOS_FONDO) {
            const el = document.getElementById('fondo-' + tipo);
            if (!el) continue;
            el.addEventListener('click', function () {
                ponerTipoFondo(tipo);
                fondoAplicar();
            });
        }

        const archivoFondo = document.getElementById('fondo-imagen-archivo');
        if (archivoFondo) {
            archivoFondo.addEventListener('change', function (ev) {
                const f = ev.target && ev.target.files && ev.target.files[0];
                if (!f) return;
                cargarImagenFondo(f).then(function (ok) {
                    if (ok) { fondoPersistir(); return; }
                    avisar('No se pudo usar ese archivo. Probá con un PNG o un JPG.', { kind: 'warn' });
                }).catch(function (e) {
                    ESTADO.ultimoError = e;
                    avisar('No se pudo cargar la imagen de fondo.', { kind: 'error' });
                });
            });
        }

        // ===================================================================
        // SALIDA: los dos archivos se arman con la mascara EN CURSO. Descargar
        // no cierra la ventana ni escribe en la escena, asi que el cliente puede
        // sacar un PNG, seguir retocando y sacar otro.
        // ===================================================================
        const ajustado = document.getElementById('exportar-ajustado');
        const quiereAjustado = () => !ajustado || ajustado.getAttribute('aria-pressed') !== 'false';
        const png = document.getElementById('btn-exportar-png');
        const jpg = document.getElementById('btn-exportar-jpg');
        if (png) png.addEventListener('click', () => exportarRecorte('png', quiereAjustado()));
        if (jpg) jpg.addEventListener('click', () => exportarRecorte('jpg', quiereAjustado()));
        if (ajustado) {
            ajustado.addEventListener('click', () => {
                const prendido = ajustado.getAttribute('aria-pressed') !== 'true';
                ajustado.setAttribute('aria-pressed', prendido ? 'true' : 'false');
                // El encuadre del PNG cambia en el acto: la miniatura de Salida
                // tiene que mostrar el archivo que se va a descargar.
                miniSalidaProgramar(0);
            });
        }

        // El tamano del pincel se ajusta de CUATRO maneras, como pidio el
        // cliente: la barra, la rueda, escribiendo el numero y arrastrando el
        // cursor. Todas pasan por el MISMO numero, asi que nunca pueden
        // separarse: el circulo del puntero y lo que se pinta salen de aca.
        const aplicarTamano = function (nuevo, desde) {
            const v = Math.max(1, Math.min(120, Math.round(Number(nuevo) || 25)));
            RETOQUE.radio = v;
            if (slider && desde !== 'slider') slider.value = String(v);
            // El campo numerico se corrige SIEMPRE: si queda con un numero
            // fuera de rango (por ejemplo 999) muestra una cosa y se
            // aplica otra. MEDIDO: asi se veia.
            if (inputNum) inputNum.value = String(v);
            actualizarCursor();
        };
        if (slider) {
            slider.addEventListener('input', function () {
                aplicarTamano(slider.value, 'slider');
            });
        }
        if (inputNum) {
            inputNum.addEventListener('input', function () {
                // Se acepta mientras se escribe; el valor se ajusta al rango.
                const v = Number(inputNum.value);
                if (!isFinite(v) || v < 1) return;
                aplicarTamano(v, 'input');
            });
            // Al salir del campo se corrige lo que quedo fuera de rango.
            inputNum.addEventListener('change', function () {
                aplicarTamano(inputNum.value, 'input');
            });
        }
        if (aceptar) aceptar.addEventListener('click', function () {
            // "Listo": aplica lo editado a la foto del mockup y cierra.
            confirmarEdicion();
        });
        if (deshacerBtn) deshacerBtn.addEventListener('click', function () { deshacerRetoque(); });
        if (rehacerBtn) rehacerBtn.addEventListener('click', function () { rehacerRetoque(); });
        actualizarBotonesRetoque();

        // El pincel se pinta arrastrando sobre el lienzo de la VENTANA.
        //
        // OJO con donde se escucha. Se midio que el manejador de eventos de
        // EKKO detiene la propagacion en un ancestro del lienzo: el evento
        // llegaba a `document` pero NUNCA al `canvas`. Con el listener en el
        // lienzo el pincel no recibia nada y abrir la ventana no producia
        // ningun efecto visible.
        //
        // Por eso se escucha en `window` en fase de captura, que es lo
        // PRIMERO que se ejecuta en toda la cadena.
        //
        // MEDIDO: la ventana ahora es el lienzo PROPIO que se pinta. Antes se
        // pintaba sobre `editorCanvas`, el lienzo del editor, y con la ventana
        // abierta encima el trazo caia en la foto de fondo y no en nada.
        const canvas = document.getElementById('lienzo-editar-fondo');
        let pintando = false;
        // Arrastre de la linea del comparador: en esa vista el clic mueve la
        // division en vez de pintar, igual que el "swipe" de comparación.
        let moviendoSplit = false;

        // ESPACIO + arrastrar = mover la foto (estándar de editores). Se declara
        // aca porque lo consultan el pincel (para no pintar mientras se
        // navega) y el manejo de paneo. Con 24x de zoom, moverse es tan
        // importante como acercarse.
        let espacio = false;
        let ratonDentro = false;
        const enCampo = (t) => {
            const n = (t && (t.tagName || '')).toUpperCase();
            return n === 'INPUT' || n === 'TEXTAREA' || !!(t && t.isContentEditable);
        };
        const mostrarCursorPincel = (visible) => {
            const cur = document.getElementById('cursor-pincel');
            if (!cur) return;
            cur.style.display = visible ? 'block' : 'none';
            cur.dataset.visible = visible ? '1' : '';
        };

        /** Lleva la linea del comparador al puntero, sin salirse de la foto. */
        const ponerSplitEn = (ev) => {
            const caja = ESTADO.ventanaCaja;
            const cv = document.getElementById('lienzo-editar-fondo');
            if (!caja || !cv || !(caja.w > 0)) return;
            const rc = cv.getBoundingClientRect();
            const x = ev.clientX - rc.left;
            RETOQUE.split = Math.max(0, Math.min(1, (x - caja.ox) / caja.w));
            pintarLienzoVentana();
        };
        window.addEventListener('keydown', (ev) => {
            if (!RETOQUE.activo || enCampo(ev.target)) return;
            if (ev.code === 'Space' || ev.key === ' ') {
                espacio = true;
                // Sin esto, el navegador baja la pagina con la barra espaciadora.
                ev.preventDefault();
                mostrarCursorPincel(false);
            }
        }, true);
        window.addEventListener('keyup', (ev) => {
            if (ev.code === 'Space' || ev.key === ' ') {
                espacio = false;
                // Si el puntero sigue sobre la foto, el anillo vuelve sin
                // esperar a que el cliente mueva el mouse.
                if (RETOQUE.activo && ratonDentro) mostrarCursorPincel(true);
            }
        }, true);

        const sobreLienzo = (ev) => {
            try { return !!(canvas && canvas.contains(ev.target)); }
            catch (_) { return false; }
        };
        const pintarEn = (ev) => {
            const p = pantallaAMascara(ev);
            if (!p) return false;
            pintarPincel(p.x, p.y);
            pintarLienzoVentana();
            return true;
        };

        // Un toque en modo ASISTIDO elige la zona sola. No es un trazo: se
        // aplica una vez y se suelta, asi que va solo en pointerdown.
        const tocarAsistido = (ev) => {
            const p = pantallaAMascara(ev);
            if (!p) return false;
            // Float32Array y NO Uint8ClampedArray: ver la nota de
            // `RETOQUE.original`.
            if (!RETOQUE.original) RETOQUE.original = new Float32Array(ESTADO.mascara);
            const n = marcarZonaAsistida(p.x, p.y);
            if (!n) return false;
            // El asistido cambia una zona entera: las capas cacheadas ya no
            // valen y se reconstruyen al repintar.
            RETOQUE.capasSucias = true;
            // Un toque en Asistido no tiene arrastre: se puede refinar de una.
            pintarLienzoVentana(true);
            // Un toque = un paso de historial, igual que un trazo.
            historialAnotar();
            return true;
        };

        window.addEventListener('pointerdown', (ev) => {
            if (!RETOQUE.activo) return;
            if (!sobreLienzo(ev)) return;
            // Alt, ESPACIO o boton central son NAVEGACION, no pincel. MEDIDO:
            // sin esta salida, Alt+arrastrar pintaba un punto al empezar a
            // mover, porque los dos manejadores se disparan en el mismo evento.
            if (ev.altKey || espacio || ev.button === 1) return;
            if (ev.button !== undefined && ev.button !== 0) return;
            ev.preventDefault();
            ev.stopPropagation();
            // Comparador: el clic mueve la linea y NO pinta. Retocar en esta
            // vista seria pintar a ciegas (media foto esta tapada por el
            // original); para eso esta Compuesto.
            if ((RETOQUE.vista || 'compuesto') === 'comparar') {
                moviendoSplit = true;
                mostrarCursorPincel(false);
                ponerSplitEn(ev);
                return;
            }
            if (!RETOQUE.manual) { tocarAsistido(ev); pintando = false; return; }
            pintarEn(ev);
            pintando = true;
        }, true);

        window.addEventListener('pointermove', (ev) => {
            ratonDentro = sobreLienzo(ev);
            if (!RETOQUE.activo || !ratonDentro) return;
            if (moviendoSplit) {
                ev.preventDefault();
                ev.stopPropagation();
                ponerSplitEn(ev);
                return;
            }
            // El cursor se mueve en LOS DOS modos. Antes en Asistido se llamaba
            // con null, sin el evento, y eso hacia que nunca recibiera posicion:
            // el circulo quedaba oculto y el cliente se quedaba sin puntero de referencia.
            if (!espacio) actualizarCursor(ev);
            if (!pintando || !RETOQUE.manual) return;
            ev.preventDefault();
            ev.stopPropagation();
            pintarEn(ev);
        }, true);

        // Al salir del lienzo el cursor se esconde: si queda congelado en el
        // borde parece que el pincel sigue activo.
        window.addEventListener('pointerleave', () => {
            ratonDentro = false;
            mostrarCursorPincel(false);
        }, true);
        window.addEventListener('blur', () => { pintando = false; espacio = false; }, true);

        // Al SOLTAR ya no hay que cambiar de camino de dibujo: durante el
        // arrastre las capas cacheadas se actualizan solo en el circulo
        // pintado, y son las mismas que se usan al soltar y al guardar. Antes
        // se repintaba "refinado" de golpe y eso redibujaba todo el contorno.
        const soltar = () => {
            moviendoSplit = false;
            const huboTrazo = pintando;
            pintando = false;
            // Un trazo = UN paso de historial. Se anota al soltar y no en cada
            // cuadro: si se anotara por cuadro, deshacer iria pixel a pixel en
            // vez de trazo a trazo, que es lo util (lo que hacen las apps de
            // retoque).
            if (huboTrazo) historialAnotar();
            try { pintarLienzoVentana(); }
            catch (e) {
                // Un error tragado no se puede ver: se guarda y se avisa.
                ESTADO.ultimoError = e;
                console.warn('[EKKO RETOQUE] fallo el repintado:', e);
            }
        };
        window.addEventListener('pointerup', soltar, true);
        window.addEventListener('pointercancel', soltar, true);

        // Rueda = zoom de la ventana, solo si el puntero esta sobre el lienzo.
        window.addEventListener('wheel', (ev) => {
            if (!RETOQUE.activo) return;
            // Sobre el control del tamano, la rueda cambia el TAMANO del
            // pincel, no el zoom. MEDIDO: el cliente pidio las dos cosas y
            // con una sola rueda no se pueden tener.
            if (slider) {
                const rs = slider.getBoundingClientRect();
                if (ev.clientX >= rs.left && ev.clientX <= rs.right && ev.clientY >= rs.top && ev.clientY <= rs.bottom) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    aplicarTamano(RETOQUE.radio + (ev.deltaY < 0 ? 1 : -1), 'rueda');
                    return;
                }
            }
            const cv = document.getElementById('lienzo-editar-fondo');
            if (!cv) return;
            const rc = cv.getBoundingClientRect();
            if (ev.clientX < rc.left || ev.clientX > rc.right) return;
            if (ev.clientY < rc.top || ev.clientY > rc.bottom) return;
            ev.preventDefault();
            ev.stopPropagation();
            zoomEn(ev, ev.deltaY < 0 ? 1.15 : 1 / 1.15);
        }, { capture: true, passive: false });

        // Navegacion: Alt + arrastrar (el atajo que ya existia), ESPACIO +
        // arrastrar (pan estándar) y boton central. Asi el pincel y el
        // desplazamiento no se pisan.
        let desplazando = false;
        let desde = null;
        window.addEventListener('pointerdown', (ev) => {
            if (!RETOQUE.activo) return;
            if (!(ev.altKey || espacio || ev.button === 1)) return;
            const cv = document.getElementById('lienzo-editar-fondo');
            if (!cv) return;
            const rc = cv.getBoundingClientRect();
            if (ev.clientX < rc.left || ev.clientX > rc.right) return;
            if (ev.clientY < rc.top || ev.clientY > rc.bottom) return;
            desplazando = true;
            desde = { x: ev.clientX, y: ev.clientY, px: (RETOQUE.panVentana||{x:0}).x, py: (RETOQUE.panVentana||{y:0}).y };
            ev.preventDefault();
            ev.stopPropagation();
            // El boton central, sin esto, activa el autoscroll del navegador.
            if (ev.button === 1) {
                const cur = document.getElementById('cursor-pincel');
                if (cur) mostrarCursorPincel(false);
            }
        }, true);
        window.addEventListener('pointermove', (ev) => {
            if (!desplazando || !desde) return;
            RETOQUE.panVentana = { x: desde.px + (ev.clientX - desde.x), y: desde.py + (ev.clientY - desde.y) };
            pintarLienzoVentana();
        }, true);
        window.addEventListener('pointerup', () => {
            desplazando = false; desde = null;
            if (RETOQUE.activo && ratonDentro && !espacio) mostrarCursorPincel(true);
        }, true);

        // Ctrl+Z / Ctrl+Shift+Z (o Ctrl+Y): deshacer y rehacer, como en
        // retouch estandar. Va en su PROPIO listener porque el de abajo ignora a
        // proposito las teclas con Ctrl (B/R/A/M no deben dispararse con Ctrl).
        window.addEventListener('keydown', (ev) => {
            if (!RETOQUE.activo) return;
            if (!(ev.ctrlKey || ev.metaKey)) return;
            const t = ev.target;
            const nombre = (t && (t.tagName || '')).toUpperCase();
            if (nombre === 'INPUT' || nombre === 'TEXTAREA' || (t && t.isContentEditable)) return;
            const k = String(ev.key || '').toLowerCase();
            if (k === 'z' && !ev.shiftKey) {
                ev.preventDefault(); ev.stopPropagation();
                deshacerRetoque();
            } else if ((k === 'z' && ev.shiftKey) || k === 'y') {
                ev.preventDefault(); ev.stopPropagation();
                rehacerRetoque();
            }
        }, true);

        // Atajos de teclado. Mientras se esta retocando el recorte, escribir
        // B/R/A/M no debe insertar texto en el editor: se intercepta antes.
        //   B  Borrar          R  Restaurar
        //   A  Asistido       M  Manual
        //   C  vista Compuesto  V  vista Mascara  N  vista Original (A/B)
        //   T  tinte de lo quitado   Esc / Enter  Listo
        //   [  pincel mas fino   ]  pincel mas grueso  (rango continuo)
        window.addEventListener('keydown', (ev) => {
            if (!RETOQUE.activo) return;
            if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
            const t = ev.target;
            const nombre = (t && (t.tagName || '')).toUpperCase();
            if (nombre === 'INPUT' || nombre === 'TEXTAREA' || (t && t.isContentEditable)) return;
            const k = String(ev.key || '').toLowerCase();
            const actuar = {
                b: () => { RETOQUE.modo = 'borrar'; marcarPincelActivo(); },
                r: () => { RETOQUE.modo = 'restaurar'; marcarPincelActivo(); },
                a: () => { RETOQUE.manual = false; marcarPincelActivo(); },
                m: () => { RETOQUE.manual = true; marcarPincelActivo(); },
                v: () => ponerVista('mascara'),
                c: () => ponerVista('compuesto'),
                n: () => ponerVista('original'),
                // 'y' como en antes/despues: entra y vuelve.
                y: () => ponerVista((RETOQUE.vista || 'compuesto') === 'comparar' ? 'compuesto' : 'comparar'),
                t: () => verLoQuitado(!RETOQUE.verQuitado),
                '[': () => aplicarTamano(RETOQUE.radio - 1, 'teclado'),
                ']': () => aplicarTamano(RETOQUE.radio + 1, 'teclado'),
                escape: () => cerrarRetoque(),
                enter: () => cerrarRetoque()
            }[k];
            if (!actuar) return;
            ev.preventDefault();
            ev.stopPropagation();
            actuar();
            actualizarCursor();
        }, true);
    }

    // El panel se conecta apenas el documento esta listo, y tambien si el
    // modulo carga despues (los scripts de la app se cargan diferidos).
    function arrancarRetoque() {
        try { conectarRetoque(); } catch (e) { console.warn('[EKKO RETOQUE] no se pudo conectar', e); }
    }
    try { inyectarEstilosTira(); } catch (_) {}
    try { inyectarEstilosSalida(); } catch (_) {}
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', arrancarRetoque, { once: true });
    } else {
        arrancarRetoque();
    }

})(window.EKKO = window.EKKO || {});
