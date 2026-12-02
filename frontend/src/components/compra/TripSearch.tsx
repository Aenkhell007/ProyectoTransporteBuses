import { useId, useMemo } from "react";
import type { ReactNode, Ref } from "react";
import type {
  CatalogoBusquedaPublica,
  Ciudad,
  ModalidadViaje,
} from "../../types/compra/catalogo";
import {
  codificarSeleccionUbicacion,
  construirOpcionesDesdeUbicaciones,
  construirOpcionesUbicacion,
  decodificarSeleccionUbicacion,
  FORMULARIO_VACIO,
  LIMITE_PASAJEROS,
} from "../../features/compra/busqueda";
import type {
  ErroresBusqueda,
  FormularioBusqueda,
} from "../../features/compra/busqueda";
import { Icono } from "./Icono";
import type { NombreIcono } from "./Icono";
import { ComboBusqueda } from "../ui/ComboBusqueda";

export type EstadoCarga = "cargando" | "listo" | "error";

interface TripSearchProps {
  ciudades?: Ciudad[];
  catalogoBusqueda?: CatalogoBusquedaPublica | null;
  estadoCiudades: EstadoCarga;
  onReintentar: () => void;
  valores: FormularioBusqueda;
  onCambiar: (valores: FormularioBusqueda) => void;
  onCambioModalidad?: (modalidad: ModalidadViaje) => void;
  onLimpiar?: () => void;
  errores: ErroresBusqueda;
  onBuscar: () => void;
  hoy: string;
  compacto?: boolean;
  aviso?: ReactNode;
  ref?: Ref<HTMLFormElement>;
}

const control =
  "peer h-11 w-full appearance-none rounded-md border bg-white pr-9 pl-3 text-[15px] text-slate-800 outline-none transition focus-visible:border-blue-600 focus-visible:ring-2 focus-visible:ring-blue-200 disabled:bg-slate-100 disabled:text-slate-400";

