import type { ListaPaginada } from "../../types/compra/api";
import type {
  ClaseAsientoCodigo,
  Cooperativa,
  DetalleViaje,
  RutaActivaResultado,
  ViajeResultado,
} from "../../types/compra/viajes";
import type { CriteriosBusqueda } from "./busqueda";
import type { FiltrosViajes } from "./filtrosViajes";
import { apiCompra } from "./cliente";

function construirQueryBusqueda(
  criterios: CriteriosBusqueda,
  filtros: FiltrosViajes,
  cursor?: string | null,
): URLSearchParams {
  const p = new URLSearchParams();
  if (criterios.modalidad === "INTRAPROVINCIAL") {
    p.set("modalidad", "INTRAPROVINCIAL");
  }
  if (criterios.cantidad !== null) {
    p.set("cantidad", String(criterios.cantidad));
  }
  if (criterios.origen) p.set("origen_ciudad_id", criterios.origen);
  if (criterios.destino) p.set("destino_ciudad_id", criterios.destino);
  if (criterios.fecha) p.set("fecha", criterios.fecha);
  if (criterios.provincia) p.set("provincia", criterios.provincia);
  if (criterios.origenTerminal) {
    p.set("origen_terminal_id", criterios.origenTerminal);
  }
  if (criterios.destinoTerminal) {
    p.set("destino_terminal_id", criterios.destinoTerminal);
  }
  for (const [k, v] of Object.entries(filtros))
    if (v !== "" && v !== null) p.set(k, String(v));
  if (cursor) p.set("cursor", cursor);
  return p;
}

export function buscarViajes(
  criterios: CriteriosBusqueda,
  filtros: FiltrosViajes,
  cursor: string | null,
): Promise<ListaPaginada<ViajeResultado>> {
  return apiCompra(`/viajes?${construirQueryBusqueda(criterios, filtros, cursor)}`);
}

export function buscarRutasActivas(
  criterios: CriteriosBusqueda,
  filtros: FiltrosViajes,
): Promise<{ data: RutaActivaResultado[] }> {
  return apiCompra(`/rutas?${construirQueryBusqueda(criterios, filtros)}`);
}
export function obtenerDetalleViaje(
  viajeId: string,
  _fecha: string,
  origenOrden: number,
  destinoOrden: number,
  _clase: ClaseAsientoCodigo | "",
): Promise<DetalleViaje> {
  return apiCompra(
    `/viajes/${encodeURIComponent(viajeId)}?origen_orden=${origenOrden}&destino_orden=${destinoOrden}`,
  );
}
export const verificarViaje = (
  viaje: ViajeResultado,
  fecha: string,
  clase: ClaseAsientoCodigo | "",
) =>
  obtenerDetalleViaje(
    viaje.viaje_id,
    fecha,
    viaje.origen_orden,
    viaje.destino_orden,
    clase,
  );
export const obtenerOpcionesFiltro = () =>
  apiCompra<{
    cooperativas: Cooperativa[];
    chasis: string[];
    carrocerias: string[];
  }>("/catalogos/filtros-viajes");

// Tipo conservado para los fixtures aislados; los servicios reales no importan esos fixtures.
export interface ViajeReservable {
  viaje: import("../../types/compra/reserva").ReservaPendiente["viaje"];
  bus: import("../../types/compra/reserva").ReservaPendiente["bus"];
  tarifas: Partial<Record<ClaseAsientoCodigo, number>>;
}
