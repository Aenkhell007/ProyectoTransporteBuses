import { http } from '../../services/http';
import type { BusEditorDatos } from '../../components/flota/EditorBus';
import type { ConfiguracionGlobalDatos } from '../../components/configuracion/EditorConfiguracionGlobal';
import type { IdentidadCooperativaDatos } from '../../components/configuracion/EditorIdentidad';
import type { CompatibilidadGrupos, FrecuenciaCompatible, GrupoCompatible } from '../../components/flota/GruposHabilitadosEditor';
import type { ClaseAsiento } from '../../types/plano';

async function codificar(archivo: File) {
  let blob: Blob = archivo;
  if (archivo.type === 'image/svg+xml') {
    // El editor ya valida el SVG estático. Al servidor solo se envían píxeles.
    const url = URL.createObjectURL(archivo);
    try {
      const img = new Image(); img.src = url; await img.decode();
      const canvas = document.createElement('canvas'); canvas.width = Math.min(img.naturalWidth || 400, 2048); canvas.height = Math.min(img.naturalHeight || 200, 2048);
      canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
      blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('No se pudo convertir el logo.')), 'image/png'));
    } finally { URL.revokeObjectURL(url); }
  }
  return new Promise<{ base64: string }>((resolve, reject) => {
    const r = new FileReader(); r.onerror = () => reject(new Error('No se pudo leer la imagen.'));
    r.onload = () => resolve({ base64: String(r.result).split(',')[1] }); r.readAsDataURL(blob);
  });
}
const ambito = (ruta: string, cooperativaId?: string) => ruta + (cooperativaId ? '?cooperativaId=' + encodeURIComponent(cooperativaId) : '');
const guardar = <T,>(ruta: string, datos: unknown) => http<T>(`/mikel/${ruta}`, { method: 'PUT', body: JSON.stringify(datos) });
export interface GrupoCooperativa {
  id: string;
  nombre: string;
  descripcion: string;
  activo: boolean;
  ambito?: 'INTERPROVINCIAL' | 'URBANA' | 'RURAL';
  buses?: number;
  frecuencias?: number;
}
export interface OficinaCooperativa {
  id: string;
  nombre: string;
  direccion: string;
  telefono: string;
  activa: boolean;
}
export interface ConductorFlota {
  id: string;
  nombres: string;
  apellidos: string;
  email?: string;
  telefono?: string;
}
export interface BusResumenFlota {
  id: string;
  unidad: string;
  placa: string;
  activo: boolean;
  chasis?: string;
  carroceria?: string;
  grupo_id?: string;
  grupo_nombre?: string;
  conductor_principal_id?: string | null;
  conductor_secundario_id?: string | null;
  pisos?: number;
  asientos_normal?: number;
  asientos_vip?: number;
  tiene_bano?: boolean;
  foto_url?: string | null;
  servicios?: string[];
}
export interface CatalogosEditor {
  buses: BusResumenFlota[];
  grupos: { id: string; nombre: string }[];
  clases: ClaseAsiento[];
  servicios: { id: string; nombre: string }[];
  chasis?: string[];
  carrocerias?: string[];
  ambitoOperacion?: 'INTERPROVINCIAL' | 'URBANA' | 'RURAL';
  conductores?: ConductorFlota[];
}
export const editorApi = {
  ambitos: (permiso: string) => http<{ cooperativas: { id: string; nombre: string }[] }>('/mikel/ambitos/' + encodeURIComponent(permiso)),
  catalogos: (cooperativaId?: string) => http<CatalogosEditor>(ambito('/mikel/buses', cooperativaId)),
  bus: (id: string, cooperativaId?: string) => http<BusEditorDatos>(ambito(`/mikel/buses/${encodeURIComponent(id)}`, cooperativaId)),
  guardarBus: async (datos: BusEditorDatos, fotos: File[], crearVersion: boolean, cooperativaId?: string) => guardar<BusEditorDatos>(ambito('buses', cooperativaId), { datos, fotos: await Promise.all(fotos.map(codificar)), crearVersion }),
  ambitosIdentidad: () => http<{ cooperativas: { id: string; nombre: string }[] }>('/mikel/identidad/ambitos'),
  identidad: (cooperativaId?: string) => http<IdentidadCooperativaDatos>(`/mikel/identidad${cooperativaId ? '?cooperativaId=' + encodeURIComponent(cooperativaId) : ''}`),
  guardarIdentidad: async (datos: IdentidadCooperativaDatos, logo: File | null, cooperativaId?: string) => guardar<IdentidadCooperativaDatos>(`identidad${cooperativaId ? '?cooperativaId=' + encodeURIComponent(cooperativaId) : ''}`, { datos, logo: logo ? await codificar(logo) : null }),
  global: () => http<{ datos: ConfiguracionGlobalDatos; canales: { correo: boolean; whatsapp: boolean }; admiteMfa: boolean }>('/mikel/global'),
  guardarGlobal: (datos: ConfiguracionGlobalDatos) => guardar<ConfiguracionGlobalDatos>('global', datos),
  compatibilidades: (cooperativaId?: string) => http<{ grupos: GrupoCompatible[]; frecuencias: (FrecuenciaCompatible & { version: number })[] }>(ambito('/mikel/compatibilidades', cooperativaId)),
  listarGrupos: (cooperativaId?: string) => http<{ grupos: GrupoCooperativa[] }>(ambito('/mikel/grupos', cooperativaId)),
  crearGrupo: (datos: Omit<GrupoCooperativa, 'id' | 'buses' | 'frecuencias'>, cooperativaId?: string) => http<{ grupo: GrupoCooperativa; mensaje: string }>(ambito('/mikel/grupos', cooperativaId), { method: 'POST', body: JSON.stringify(datos) }),
  actualizarGrupo: (id: string, datos: Omit<GrupoCooperativa, 'id' | 'buses' | 'frecuencias'>, cooperativaId?: string) => guardar<{ grupo: GrupoCooperativa; mensaje: string }>(ambito(`grupos/${encodeURIComponent(id)}`, cooperativaId), datos),
  guardarCompatibilidades: (datos: CompatibilidadGrupos, cooperativaId?: string) => guardar<CompatibilidadGrupos>(ambito('compatibilidades', cooperativaId), datos),
  listarOficinas: (cooperativaId?: string) => http<{ oficinas: OficinaCooperativa[] }>(ambito('/mikel/oficinas', cooperativaId)),
  crearOficina: (datos: Omit<OficinaCooperativa, 'id'>, cooperativaId?: string) => http<{ oficina: OficinaCooperativa; mensaje: string }>(ambito('/mikel/oficinas', cooperativaId), { method: 'POST', body: JSON.stringify(datos) }),
  actualizarOficina: (id: string, datos: Omit<OficinaCooperativa, 'id'>, cooperativaId?: string) => guardar<{ oficina: OficinaCooperativa; mensaje: string }>(ambito(`oficinas/${encodeURIComponent(id)}`, cooperativaId), datos),
};