/** Formulario unificado de exploración y búsqueda por modalidad, provincia, terminales y paradas. */
export function TripSearch({
  ciudades = [],
  catalogoBusqueda,
  estadoCiudades,
  onReintentar,
  valores,
  onCambiar,
  onCambioModalidad,
  onLimpiar,
  errores,
  onBuscar,
  hoy,
  compacto = false,
  aviso,
  ref,
}: TripSearchProps) {
  const id = useId();
  const modalidad: ModalidadViaje =
    valores.modalidad === "INTRAPROVINCIAL" ? "INTRAPROVINCIAL" : "INTERPROVINCIAL";
  const esIntra = modalidad === "INTRAPROVINCIAL";

  const bloqueModalidad = catalogoBusqueda
    ? esIntra
      ? catalogoBusqueda.intraprovincial
      : catalogoBusqueda.interprovincial
    : null;

  const provinciasOrdenadas = useMemo(() => {
    if (!bloqueModalidad) return [];
    const conCoops = new Set(
      bloqueModalidad.cooperativas.map((c) => c.provincia).filter(Boolean) as string[],
    );
    return [...bloqueModalidad.provincias].sort((a, b) => {
      const ha = conCoops.has(a) ? 0 : 1;
      const hb = conCoops.has(b) ? 0 : 1;
      return ha - hb || a.localeCompare(b, "es");
    });
  }, [bloqueModalidad]);

  const ubicacionesModalidad = useMemo(() => {
    const base = bloqueModalidad?.ubicaciones ?? [];
    if (!esIntra || !valores.provincia) return base;
    return base.filter((u) => u.provincia === valores.provincia);
  }, [bloqueModalidad, esIntra, valores.provincia]);

  const cargando = estadoCiudades === "cargando" && !bloqueModalidad && ciudades.length === 0;
  const textoCarga = cargando ? "Cargando terminales…" : "Terminales no disponibles";

  const cambiar = (campo: keyof FormularioBusqueda, valor: string) =>
    onCambiar({ ...valores, [campo]: valor });

  const cambiarModalidad = (nueva: ModalidadViaje) => {
    if (nueva === modalidad) return;
    onCambiar({
      ...(nueva === "INTRAPROVINCIAL" ? { modalidad: "INTRAPROVINCIAL" } : {}),
      provincia: "",
      origen: "",
      destino: "",
      origenTerminal: "",
      destinoTerminal: "",
      fecha: valores.fecha,
      cantidad: valores.cantidad,
    });
    onCambioModalidad?.(nueva);
  };

  const opcionesOrigen = useMemo(() => {
    if (bloqueModalidad) {
      return construirOpcionesDesdeUbicaciones(ubicacionesModalidad, "ORIGEN", {
        ciudadId: valores.destino,
        terminalId: valores.destinoTerminal,
      });
    }
    return construirOpcionesUbicacion(ciudades);
  }, [bloqueModalidad, ubicacionesModalidad, valores.destino, valores.destinoTerminal, ciudades]);

  const opcionesDestino = useMemo(() => {
    if (bloqueModalidad) {
      return construirOpcionesDesdeUbicaciones(ubicacionesModalidad, "DESTINO", {
        ciudadId: valores.origen,
        terminalId: valores.origenTerminal,
      });
    }
    return construirOpcionesUbicacion(ciudades);
  }, [bloqueModalidad, ubicacionesModalidad, valores.origen, valores.origenTerminal, ciudades]);

  const valorOrigen = codificarSeleccionUbicacion(
    valores.origen,
    valores.origenTerminal,
  );
  const valorDestino = codificarSeleccionUbicacion(
    valores.destino,
    valores.destinoTerminal,
  );

  const puedeIntercambiar = useMemo(() => {
    if (!valores.origen || !valores.destino) return false;
    if (!bloqueModalidad) return valores.origen !== valores.destino;
    const existeEnOrigen = construirOpcionesDesdeUbicaciones(ubicacionesModalidad, "ORIGEN").some(
      (o) => o.valor === valorDestino,
    );
    const existeEnDestino = construirOpcionesDesdeUbicaciones(ubicacionesModalidad, "DESTINO").some(
      (o) => o.valor === valorOrigen,
    );
    return existeEnOrigen && existeEnDestino;
  }, [valores.origen, valores.destino, bloqueModalidad, ubicacionesModalidad, valorOrigen, valorDestino]);

  const hayAlgunFiltro = Boolean(
    valores.provincia ||
      valores.origen ||
      valores.destino ||
      valores.origenTerminal ||
      valores.destinoTerminal ||
      valores.fecha ||
      valores.cantidad,
  );

  return (
    <form
      ref={ref}
      noValidate
      aria-label="Buscar pasajes"
      id="buscar"
      onSubmit={(e) => {
        e.preventDefault();
        onBuscar();
      }}
      className={`rounded-lg bg-white ring-1 ring-slate-200 ${compacto ? "p-3 sm:p-4 shadow-xs" : "p-4 sm:p-5 shadow-lg"}`}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-100 pb-3">
        <div
          role="tablist"
          aria-label="Modalidad de viaje"
          className="inline-flex w-full sm:w-auto rounded-lg bg-slate-100 p-1"
        >
          {(
            [
              ["INTERPROVINCIAL", "Interprovincial", "Viajes entre distintas provincias"],
              ["INTRAPROVINCIAL", "Intraprovincial", "Viajes dentro de la misma provincia"],
            ] as const
          ).map(([valorMod, tituloMod, descMod]) => {
            const activo = modalidad === valorMod;
            return (
              <button
                key={valorMod}
                type="button"
                role="tab"
                aria-selected={activo}
                title={descMod}
                onClick={() => cambiarModalidad(valorMod)}
                className={`flex-1 sm:flex-initial min-h-10 rounded-md px-3.5 py-1.5 text-sm font-semibold transition focus-visible:outline-2 focus-visible:outline-blue-600 ${
                  activo
                    ? "bg-[#08035b] text-white shadow-xs"
                    : "text-slate-700 hover:bg-white/70 hover:text-[#08035b]"
                }`}
              >
                {tituloMod}
              </button>
            );
          })}
        </div>

        {esIntra && (
          <div className="flex w-full flex-wrap items-center gap-2 text-sm sm:w-auto">
            <label htmlFor={`${id}-provincia`} className="font-semibold text-slate-700">
              Provincia (opcional):
            </label>
            <select
              id={`${id}-provincia`}
              value={valores.provincia ?? ""}
              onChange={(e) => {
                const prov = e.target.value;
                const origenValido =
                  !prov ||
                  (bloqueModalidad?.ubicaciones ?? []).some(
                    (u) => u.ciudad_id === valores.origen && u.provincia === prov,
                  );
                const destinoValido =
                  !prov ||
                  (bloqueModalidad?.ubicaciones ?? []).some(
                    (u) => u.ciudad_id === valores.destino && u.provincia === prov,
                  );
                onCambiar({
                  ...valores,
                  modalidad: "INTRAPROVINCIAL",
                  provincia: prov,
                  ...(origenValido ? {} : { origen: "", origenTerminal: "" }),
                  ...(destinoValido ? {} : { destino: "", destinoTerminal: "" }),
                });
              }}
              className="h-10 flex-1 sm:flex-initial rounded-md border border-slate-300 bg-white px-2.5 text-sm text-slate-800 outline-none focus-visible:border-blue-600 focus-visible:ring-2 focus-visible:ring-blue-200"
            >
              <option value="">Todas las provincias</option>
              {provinciasOrdenadas.map((prov) => (
                <option key={prov} value={prov}>
                  {prov}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      <div className="grid gap-3 lg:grid-cols-[1fr_auto_1fr_0.9fr_0.9fr_auto] lg:items-start">
        <Campo
          id={`${id}-origen`}
          etiqueta="Origen (opcional)"
          icono="ubicacion"
          error={errores.origen}
          sinFlecha
        >
          <ComboBusqueda
            id={`${id}-origen`}
            value={valorOrigen}
            disabled={cargando}
            ariaInvalid={!!errores.origen}
            ariaDescribedBy={errores.origen ? `${id}-origen-error` : undefined}
            onChange={(v) => {
              const { ciudadId, terminalId } = decodificarSeleccionUbicacion(v);
              const siguienteDest =
                valores.destino &&
                ciudadId &&
                bloqueModalidad &&
                !construirOpcionesDesdeUbicaciones(ubicacionesModalidad, "DESTINO", {
                  ciudadId,
                  terminalId,
                }).some((op) => op.valor === valorDestino)
                  ? { destino: "", destinoTerminal: "" }
                  : {};
              onCambiar({
                ...valores,
                origen: ciudadId,
                origenTerminal: terminalId,
                ...siguienteDest,
              });
            }}
            opciones={opcionesOrigen}
            placeholder={
              cargando
                ? textoCarga
                : opcionesOrigen.length === 0
                  ? esIntra
                    ? "Sin puntos activos en esta provincia"
                    : "Sin terminales de embarque activas"
                  : esIntra
                    ? "Terminal o parada de subida (opcional)"
                    : "Terminal o ciudad de origen (ej. Quitumbe)"
            }
            className={`${control} pr-3 ${errores.origen ? "border-red-500" : "border-slate-300"}`}
          />
        </Campo>

        <div className="flex justify-center lg:pt-7">
          <button
            type="button"
            disabled={!puedeIntercambiar}
            onClick={() =>
              onCambiar({
                ...valores,
                origen: valores.destino,
                destino: valores.origen,
                origenTerminal: valores.destinoTerminal ?? "",
                destinoTerminal: valores.origenTerminal ?? "",
              })
            }
            aria-label="Intercambiar origen y destino"
            title={
              puedeIntercambiar
                ? "Intercambiar origen y destino"
                : "Solo disponible si el sentido inverso existe en ruta"
            }
            className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-slate-200 text-slate-700 transition hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Icono
              nombre="intercambiar"
              className="h-5 w-5 rotate-90 lg:rotate-0"
            />
          </button>
        </div>

        <Campo
          id={`${id}-destino`}
          etiqueta="Destino (opcional)"
          icono="ubicacion"
          error={errores.destino}
          sinFlecha
        >
          <ComboBusqueda
            id={`${id}-destino`}
            value={valorDestino}
            disabled={cargando}
            ariaInvalid={!!errores.destino}
            ariaDescribedBy={
              errores.destino ? `${id}-destino-error` : undefined
            }
            onChange={(v) => {
              const { ciudadId, terminalId } = decodificarSeleccionUbicacion(v);
              onCambiar({
                ...valores,
                destino: ciudadId,
                destinoTerminal: terminalId,
              });
            }}
            opciones={opcionesDestino}
            placeholder={
              cargando
                ? textoCarga
                : opcionesDestino.length === 0
                  ? esIntra
                    ? "Sin puntos activos en esta provincia"
                    : "Sin destinos compatibles para este origen"
                  : esIntra
                    ? "Terminal o parada de bajada (opcional)"
                    : "Terminal o ciudad de destino (ej. Guayaquil)"
            }
            className={`${control} pr-3 ${errores.destino ? "border-red-500" : "border-slate-300"}`}
          />
        </Campo>

        <Campo
          id={`${id}-fecha`}
          etiqueta="Fecha (opcional)"
          icono="calendario"
          error={errores.fecha}
          sinFlecha
        >
          <input
            id={`${id}-fecha`}
            type="date"
            min={hoy}
            value={valores.fecha}
            aria-invalid={!!errores.fecha}
            aria-describedby={errores.fecha ? `${id}-fecha-error` : undefined}
            onChange={(e) => cambiar("fecha", e.target.value)}
            className={`${control} pr-3 ${errores.fecha ? "border-red-500" : "border-slate-300"}`}
          />
        </Campo>

        <Campo
          id={`${id}-cantidad`}
          etiqueta="Pasajeros (opcional)"
          icono="persona"
          error={errores.cantidad}
        >
          <select
            id={`${id}-cantidad`}
            value={valores.cantidad}
            aria-invalid={!!errores.cantidad}
            aria-describedby={
              errores.cantidad ? `${id}-cantidad-error` : undefined
            }
            onChange={(e) => cambiar("cantidad", e.target.value)}
            className={`${control} ${errores.cantidad ? "border-red-500" : "border-slate-300"}`}
          >
            <option value="">Cualquier cantidad</option>
            {Array.from({ length: LIMITE_PASAJEROS }, (_, i) => i + 1).map(
              (n) => (
                <option key={n} value={String(n)}>
                  {n} {n === 1 ? "pasajero" : "pasajeros"}
                </option>
              ),
            )}
          </select>
        </Campo>

        <button
          type="submit"
          disabled={cargando}
          className="inline-flex h-12 items-center justify-center gap-2 rounded-md bg-red-600 px-6 text-base font-semibold text-white transition hover:bg-red-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:bg-red-300 lg:mt-6"
        >
          <Icono nombre="lupa" /> {hayAlgunFiltro ? "Buscar viajes" : "Explorar viajes"}
        </button>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <p>
          {esIntra && bloqueModalidad && bloqueModalidad.ubicaciones.length === 0
            ? valores.provincia
              ? `Aún no hay recorridos intraprovinciales publicados con paradas registradas en ${valores.provincia}.`
              : "Todavía no hay rutas intraprovinciales activas publicadas; puedes explorar o cambiar a Interprovincial."
            : "Todos los filtros son opcionales: presiona «Explorar viajes» para ver todas las salidas vigentes y sus rutas."}
        </p>
        {hayAlgunFiltro && (
          <button
            type="button"
            onClick={() => {
              if (onLimpiar) onLimpiar();
              else onCambiar({ ...FORMULARIO_VACIO, ...(esIntra ? { modalidad: "INTRAPROVINCIAL" } : {}) });
            }}
            className="font-semibold text-blue-700 underline underline-offset-2 hover:text-blue-900"
          >
            Limpiar filtros
          </button>
        )}
      </div>

      {estadoCiudades === "error" && (
        <p
          role="alert"
          className="mt-3 flex flex-wrap items-center gap-2 text-sm text-red-700"
        >
          <Icono nombre="alerta" className="h-4 w-4" /> No pudimos cargar el catálogo de terminales y rutas.
          <button
            type="button"
            onClick={onReintentar}
            className="font-semibold underline focus-visible:outline-2 focus-visible:outline-blue-600"
          >
            Reintentar
          </button>
        </p>
      )}
      {aviso}
    </form>
  );
}

function Campo({
  id,
  etiqueta,
  icono,
  error,
  sinFlecha,
  children,
}: {
  id: string;
  etiqueta: string;
  icono: NombreIcono;
  error?: string;
  sinFlecha?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <label
        htmlFor={id}
        className="mb-1 flex items-center gap-1.5 text-sm font-semibold text-slate-800"
      >
        <Icono nombre={icono} className="h-4 w-4 text-red-600" />
        {etiqueta}
      </label>
      <div className="relative">
        {children}
        {!sinFlecha && (
          <Icono
            nombre="chevronAbajo"
            className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-slate-400"
          />
        )}
      </div>
      {error && (
        <p id={`${id}-error`} className="mt-1 text-xs font-medium text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}
