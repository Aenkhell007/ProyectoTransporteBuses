import type { Ciudad } from "../../types/compra/catalogo";
import { esFechaValida } from "./fechas";

/** Valor de config_global.limite_pasajeros. Cuando exista la API vendrá del servidor. */
export const LIMITE_PASAJEROS = 10;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Valores del formulario tal como se escriben (texto). */
export interface FormularioBusqueda {
  origen: string;
  destino: string;
  origenTerminal?: string;
  destinoTerminal?: string;
  fecha: string;
  cantidad: string;
}

/** Criterios validados que viajan en la URL de la vista 2. */
export interface CriteriosBusqueda {
  origen: string;
  destino: string;
  origenTerminal?: string;
  destinoTerminal?: string;
  fecha: string;
  cantidad: number;
}

export type ErroresBusqueda = Partial<Record<keyof FormularioBusqueda, string>>;

export const FORMULARIO_VACIO: FormularioBusqueda = {
  origen: "",
  destino: "",
  origenTerminal: "",
  destinoTerminal: "",
  fecha: "",
  cantidad: "1",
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

/** Construye opciones por ciudad y por cada terminal interprovincial (ej. Quitumbe, Carcelén). */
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
        opciones.push({
          valor: codificarSeleccionUbicacion(c.id, t.id),
          etiqueta: `${c.nombre} — ${t.nombre}`,
          subtitulo: c.provincia
            ? `${c.provincia} · Terminal interprovincial`
            : "Terminal interprovincial",
        });
      }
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
  const {
    origen,
    destino,
    origenTerminal = "",
    destinoTerminal = "",
    fecha,
  } = formulario;

  if (!origen) errores.origen = "Selecciona la ciudad o terminal de origen.";
  else if (!ciudadesValidas.has(origen))
    errores.origen = "Elige una ciudad o terminal de la lista.";

  if (!destino) errores.destino = "Selecciona la ciudad o terminal de destino.";
  else if (!ciudadesValidas.has(destino))
    errores.destino = "Elige una ciudad o terminal de la lista.";
  else if (destino === origen)
    errores.destino = "El destino debe ser distinto del origen.";

  if (!fecha) errores.fecha = "Selecciona la fecha de viaje.";
  else if (!esFechaValida(fecha)) errores.fecha = "La fecha no es válida.";
  else if (fecha < hoy) errores.fecha = "La fecha no puede ser anterior a hoy.";

  const cantidad = Number(formulario.cantidad);
  if (
    !/^\d+$/.test(formulario.cantidad) ||
    cantidad < 1 ||
    cantidad > LIMITE_PASAJEROS
  ) {
    errores.cantidad = `Elige entre 1 y ${LIMITE_PASAJEROS} pasajeros.`;
  }

  if (Object.keys(errores).length > 0) return { criterios: null, errores };
  return {
    criterios: {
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

/** Valida criterios directamente desde UUIDs en la URL sin esperar al catálogo de ciudades. */
export function criteriosInmediatosDesdeFormulario(
  formulario: FormularioBusqueda,
  hoy: string,
): CriteriosBusqueda | null {
  const {
    origen,
    destino,
    origenTerminal = "",
    destinoTerminal = "",
    fecha,
    cantidad,
  } = formulario;
  if (!esUuidBusqueda(origen) || !esUuidBusqueda(destino) || origen === destino)
    return null;
  if (
    (origenTerminal && !esUuidBusqueda(origenTerminal)) ||
    (destinoTerminal && !esUuidBusqueda(destinoTerminal))
  ) {
    return null;
  }
  if (!esFechaValida(fecha) || fecha < hoy) return null;
  const num = Number(cantidad);
  if (!/^\d+$/.test(cantidad) || num < 1 || num > LIMITE_PASAJEROS) return null;
  return {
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
  return {
    origen: params.get("origen") ?? "",
    destino: params.get("destino") ?? "",
    origenTerminal: params.get("origen_terminal") ?? "",
    destinoTerminal: params.get("destino_terminal") ?? "",
    fecha: params.get("fecha") ?? "",
    cantidad: params.get("cantidad") ?? "1",
  };
}

export function criteriosAUrl(
  criterios: CriteriosBusqueda,
  extra: Record<string, string> = {},
): URLSearchParams {
  const params = new URLSearchParams({
    origen: criterios.origen,
    destino: criterios.destino,
    fecha: criterios.fecha,
    cantidad: String(criterios.cantidad),
  });
  if (criterios.origenTerminal) {
    params.set("origen_terminal", criterios.origenTerminal);
  }
  if (criterios.destinoTerminal) {
    params.set("destino_terminal", criterios.destinoTerminal);
  }
  for (const [clave, valor] of Object.entries(extra))
    if (valor) params.set(clave, valor);
  return params;
}
