import type {
  Ciudad,
  ModalidadViaje,
  UbicacionBusqueda,
} from "../../types/compra/catalogo";
import { esFechaValida } from "./fechas";

/** Valor de config_global.limite_pasajeros. Cuando exista la API vendrá del servidor. */
export const LIMITE_PASAJEROS = 10;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ETIQUETA_TIPO_PUNTO: Record<string, string> = {
  TERMINAL: "Terminal terrestre",
  PARADERO: "Paradero",
  MERCADO: "Mercado",
  PARROQUIA: "Parroquia",
  BARRIO: "Barrio",
  SECTOR: "Sector",
  REFERENCIA: "Punto de referencia",
};

/** Valores del formulario tal como se escriben (texto). */
export interface FormularioBusqueda {
  modalidad?: ModalidadViaje;
  provincia?: string;
  origen: string;
  destino: string;
  origenTerminal?: string;
  destinoTerminal?: string;
  fecha: string;
  cantidad: string;
}

/** Criterios validados que viajan en la URL de la vista 2. */
export interface CriteriosBusqueda {
  modalidad?: ModalidadViaje;
  provincia?: string;
  origen: string;
  destino: string;
  origenTerminal?: string;
  destinoTerminal?: string;
  fecha: string;
  /** null cuando el usuario está explorando sin especificar pasajeros todavía. */
  cantidad: number | null;
}

export type ErroresBusqueda = Partial<Record<keyof FormularioBusqueda, string>>;

export const FORMULARIO_VACIO: FormularioBusqueda = {
  origen: "",
  destino: "",
  origenTerminal: "",
  destinoTerminal: "",
  fecha: "",
  cantidad: "",
};

export interface OpcionUbicacion {
  valor: string;
  etiqueta: string;
  subtitulo?: string;
}

export function codificarSeleccionUbicacion(
  ciudadId: string,
  terminalId?: string,
): string {
  const ciudad = ciudadId.trim();
  const terminal = (terminalId ?? "").trim();
  if (!ciudad) return "";
  return terminal ? `${ciudad}::${terminal}` : ciudad;
}

export function decodificarSeleccionUbicacion(valor: string): {
  ciudadId: string;
  terminalId: string;
} {
  const [ciudadId = "", terminalId = ""] = valor.split("::");
  return { ciudadId: ciudadId.trim(), terminalId: terminalId.trim() };
}

/** Construye opciones por ciudad y por cada terminal interprovincial (conservado para compatibilidad de pruebas y oficina). */
export function construirOpcionesUbicacion(
  ciudades: readonly Ciudad[],
): OpcionUbicacion[] {
  const opciones: OpcionUbicacion[] = [];
  for (const c of ciudades) {
    const detalle = c.terminales_detalle ?? [];
    const nombresTerminales =
      detalle.length > 0 ? detalle.map((t) => t.nombre) : (c.terminales ?? []);
    const subtituloCiudad = nombresTerminales.length
      ? `${c.provincia ? `${c.provincia} · ` : ""}${
          nombresTerminales.length > 1 ? "Todas las terminales: " : ""
        }${nombresTerminales.join(" · ")}`
      : c.provincia || undefined;

    opciones.push({
      valor: c.id,
      etiqueta: c.provincia ? `${c.nombre} (${c.provincia})` : c.nombre,
      subtitulo: subtituloCiudad,
    });

    if (detalle.length > 0) {
      for (const t of detalle) {
        const tipoTexto =
          t.tipo_punto && ETIQUETA_TIPO_PUNTO[t.tipo_punto]
            ? ETIQUETA_TIPO_PUNTO[t.tipo_punto]
            : "Terminal interprovincial";
        opciones.push({
          valor: codificarSeleccionUbicacion(c.id, t.id),
          etiqueta: `${c.nombre} — ${t.nombre}`,
          subtitulo: c.provincia ? `${c.provincia} · ${tipoTexto}` : tipoTexto,
        });
      }
    }
  }
  return opciones;
}

/**
 * Construye opciones verificadas vinculadas a rutas activas, respetando permisos de
 * embarque/desembarque, orden del recorrido y conexiones válidas con la contraparte.
 */
