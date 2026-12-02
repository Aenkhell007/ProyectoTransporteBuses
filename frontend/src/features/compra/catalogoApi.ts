import type {
  CatalogoBusquedaPublica,
  CatalogoIntraprovincial,
  Ciudad,
  DestinoDestacado,
  SolicitudContacto,
} from "../../types/compra/catalogo";
import { apiCompra } from "./cliente";
export async function obtenerCiudades(): Promise<Ciudad[]> {
  return (await apiCompra<{ data: Ciudad[] }>("/catalogos/ciudades")).data;
}
export function obtenerCatalogoIntraprovincial(): Promise<CatalogoIntraprovincial> {
  return apiCompra<CatalogoIntraprovincial>("/catalogos/intraprovincial");
}
export function obtenerCatalogoBusqueda(): Promise<CatalogoBusquedaPublica> {
  return apiCompra<CatalogoBusquedaPublica>("/catalogos/busqueda");
}
export async function obtenerDestinosDestacados(): Promise<DestinoDestacado[]> {
  return (await apiCompra<{ data: DestinoDestacado[] }>("/catalogos/destinos"))
    .data;
}
export const enviarContacto = (solicitud: SolicitudContacto) =>
  apiCompra<{ id: string }>("/contacto", {
    method: "POST",
    body: JSON.stringify(solicitud),
  });

export interface ContactoPublico {nombre:string;email:string|null;telefono:string|null;whatsapp:string|null;direccion:string|null}
export const obtenerContactoPublico=()=>apiCompra<{data:ContactoPublico|null}>('/catalogos/contacto');
