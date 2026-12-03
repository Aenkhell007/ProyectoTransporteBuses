import { precargarHttp } from "../services/http";

export type VariantePanelPrecarga = "admin" | "oficina" | "cooperativa";

const chunksCargados = new Set<string>();

function cargarChunkUnaVez(clave: string, cargador: () => Promise<unknown>) {
  if (chunksCargados.has(clave)) return;
  chunksCargados.add(clave);
  void cargador().catch(() => {
    chunksCargados.delete(clave);
  });
}

function hoyEcuador() {
  return new Date().toLocaleDateString("en-CA", {
    timeZone: "America/Guayaquil",
  });
}

const CHUNKS_OFICINA: Record<string, () => Promise<unknown>> = {
  "": () => import("../features/oficina/OficinaResumenPage"),
  ventas: () => import("../features/oficina/VentaOficinaReal"),
  reservas: () => import("../features/oficina/OficinaReservasPage"),
  comprobantes: () => import("../features/oficina/OficinaComprobantesReal"),
  reembolsos: () => import("../features/oficina/ReembolsosReal"),
  abordaje: () => import("../pages/abordaje/ValidarAbordajePage"),
};

const CHUNKS_COOPERATIVA: Record<string, () => Promise<unknown>> = {
  "": () => import("../features/operacion/CooperativaResumen"),
  frecuencias: () => import("../features/operacion/FrecuenciasGestion"),
  "hoja-ruta": () => import("../features/operacion/HojaRutaGestion"),
  personal: () => import("../features/operacion/PersonalGestion"),
  abordaje: () => import("../pages/abordaje/ValidarAbordajePage"),
};

const CHUNKS_ADMIN: Record<string, () => Promise<unknown>> = {
  "": () => import("../features/administracion/AdminResumenPage"),
  cooperativas: () => import("../features/operacion/CooperativasAdmin"),
  usuarios: () => import("../features/identidad/UsuariosPage"),
  reportes: () => import("../features/operacion/ReportesAuditoria"),
  abordaje: () => import("../pages/abordaje/ValidarAbordajePage"),
};

function normalizarSubruta(sub: string): string {
  const limpia = sub.replace(/^\/+/, "");
  return limpia === "." ? "" : limpia;
}

export function precargarDestinoPanel(
  variant: VariantePanelPrecarga,
  subruta: string,
  coopId?: string,
) {
  const clave = normalizarSubruta(subruta);
  if (variant === "oficina") {
    const cargador = CHUNKS_OFICINA[clave];
    if (cargador) cargarChunkUnaVez(`oficina:${clave}`, cargador);
    if (clave === "") precargarHttp([`/oficina/resumen?fecha=${hoyEcuador()}`]);
    else if (clave === "ventas")
      precargarHttp(["/oficina/contexto", "/catalogos/ciudades"]);
    else if (clave === "reservas") precargarHttp(["/oficina/reservas"]);
    else if (clave === "comprobantes") precargarHttp(["/oficina/comprobantes"]);
    else if (clave === "reembolsos") precargarHttp(["/oficina/reembolsos"]);
    return;
  }

  if (variant === "cooperativa") {
    const cargador = CHUNKS_COOPERATIVA[clave];
    if (cargador) cargarChunkUnaVez(`coop:${clave}`, cargador);
    if (clave === "buses" && coopId)
      precargarHttp([`/mikel/buses?cooperativaId=${encodeURIComponent(coopId)}`]);
    else if (clave === "personal" && coopId)
      precargarHttp([`/operacion/personal?cooperativaId=${encodeURIComponent(coopId)}`]);
    else if (clave === "grupos" && coopId)
      precargarHttp([`/mikel/grupos?cooperativaId=${encodeURIComponent(coopId)}`]);
    return;
  }

  const cargador = CHUNKS_ADMIN[clave];
  if (cargador) cargarChunkUnaVez(`admin:${clave}`, cargador);
  if (clave === "") {
    precargarHttp([`/admin/resumen?hasta=${encodeURIComponent(hoyEcuador())}`]);
  } else if (clave === "cooperativas") {
    precargarHttp([
      "/identidad/administracion",
      `/admin/resumen?hasta=${encodeURIComponent(hoyEcuador())}`,
    ]);
  } else if (clave === "usuarios") {
    precargarHttp(["/identidad/administracion"]);
  } else if (clave === "configuracion") {
    precargarHttp(["/mikel/configuracion-global"]);
  }
}

export function precargarChunksPanel(variant: VariantePanelPrecarga) {
  const mapa =
    variant === "oficina"
      ? CHUNKS_OFICINA
      : variant === "cooperativa"
        ? CHUNKS_COOPERATIVA
        : CHUNKS_ADMIN;
  for (const [clave, cargador] of Object.entries(mapa)) {
    cargarChunkUnaVez(`${variant}:${clave}`, cargador);
  }
}