export function construirOpcionesDesdeUbicaciones(
  ubicaciones: readonly UbicacionBusqueda[],
  rol: "ORIGEN" | "DESTINO",
  contraparte?: { ciudadId?: string; terminalId?: string },
): OpcionUbicacion[] {
  const contraTerm = (contraparte?.terminalId ?? "").trim();
  const contraCiudad = (contraparte?.ciudadId ?? "").trim();

  let terminalesContraparte: Set<string> | null = null;
  if (contraTerm) {
    terminalesContraparte = new Set([contraTerm]);
  } else if (contraCiudad) {
    terminalesContraparte = new Set(
      ubicaciones
        .filter((u) => u.ciudad_id === contraCiudad)
        .map((u) => u.terminal_id),
    );
  }

  const filtradas = ubicaciones.filter((u) => {
    if (rol === "ORIGEN" && !u.permite_embarque) return false;
    if (rol === "DESTINO" && !u.permite_desembarque) return false;
    if (!terminalesContraparte) return true;
    const alcanzables =
      rol === "ORIGEN" ? u.destinos_terminal_ids : u.origenes_terminal_ids;
    return alcanzables.some((tid) => terminalesContraparte!.has(tid));
  });

  const ordenCiudades: string[] = [];
  const porCiudad = new Map<string, UbicacionBusqueda[]>();
  const vistos = new Set<string>();

  for (const u of filtradas) {
    if (vistos.has(u.terminal_id)) continue;
    vistos.add(u.terminal_id);
    if (!porCiudad.has(u.ciudad_id)) {
      porCiudad.set(u.ciudad_id, []);
      ordenCiudades.push(u.ciudad_id);
    }
    porCiudad.get(u.ciudad_id)!.push(u);
  }

  const opciones: OpcionUbicacion[] = [];
  for (const cid of ordenCiudades) {
    const items = porCiudad.get(cid)!;
    const base = items[0];
    if (items.length > 1) {
      opciones.push({
        valor: cid,
        etiqueta: `${base.ciudad} (${base.provincia}) — Todas`,
        subtitulo: `${base.provincia} · ${items.map((x) => x.nombre).join(" · ")}`,
      });
    }
    for (const t of items) {
      const tipoTexto =
        ETIQUETA_TIPO_PUNTO[t.tipo_punto] ?? "Terminal / parada autorizada";
      opciones.push({
        valor: codificarSeleccionUbicacion(t.ciudad_id, t.terminal_id),
        etiqueta: `${t.ciudad} — ${t.nombre}`,
        subtitulo: `${t.provincia} · ${tipoTexto}`,
      });
    }
  }
  return opciones;
}

export function esUuidBusqueda(valor: string | undefined): boolean {
  return Boolean(valor && UUID_REGEX.test(valor.trim()));
}

export function validarBusqueda(
  formulario: FormularioBusqueda,
  ciudadesValidas: ReadonlySet<string>,
  hoy: string,
): { criterios: CriteriosBusqueda | null; errores: ErroresBusqueda } {
  const errores: ErroresBusqueda = {};
  const modalidad: ModalidadViaje =
    formulario.modalidad === "INTRAPROVINCIAL"
      ? "INTRAPROVINCIAL"
      : "INTERPROVINCIAL";
  const {
    origen,
    destino,
    origenTerminal = "",
    destinoTerminal = "",
    provincia = "",
    fecha,
  } = formulario;

  if (origen && !ciudadesValidas.has(origen)) {
    errores.origen = "Elige una terminal o punto válido de la lista.";
  }
  if (destino && !ciudadesValidas.has(destino)) {
    errores.destino = "Elige una terminal o punto válido de la lista.";
  }

  if (!errores.origen && !errores.destino) {
    if (origenTerminal && destinoTerminal && origenTerminal === destinoTerminal) {
      errores.destino = "El punto de destino debe ser distinto del de origen.";
    } else if (
      origen &&
      destino &&
      origen === destino &&
      (modalidad === "INTERPROVINCIAL" || (!origenTerminal && !destinoTerminal))
    ) {
      errores.destino =
        modalidad === "INTERPROVINCIAL"
          ? "El destino debe ser distinto del origen."
          : "El destino debe ser distinto del origen (o elige puntos distintos).";
    }
  }

  if (fecha) {
    if (!esFechaValida(fecha)) errores.fecha = "La fecha no es válida.";
    else if (fecha < hoy) errores.fecha = "La fecha no puede ser anterior a hoy.";
  }

  const cantRaw = (formulario.cantidad ?? "").trim();
  let cantidad: number | null = null;
  if (cantRaw !== "") {
    const n = Number(cantRaw);
    if (!/^\d+$/.test(cantRaw) || n < 1 || n > LIMITE_PASAJEROS) {
      errores.cantidad = `Elige entre 1 y ${LIMITE_PASAJEROS} pasajeros.`;
    } else {
      cantidad = n;
    }
  }

  if (Object.keys(errores).length > 0) return { criterios: null, errores };

  const provLimpia = modalidad === "INTRAPROVINCIAL" ? provincia.trim() : "";
  return {
    criterios: {
      ...(modalidad === "INTRAPROVINCIAL" ? { modalidad } : {}),
      ...(provLimpia ? { provincia: provLimpia } : {}),
      origen,
      destino,
      ...(origenTerminal ? { origenTerminal } : {}),
      ...(destinoTerminal ? { destinoTerminal } : {}),
      fecha,
      cantidad,
    },
    errores,
  };
}

