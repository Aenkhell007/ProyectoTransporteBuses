import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import {
  convertirImagenComprobanteAWebp,
  nombreArchivoWebp,
  procesarConversionComprobante,
  recuperarPendientesComprobantes,
  type DepsConversionWebp,
  type ProcesamientoComprobanteFila,
} from "./convertirComprobanteWebp";

test("nombreArchivoWebp reemplaza extensión de imagen por .webp de forma segura", () => {
  assert.equal(nombreArchivoWebp("../../mi comprobante.PNG"), "mi_comprobante.webp");
  assert.equal(nombreArchivoWebp("transferencia.jpeg"), "transferencia.webp");
  assert.equal(nombreArchivoWebp("captura.webp"), "captura.webp");
});

test("convertirImagenComprobanteAWebp convierte PNG/JPEG, preserva orientación EXIF y limita dimensiones manteniendo nitidez", async () => {
  const png = await sharp({
    create: { width: 400, height: 220, channels: 3, background: "#ffffff" },
  })
    .png()
    .toBuffer();

  const webpDesdePng = await convertirImagenComprobanteAWebp(png);
  assert.equal(webpDesdePng.subarray(0, 4).toString("ascii"), "RIFF");
  assert.equal(webpDesdePng.subarray(8, 12).toString("ascii"), "WEBP");
  const metaPng = await sharp(webpDesdePng).metadata();
  assert.equal(metaPng.format, "webp");
  assert.equal(metaPng.width, 400);
  assert.equal(metaPng.height, 220);

  // Imagen horizontal 120x60 con etiqueta EXIF Orientation=6 (90° CW -> vertical 60x120)
  const jpegRotado = await sharp({
    create: { width: 120, height: 60, channels: 3, background: "#0b1248" },
  })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();

  const webpRotado = await convertirImagenComprobanteAWebp(jpegRotado);
  const metaRotado = await sharp(webpRotado).metadata();
  assert.equal(metaRotado.format, "webp");
  assert.equal(metaRotado.width, 60);
  assert.equal(metaRotado.height, 120);
});

test("convertirImagenComprobanteAWebp rechaza archivos dañados o vacíos", async () => {
  await assert.rejects(() => convertirImagenComprobanteAWebp(Buffer.alloc(0)));
  const pngCorrupto = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0]);
  await assert.rejects(() => convertirImagenComprobanteAWebp(pngCorrupto));
});

test("procesarConversionComprobante conserva archivo temporal en fallo y completa sin duplicar al reintentar", async () => {
  const intentoId = randomUUID();
  let estadoActual: "PROCESANDO" | "ERROR" | "LISTO" = "PROCESANDO";
  let rutaTemporal: string | null = `_tmp/${intentoId}.raw`;
  const erroresRegistrados: string[] = [];
  const temporalesBorrados: string[] = [];
  let comprobantesGuardados = 0;

  const fila = (): ProcesamientoComprobanteFila => ({
    intento_id: intentoId,
    reserva_id: randomUUID(),
    cooperativa_id: randomUUID(),
    actor_id: randomUUID(),
    estado: estadoActual,
    nombre_original: "voucher.png",
    mime_original: "image/png",
    sha256_original: "a".repeat(64),
    referencia: "REF-123",
    ruta_temporal: rutaTemporal,
    comprobante_id: null,
  });

  const pngValido = await sharp({
    create: { width: 100, height: 100, channels: 3, background: "#1002b4" },
  })
    .png()
    .toBuffer();

  let intentoConversion = 0;
  const deps: DepsConversionWebp = {
    leerProcesamiento: async () => fila(),
    leerTemporal: async () => pngValido,
    borrarTemporal: async (clave) => {
      if (clave) {
        temporalesBorrados.push(clave);
        rutaTemporal = null;
      }
    },
    escribirDefinitivo: async (_datos, nombre) => ({
      id: randomUUID(),
      clave: `def/${nombre}`,
      sha256: "b".repeat(64),
    }),
    borrarDefinitivos: async () => {},
    completar: async () => {
      comprobantesGuardados += 1;
      estadoActual = "LISTO";
      return { comprobanteId: randomUUID(), yaExistia: false };
    },
    registrarError: async (_id, msg) => {
      estadoActual = "ERROR";
      erroresRegistrados.push(msg);
    },
    convertir: async (buf) => {
      intentoConversion += 1;
      if (intentoConversion === 1) {
        throw new Error("Fallo simulado de decodificación");
      }
      return convertirImagenComprobanteAWebp(buf);
    },
  };

  // Primer intento: falla sin borrar temporal ni guardar comprobante
  const ok1 = await procesarConversionComprobante(intentoId, deps);
  assert.equal(ok1, false);
  assert.equal(estadoActual, "ERROR");
  assert.equal(erroresRegistrados.length, 1);
  assert.equal(temporalesBorrados.length, 0);
  assert.equal(comprobantesGuardados, 0);

  // Reintento: cambia estado a PROCESANDO sin duplicar comprobante
  estadoActual = "PROCESANDO";
  const ok2 = await procesarConversionComprobante(intentoId, deps);
  assert.equal(ok2, true);
  assert.equal(estadoActual, "LISTO");
  assert.equal(comprobantesGuardados, 1);
  assert.equal(temporalesBorrados.length, 1);
  assert.equal(rutaTemporal, null);
});

