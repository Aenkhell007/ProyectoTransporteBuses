export type ModalidadViaje = "INTERPROVINCIAL" | "INTRAPROVINCIAL";

// GET /catalogos/ciudades (tabla ciudades, solo activas).
export interface TerminalCatalogo {
  id: string;
  nombre: string;
  tipo_punto?: string;
}

export interface CooperativaCatalogo {
  id: string;
  nombre: string;
  provincia: string | null;
  ambito_operacion: string;
}

export interface CatalogoIntraprovincial {
  provincias: string[];
  cooperativas: CooperativaCatalogo[];
  ciudades: Ciudad[];
}

export interface UbicacionBusqueda {
  terminal_id: string;
  nombre: string;
  tipo_punto: string;
  ciudad_id: string;
  ciudad: string;
  provincia: string;
  permite_embarque: boolean;
  permite_desembarque: boolean;
  tiene_viajes_futuros: boolean;
  destinos_terminal_ids: string[];
  origenes_terminal_ids: string[];
}

export interface CatalogoModalidadBusqueda {
  provincias: string[];
  cooperativas: CooperativaCatalogo[];
  ubicaciones: UbicacionBusqueda[];
}

export interface CatalogoBusquedaPublica {
  interprovincial: CatalogoModalidadBusqueda;
  intraprovincial: CatalogoModalidadBusqueda;
}

export interface Ciudad {
  id: string;
  nombre: string;
  provincia: string;
  terminales?: string[];
  terminales_detalle?: TerminalCatalogo[];
}

/** Destino destacado del inicio. El precio es referencial por pasajero, no una cotización. */
export interface DestinoDestacado {
  ciudad_id: string;
  nombre: string;
  tarifa_desde_centavos: number;
}

// POST /contacto -> enviar_contacto().
export interface SolicitudContacto {
  cooperativa_id: string | null;
  nombre: string;
  email: string;
  asunto: string;
  mensaje: string;
  consentimiento_version: string;
}