/** Valida criterios directamente desde UUIDs en la URL sin esperar al catálogo. */
export function criteriosInmediatosDesdeFormulario(
  formulario: FormularioBusqueda,
  hoy: string,
): CriteriosBusqueda | null {
  const modalidad: ModalidadViaje =
    formulario.modalidad === "INTRAPROVINCIAL"
      ? "INTRAPROVINCIAL"
      : "INTERPROVINCIAL";
  const {
    origen,
    destino,
    origenTerminal = "",
    destinoTerminal = "",
    provincia = "",
    fecha,
    cantidad,
  } = formulario;

  if ((origen && !esUuidBusqueda(origen)) || (destino && !esUuidBusqueda(destino))) {
    return null;
  }
  if (
    (origenTerminal && !esUuidBusqueda(origenTerminal)) ||
    (destinoTerminal && !esUuidBusqueda(destinoTerminal))
  ) {
    return null;
  }
  if (origenTerminal && destinoTerminal && origenTerminal === destinoTerminal) {
    return null;
  }
  if (
    origen &&
    destino &&
    origen === destino &&
    (modalidad === "INTERPROVINCIAL" || (!origenTerminal && !destinoTerminal))
  ) {
    return null;
  }
  if (fecha && (!esFechaValida(fecha) || fecha < hoy)) return null;

  const cantRaw = (cantidad ?? "").trim();
  let num: number | null = null;
  if (cantRaw !== "") {
    const n = Number(cantRaw);
    if (!/^\d+$/.test(cantRaw) || n < 1 || n > LIMITE_PASAJEROS) return null;
    num = n;
  }

  const provLimpia = modalidad === "INTRAPROVINCIAL" ? provincia.trim() : "";
  return {
    ...(modalidad === "INTRAPROVINCIAL" ? { modalidad } : {}),
    ...(provLimpia ? { provincia: provLimpia } : {}),
    origen,
    destino,
    ...(origenTerminal ? { origenTerminal } : {}),
    ...(destinoTerminal ? { destinoTerminal } : {}),
    fecha,
    cantidad: num,
  };
}

/** Lee los criterios de la URL sin validarlos; la pantalla valida antes de consultar. */
export function formularioDesdeUrl(
  params: URLSearchParams,
): FormularioBusqueda {
  const modRaw = (params.get("modalidad") ?? "").trim().toLowerCase();
  const modalidad: ModalidadViaje | undefined =
    modRaw === "intraprovincial" ? "INTRAPROVINCIAL" : undefined;
  const provincia = modalidad ? (params.get("provincia") ?? "") : "";
  return {
    ...(modalidad ? { modalidad } : {}),
    ...(provincia ? { provincia } : {}),
    origen: params.get("origen") ?? "",
    destino: params.get("destino") ?? "",
    origenTerminal: params.get("origen_terminal") ?? "",
    destinoTerminal: params.get("destino_terminal") ?? "",
    fecha: params.get("fecha") ?? "",
    cantidad: params.get("cantidad") ?? "",
  };
}

export function criteriosAUrl(
  criterios: CriteriosBusqueda,
  extra: Record<string, string> = {},
): URLSearchParams {
  const params = new URLSearchParams();
  if (criterios.modalidad === "INTRAPROVINCIAL") {
    params.set("modalidad", "intraprovincial");
    if (criterios.provincia) params.set("provincia", criterios.provincia);
  }
  if (criterios.origen) params.set("origen", criterios.origen);
  if (criterios.destino) params.set("destino", criterios.destino);
  if (criterios.origenTerminal) {
    params.set("origen_terminal", criterios.origenTerminal);
  }
  if (criterios.destinoTerminal) {
    params.set("destino_terminal", criterios.destinoTerminal);
  }
  if (criterios.fecha) params.set("fecha", criterios.fecha);
  if (criterios.cantidad !== null) {
    params.set("cantidad", String(criterios.cantidad));
  }
  for (const [clave, valor] of Object.entries(extra))
    if (valor) params.set(clave, valor);
  return params;
}