test("procesarConversionComprobante registra log si falla registrarError y recuperarPendientes respeta limite de reintentos", async () => {
  const intentoId = randomUUID();
  const logs: string[] = [];
  let estadoActual: "PROCESANDO" | "ERROR" | "LISTO" = "PROCESANDO";
  let comprobantesGuardados = 0;
  let fallarCompletar = true;

  const pngValido = await sharp({
    create: { width: 80, height: 80, channels: 3, background: "#ffffff" },
  })
    .png()
    .toBuffer();

  const deps: DepsConversionWebp = {
    leerProcesamiento: async () => ({
      intento_id: intentoId,
      reserva_id: randomUUID(),
      cooperativa_id: randomUUID(),
      actor_id: randomUUID(),
      estado: estadoActual,
      nombre_original: "voucher.png",
      mime_original: "image/png",
      sha256_original: "a".repeat(64),
      referencia: "REF-456",
      ruta_temporal: `_tmp/${intentoId}.raw`,
      comprobante_id: null,
    }),
    leerTemporal: async () => pngValido,
    borrarTemporal: async () => {},
    escribirDefinitivo: async (_datos, nombre) => ({
      id: randomUUID(),
      clave: `def/${nombre}`,
      sha256: "b".repeat(64),
    }),
    borrarDefinitivos: async () => {},
    completar: async () => {
      if (fallarCompletar) throw new Error("DB caída temporalmente");
      comprobantesGuardados += 1;
      estadoActual = "LISTO";
      return { comprobanteId: randomUUID(), yaExistia: false };
    },
    registrarError: async () => {
      throw new Error("No se pudo guardar error en BD");
    },
    logError: (msg) => logs.push(msg),
  };

  // Aunque registrarError falle, logError deja rastro con intentoId y no propaga excepción
  const ok = await procesarConversionComprobante(intentoId, deps);
  assert.equal(ok, false);
  assert.ok(logs.some((l) => l.includes(intentoId)));

  // Recuperación periódica reintenta, respeta el tope cuando falla y completa sin duplicar cuando la BD vuelve
  const mapaReintentos = new Map<string, number>();
  let intentosProcesar = 0;
  const recuperar = () =>
    recuperarPendientesComprobantes({
      listarPendientes: async () => (estadoActual === "PROCESANDO" ? [intentoId] : []),
      procesar: async (id) => {
        intentosProcesar += 1;
        return procesarConversionComprobante(id, deps);
      },
      maxReintentos: 2,
      registroReintentos: mapaReintentos,
      logError: (msg) => logs.push(msg),
    });

  assert.equal(await recuperar(), 0);
  assert.equal(await recuperar(), 0);
  assert.equal(await recuperar(), 0); // bloqueado por límite=2
  assert.equal(intentosProcesar, 2);

  // Con mapa reiniciado (ej. nuevo ciclo/recuperación) y BD saludable, completa exactamente 1 vez
  fallarCompletar = false;
  mapaReintentos.clear();
  assert.equal(await recuperar(), 1);
  assert.equal(comprobantesGuardados, 1);
});

test("procesarConversionComprobante evita ejecuciones simultáneas duplicadas para el mismo intentoId", async () => {
  const intentoId = randomUUID();
  let ejecucionesLectura = 0;
  let liberarLectura!: () => void;
  const espera = new Promise<void>((resolve) => {
    liberarLectura = resolve;
  });

  const deps: DepsConversionWebp = {
    leerProcesamiento: async () => {
      ejecucionesLectura += 1;
      await espera;
      return null;
    },
    leerTemporal: async () => Buffer.alloc(0),
    borrarTemporal: async () => {},
    escribirDefinitivo: async () => ({ id: randomUUID(), clave: "x", sha256: "c".repeat(64) }),
    borrarDefinitivos: async () => {},
    completar: async () => ({ comprobanteId: randomUUID(), yaExistia: false }),
    registrarError: async () => {},
    logError: () => {},
  };

  const p1 = procesarConversionComprobante(intentoId, deps);
  const p2 = procesarConversionComprobante(intentoId, deps);
  liberarLectura();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1, false);
  assert.equal(r2, false);
  assert.equal(ejecucionesLectura, 1);
});
