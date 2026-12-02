import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import type {
  CatalogoBusquedaPublica,
  ModalidadViaje,
} from "../../types/compra/catalogo";
import type {
  RutaActivaResultado,
  ViajeResultado,
} from "../../types/compra/viajes";
import { obtenerCatalogoBusqueda } from "../../features/compra/catalogoApi";
import {
  criteriosAUrl,
  criteriosInmediatosDesdeFormulario,
  FORMULARIO_VACIO,
  formularioDesdeUrl,
  validarBusqueda,
} from "../../features/compra/busqueda";
import type {
  CriteriosBusqueda,
  ErroresBusqueda,
  FormularioBusqueda,
} from "../../features/compra/busqueda";
import {
  FILTROS_VACIOS,
  ORDENES,
  aplicarFiltrosEnUrl,
  filtrosDesdeUrl,
  hayFiltrosActivos,
  validarFiltros,
} from "../../features/compra/filtrosViajes";
import type {
  FiltrosViajes,
  OrdenViajes,
} from "../../features/compra/filtrosViajes";
import {
  buscarRutasActivas,
  buscarViajes,
  obtenerDetalleViaje,
  obtenerOpcionesFiltro,
  verificarViaje,
} from "../../features/compra/viajesApi";
import { formatearCentavos } from "../../features/compra/dinero";
import {
  formatearHora,
  hoyEnEcuador,
} from "../../features/compra/fechas";
import { mensajeDeError } from "../../features/compra/errores";
import BookingProgress from "../../components/pagos/BookingProgress";
import { TripCard } from "../../components/compra/TripCard";
import { TripSearch, type EstadoCarga } from "../../components/compra/TripSearch";
import { FiltrosViajesPanel } from "../../components/compra/FiltrosViajesPanel";
import type { OpcionesFiltro } from "../../components/compra/FiltrosViajesPanel";
import { Icono } from "../../components/compra/Icono";

type Lista =
  | { estado: "cargando" }
  | { estado: "error"; mensaje: string }
  | {
      estado: "listo";
      viajes: ViajeResultado[];
      rutasSinSalidas: RutaActivaResultado[];
      totalRutasActivas: number;
      cargandoRutas: boolean;
      cursor: string | null;
      ventanaFecha?: "EXACTA" | "HOY" | "PROXIMOS";
      cargandoMas: boolean;
      errorMas: string | null;
    };

const SIN_OPCIONES: OpcionesFiltro = {
  cooperativas: [],
  chasis: [],
  carrocerias: [],
};

/** Vista 2: exploración abierta y búsqueda avanzada con distinción explícita entre viajes disponibles y rutas activas sin salidas. */
export function ResultadosPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const clave = params.toString();

  const formulario = useMemo(
    () => formularioDesdeUrl(new URLSearchParams(clave)),
    [clave],
  );
  const filtros = useMemo(
    () => filtrosDesdeUrl(new URLSearchParams(clave)),
    [clave],
  );
  const errorFiltros = validarFiltros(filtros);

  const [borrador, setBorrador] = useState<FormularioBusqueda>(formulario);
  const [erroresForm, setErroresForm] = useState<ErroresBusqueda>({});
  useEffect(() => {
    setBorrador(formulario);
    setErroresForm({});
  }, [formulario]);

  const [catalogoBusqueda, setCatalogoBusqueda] = useState<CatalogoBusquedaPublica | null>(null);
  const [estadoCatalogo, setEstadoCatalogo] = useState<EstadoCarga>("cargando");
  const [opciones, setOpciones] = useState<OpcionesFiltro>(SIN_OPCIONES);
  const [lista, setLista] = useState<Lista>({ estado: "cargando" });
  const [aviso, setAviso] = useState<string | null>(null);
  const [seleccionando, setSeleccionando] = useState<string | null>(null);
  const [panelMovil, setPanelMovil] = useState<"filtros" | "orden" | null>(null);
  const [recarga, setRecarga] = useState(0);
  const peticion = useRef(0);

  const esIntra = formulario.modalidad === "INTRAPROVINCIAL";

  const cargarCatalogo = useCallback(() => {
    setEstadoCatalogo("cargando");
    obtenerCatalogoBusqueda()
      .then((c) => {
        setCatalogoBusqueda(c);
        setEstadoCatalogo("listo");
      })
      .catch(() => setEstadoCatalogo("error"));
  }, []);

  useEffect(() => {
    cargarCatalogo();
    obtenerOpcionesFiltro()
      .then(setOpciones)
      .catch(() => setOpciones(SIN_OPCIONES));
  }, [cargarCatalogo]);

  const hoy = hoyEnEcuador();
  const manana = useMemo(() => {
    const t = Date.parse(`${hoy}T12:00:00Z`) + 86_400_000;
    return new Date(t).toISOString().slice(0, 10);
  }, [hoy]);

  const idsCiudades = useMemo(() => {
    if (!catalogoBusqueda) return null;
    const bloque = esIntra
      ? catalogoBusqueda.intraprovincial
      : catalogoBusqueda.interprovincial;
    return new Set(bloque.ubicaciones.map((u) => u.ciudad_id));
  }, [catalogoBusqueda, esIntra]);

  const validacion = useMemo(
    () => (idsCiudades ? validarBusqueda(formulario, idsCiudades, hoy) : null),
    [idsCiudades, formulario, hoy],
  );
  const criteriosInmediatos = useMemo(
    () => criteriosInmediatosDesdeFormulario(formulario, hoy),
    [formulario, hoy],
  );
  const criterios = validacion ? validacion.criterios : criteriosInmediatos;
  const criteriosClave = criterios
    ? `${criterios.modalidad ?? "INTERPROVINCIAL"}:${criterios.provincia ?? ""}:${criterios.origen}:${criterios.origenTerminal ?? ""}:${criterios.destino}:${criterios.destinoTerminal ?? ""}:${criterios.fecha}:${criterios.cantidad ?? ""}`
    : "";

  const opcionesModalidad = useMemo<OpcionesFiltro>(() => {
    if (!catalogoBusqueda) return opciones;
    const coopsMod = esIntra
      ? catalogoBusqueda.intraprovincial.cooperativas
      : catalogoBusqueda.interprovincial.cooperativas;
    return {
      ...opciones,
      cooperativas: coopsMod.map((c) => ({ id: c.id, nombre: c.nombre })),
    };
  }, [catalogoBusqueda, opciones, esIntra]);

  useEffect(() => {
    if (!criterios || errorFiltros) return;
    const n = ++peticion.current;
    let rutasListas: RutaActivaResultado[] | null = null;
    setLista({ estado: "cargando" });

    buscarViajes(criterios, filtros, null)
      .then((respViajes) => {
        if (n !== peticion.current) return;
        const rutas = rutasListas ?? [];
        setLista({
          estado: "listo",
          viajes: respViajes.data,
          rutasSinSalidas:
            rutasListas === null
              ? []
              : respViajes.data.length === 0
                ? rutas
                : rutas.filter((r) => r.viajes_proximos === 0),
          totalRutasActivas: rutas.length,
          cargandoRutas: rutasListas === null,
          cursor: respViajes.next_cursor,
          ventanaFecha: respViajes.ventana_fecha,
          cargandoMas: false,
          errorMas: null,
        });
      })
      .catch((e) => {
        if (n === peticion.current)
          setLista({ estado: "error", mensaje: mensajeDeError(e) });
      });

    buscarRutasActivas(criterios, filtros)
      .catch(() => ({ data: [] as RutaActivaResultado[] }))
      .then((respRutas) => {
        if (n !== peticion.current) return;
        const rutas = respRutas.data ?? [];
        rutasListas = rutas;
        setLista((actual) => {
          if (actual.estado !== "listo") return actual;
          const rutasSinSalidas =
            actual.viajes.length === 0
              ? rutas
              : rutas.filter((r) => r.viajes_proximos === 0);
          return {
            ...actual,
            rutasSinSalidas,
            totalRutasActivas: rutas.length,
            cargandoRutas: false,
          };
        });
      });
    // criteriosClave estable para evitar dobles peticiones al hidratar el catálogo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [criteriosClave, filtros, errorFiltros, recarga]);

  const cargarMas = () => {
    if (
      lista.estado !== "listo" ||
      !lista.cursor ||
      !criterios ||
      lista.cargandoMas
    )
      return;
    const n = peticion.current;
    setLista({ ...lista, cargandoMas: true, errorMas: null });
    buscarViajes(criterios, filtros, lista.cursor)
      .then((r) => {
        if (n !== peticion.current) return;
        setLista((actual) =>
          actual.estado === "listo"
            ? {
                ...actual,
                viajes: [...actual.viajes, ...r.data],
                cursor: r.next_cursor,
                cargandoMas: false,
              }
            : actual,
        );
      })
      .catch((e) => {
        if (n !== peticion.current) return;
        setLista((actual) =>
          actual.estado === "listo"
            ? { ...actual, cargandoMas: false, errorMas: mensajeDeError(e) }
            : actual,
        );
      });
  };

  const cambiarFiltros = useCallback(
    (nuevos: FiltrosViajes) => {
      setAviso(null);
      setParams((actuales) => aplicarFiltrosEnUrl(actuales, nuevos), {
        replace: true,
      });
    },
    [setParams],
  );

  const aplicarFormularioAUrl = useCallback(
    (formTarget: FormularioBusqueda, limpiarLaterales = false) => {
      const mod: ModalidadViaje =
        formTarget.modalidad === "INTRAPROVINCIAL"
          ? "INTRAPROVINCIAL"
          : "INTERPROVINCIAL";
      const ids = catalogoBusqueda
        ? new Set(
            (mod === "INTRAPROVINCIAL"
              ? catalogoBusqueda.intraprovincial.ubicaciones
              : catalogoBusqueda.interprovincial.ubicaciones
            ).map((u) => u.ciudad_id),
          )
        : new Set(
            [formTarget.origen, formTarget.destino].filter(Boolean),
          );
      const res = validarBusqueda(formTarget, ids, hoyEnEcuador());
      setErroresForm(res.errores);
      if (!res.criterios) return;
      setAviso(null);
      const base = criteriosAUrl(res.criterios);
      const siguientes = limpiarLaterales ? base : aplicarFiltrosEnUrl(base, filtros);
      setParams(siguientes, { replace: true });
    },
    [catalogoBusqueda, filtros, setParams],
  );

  const manejarCambioBorrador = (siguiente: FormularioBusqueda) => {
    setBorrador(siguiente);
    setErroresForm({});
    const cambioModalidad =
      (siguiente.modalidad ?? "INTERPROVINCIAL") !==
      (borrador.modalidad ?? "INTERPROVINCIAL");
    const cambioProvincia = (siguiente.provincia ?? "") !== (borrador.provincia ?? "");
    if (cambioModalidad || cambioProvincia) {
      // Limpia inmediatamente resultados y filtros laterales incompatibles al cambiar de modalidad o provincia.
      peticion.current += 1;
      setLista({ estado: "cargando" });
      aplicarFormularioAUrl(siguiente, true);
    }
  };

  const limpiarTodo = useCallback(() => {
    const limpio: FormularioBusqueda = {
      ...FORMULARIO_VACIO,
      ...(esIntra ? { modalidad: "INTRAPROVINCIAL" as const } : {}),
    };
    setBorrador(limpio);
    setErroresForm({});
    aplicarFormularioAUrl(limpio, true);
  }, [esIntra, aplicarFormularioAUrl]);

  const limpiarLaterales = () => cambiarFiltros(FILTROS_VACIOS);

  const seleccionar = async (viaje: ViajeResultado) => {
    if (!criterios || seleccionando) return;
    setSeleccionando(viaje.viaje_id);
    setAviso(null);
    const requerido = criterios.cantidad ?? 1;
    try {
      const actual = await verificarViaje(viaje, criterios.fecha, filtros.clase);
      if (actual.plazas_disponibles < requerido) {
        setAviso(
          criterios.cantidad !== null
            ? `El viaje de las ${formatearHora(viaje.salida)} ya no tiene asientos suficientes para ${criterios.cantidad} ${criterios.cantidad === 1 ? "pasajero" : "pasajeros"}. Actualizamos la lista.`
            : `El viaje de las ${formatearHora(viaje.salida)} ya no tiene asientos disponibles. Actualizamos la lista.`,
        );
        setRecarga((r) => r + 1);
        return;
      }
      if (actual.tarifa_desde_centavos !== viaje.tarifa_desde_centavos) {
        setAviso(
          `El precio del viaje de las ${formatearHora(viaje.salida)} cambió a ${formatearCentavos(actual.tarifa_desde_centavos)} por pasajero. Actualizamos la lista; revisa antes de continuar.`,
        );
        setRecarga((r) => r + 1);
        return;
      }
      const destino = new URLSearchParams({
        viaje_id: viaje.viaje_id,
        origen_orden: String(viaje.origen_orden),
        destino_orden: String(viaje.destino_orden),
        plano_id: viaje.bus.plano_id,
      });
      // Solo envía cantidad si el usuario la eligió explícitamente; no se asume un número de pasajeros.
      if (criterios.cantidad !== null) {
        destino.set("cantidad", String(criterios.cantidad));
      }
      navigate(`/asientos?${destino}`);
    } catch (e) {
      setAviso(mensajeDeError(e));
      setRecarga((r) => r + 1);
    } finally {
      setSeleccionando(null);
    }
  };

  const selectorOrden = (idControl: string) => (
    <div className="flex items-center gap-2">
      <label
        htmlFor={idControl}
        className="text-sm whitespace-nowrap text-slate-700"
      >
        Ordenar por:
      </label>
      <select
        id={idControl}
        value={filtros.orden}
        onChange={(e) =>
          cambiarFiltros({ ...filtros, orden: e.target.value as OrdenViajes })
        }
        className="h-10 min-w-0 rounded-md border border-slate-300 bg-white px-2 text-sm focus-visible:border-blue-600 focus-visible:ring-2 focus-visible:ring-blue-200 focus-visible:outline-none"
      >
        {ORDENES.map((o) => (
          <option key={o.valor} value={o.valor}>
            {o.nombre}
          </option>
        ))}
      </select>
    </div>
  );

  const fechaSeleccionada = formulario.fecha;
  const hayFiltrosDeBusqueda = Boolean(
    formulario.provincia ||
      formulario.origen ||
      formulario.destino ||
      formulario.origenTerminal ||
      formulario.destinoTerminal ||
      formulario.fecha ||
      formulario.cantidad,
  );

  return (
    <div className="mx-auto w-full max-w-[1440px] px-3 sm:w-[calc(100%-36px)] sm:px-0">
      <div className="rounded-lg bg-white p-3 sm:p-5">
        <BookingProgress pasoActual={2} />

        <div className="mt-4">
          <TripSearch
            compacto
            catalogoBusqueda={catalogoBusqueda}
            estadoCiudades={estadoCatalogo}
            onReintentar={cargarCatalogo}
            valores={borrador}
            onCambiar={manejarCambioBorrador}
            onLimpiar={limpiarTodo}
            errores={erroresForm}
            onBuscar={() => aplicarFormularioAUrl(borrador, false)}
            hoy={hoy}
          />
        </div>

        <div className="mt-4 grid gap-4 lg:grid-cols-[250px_1fr] xl:grid-cols-[250px_1fr_220px]">
          <aside className="space-y-4" aria-label="Filtros adicionales">
            <div className="grid grid-cols-2 gap-2 lg:hidden">
              <button
                type="button"
                aria-expanded={panelMovil === "filtros"}
                aria-controls="panel-filtros"
                onClick={() =>
                  setPanelMovil(panelMovil === "filtros" ? null : "filtros")
                }
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-slate-300 bg-white text-sm font-semibold focus-visible:outline-2 focus-visible:outline-blue-600"
              >
                <Icono nombre="filtros" className="h-4 w-4" /> Filtros
                {hayFiltrosActivos(filtros) ? " •" : ""}
              </button>
              <button
                type="button"
                aria-expanded={panelMovil === "orden"}
                aria-controls="panel-orden"
                onClick={() =>
                  setPanelMovil(panelMovil === "orden" ? null : "orden")
                }
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-slate-300 bg-white text-sm font-semibold focus-visible:outline-2 focus-visible:outline-blue-600"
              >
                <Icono nombre="ordenar" className="h-4 w-4" /> Ordenar
              </button>
            </div>
            <div
              id="panel-orden"
              className={`${panelMovil === "orden" ? "block" : "hidden"} rounded-lg border border-indigo-100 p-3 lg:hidden`}
            >
              {selectorOrden("orden-movil")}
            </div>
            <div
              id="panel-filtros"
              className={`${panelMovil === "filtros" ? "block" : "hidden"} lg:block`}
            >
              <FiltrosViajesPanel
                filtros={filtros}
                opciones={opcionesModalidad}
                error={errorFiltros}
                onCambiar={cambiarFiltros}
                onLimpiar={limpiarLaterales}
              />
            </div>
          </aside>

          <section aria-labelledby="titulo-viajes" className="min-w-0">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h1
                  id="titulo-viajes"
                  className="text-2xl font-bold text-[#08035b]"
                >
                  {esIntra ? "Viajes intraprovinciales" : "Viajes interprovinciales"}
                </h1>
                <p className="text-sm text-slate-600">
                  {esIntra
                    ? formulario.provincia
                      ? `Recorridos dentro de ${formulario.provincia}.`
                      : "Recorridos locales dentro de la misma provincia."
                    : "Conexiones entre distintas provincias ordenadas por salida más próxima."}
                </p>
              </div>
              <div className="hidden lg:block">
                {selectorOrden("orden-escritorio")}
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="Fecha rápida">
              <span className="text-xs font-semibold text-slate-600">Salida:</span>
              {[
                ["", "Todas las próximas"],
                [hoy, "Hoy"],
                [manana, "Mañana"],
              ].map(([valorFecha, etiquetaFecha]) => {
                const activa = fechaSeleccionada === valorFecha;
                return (
                  <button
                    key={etiquetaFecha}
                    type="button"
                    onClick={() =>
                      aplicarFormularioAUrl({ ...borrador, fecha: valorFecha }, false)
                    }
                    className={`min-h-8 rounded-full px-3 text-xs font-semibold transition ${
                      activa
                        ? "bg-green-700 text-white"
                        : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    {etiquetaFecha}
                  </button>
                );
              })}
            </div>

            <div aria-live="polite" className="mt-3">
              {aviso && (
                <p
                  role="alert"
                  className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
                >
                  <Icono nombre="alerta" className="mt-0.5 h-4 w-4" /> {aviso}
                </p>
              )}
            </div>

            <div className="mt-3 space-y-4">
              {!criterios ? (
                <Estado
                  icono="alerta"
                  titulo="La búsqueda tiene parámetros inválidos."
                >
                  {validacion && (
                    <ul className="mt-1 list-disc pl-5 text-sm text-slate-700">
                      {Object.values(validacion.errores).map((m) => (
                        <li key={m}>{m}</li>
                      ))}
                    </ul>
                  )}
                  <button
                    type="button"
                    onClick={limpiarTodo}
                    className={`${botonSecundario} mt-3`}
                  >
                    Limpiar búsqueda y explorar viajes
                  </button>
                </Estado>
              ) : errorFiltros ? (
                <Estado icono="alerta" titulo={errorFiltros}>
                  <p className="text-sm text-slate-700">
                    Ajusta el rango de precio o limpia los filtros para ver los viajes.
                  </p>
                </Estado>
              ) : lista.estado === "cargando" ? (
                <p
                  role="status"
                  className="rounded-lg border border-indigo-100 p-6 text-center text-slate-600"
                >
                  Consultando viajes disponibles y rutas activas…
                </p>
              ) : lista.estado === "error" ? (
                <Estado icono="alerta" titulo={lista.mensaje}>
                  <button
                    type="button"
                    onClick={() => setRecarga((r) => r + 1)}
                    className={botonSecundario}
                  >
                    Reintentar
                  </button>
                </Estado>
              ) : (
                <>
                  {lista.viajes.length === 0 ? (
                    lista.cargandoRutas ? (
                      <Estado icono="lupa" titulo="Consultando salidas y rutas activas…">
                        <p className="text-sm text-slate-600">
                          Estamos verificando si existen rutas programadas para esta selección.
                        </p>
                      </Estado>
                    ) : (
                      <Estado
                        icono="lupa"
                        titulo={
                          lista.rutasSinSalidas.length > 0
                            ? "No hay salidas disponibles en este momento para estos filtros."
                            : "No hay viajes ni rutas activas que coincidan con esta búsqueda."
                        }
                      >
                        <p className="text-sm text-slate-700">
                          {lista.rutasSinSalidas.length > 0
                            ? "Abajo puedes consultar las rutas activas registradas que aún no tienen viajes programados."
                            : "Prueba quitando filtros, eligiendo otra fecha o explorando la otra modalidad."}
                        </p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          {(hayFiltrosActivos(filtros) || hayFiltrosDeBusqueda) && (
                            <button
                              type="button"
                              onClick={limpiarTodo}
                              className={botonSecundario}
                            >
                              Limpiar todos los filtros
                            </button>
                          )}
                        </div>
                      </Estado>
                    )
                  ) : (
                    <>
                      <p className="text-sm text-slate-600" role="status">
                        Mostrando {lista.viajes.length}{" "}
                        {lista.viajes.length === 1 ? "viaje disponible" : "viajes disponibles"}
                        {lista.cursor ? " (hay más resultados)" : ""}.
                      </p>
                      <ul className="space-y-3">
                        {lista.viajes.map((v) => (
                          <li key={`${v.viaje_id}-${v.origen_orden}-${v.destino_orden}`}>
                            <TripCard
                              viaje={v}
                              seleccionando={seleccionando === v.viaje_id}
                              deshabilitado={seleccionando !== null}
                              onSeleccionar={() => void seleccionar(v)}
                              cargarDetalle={() =>
                                obtenerDetalleViaje(
                                  v.viaje_id,
                                  (criterios as CriteriosBusqueda).fecha,
                                  v.origen_orden,
                                  v.destino_orden,
                                  filtros.clase,
                                )
                              }
                            />
                          </li>
                        ))}
                      </ul>
                      {lista.errorMas && (
                        <p role="alert" className="text-sm text-red-700">
                          {lista.errorMas}
                        </p>
                      )}
                      {lista.cursor && (
                        <div className="text-center">
                          <button
                            type="button"
                            onClick={cargarMas}
                            disabled={lista.cargandoMas}
                            aria-busy={lista.cargandoMas}
                            className={botonSecundario}
                          >
                            {lista.cargandoMas ? "Cargando…" : "Ver más viajes"}
                          </button>
                        </div>
                      )}
                    </>
                  )}

                  {lista.rutasSinSalidas.length > 0 && (
                    <section
                      aria-labelledby="titulo-rutas-sin-salidas"
                      className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3 sm:p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h2
                            id="titulo-rutas-sin-salidas"
                            className="text-base font-bold text-[#08035b]"
                          >
                            Rutas activas sin salidas próximas
                          </h2>
                          <p className="text-xs text-slate-600">
                            Estas rutas operan este recorrido, pero actualmente no tienen un viaje programado para reservar.
                          </p>
                        </div>
                      </div>
                      <ul className="space-y-2.5">
                        {lista.rutasSinSalidas.map((ruta) => (
                          <li
                            key={ruta.frecuencia_id}
                            className="rounded-md border border-slate-200 bg-white p-3"
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div>
                                <p className="text-xs font-semibold text-blue-800">
                                  {ruta.cooperativa} · {ruta.codigo} · Horario referencial {ruta.hora_salida}
                                </p>
                                <h3 className="text-base font-bold text-[#08035b]">
                                  {ruta.origen.ciudad} ({ruta.origen.terminal}) → {ruta.destino.ciudad} ({ruta.destino.terminal})
                                </h3>
                              </div>
                              <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-900">
                                Sin salidas próximas · No reservable
                              </span>
                            </div>
                            <p className="mt-2 text-xs text-slate-600">
                              <strong className="font-semibold text-slate-700">Recorrido:</strong>{" "}
                              {ruta.paradas
                                .map((p) => `${p.ciudad} (${p.terminal})`)
                                .join(" → ")}
                            </p>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}
                </>
              )}
            </div>
          </section>

          <aside
            aria-label="Ventajas y ayuda"
            className="space-y-4 lg:col-span-2 xl:col-span-1"
          >
            <section className="rounded-lg border border-indigo-100 bg-white p-4">
              <h2 className="font-bold text-[#08035b]">
                ¿Por qué viajar con Gran Continental?
              </h2>
              <ul className="mt-3 space-y-2 text-sm text-slate-700">
                {[
                  "Viajes seguros y cómodos",
                  "Buses modernos",
                  "Atención de calidad",
                  "Cobertura en todo el país",
                ].map((t) => (
                  <li key={t} className="flex items-center gap-2">
                    <Icono
                      nombre="checkCirculo"
                      className="h-4 w-4 text-green-700"
                    />{" "}
                    {t}
                  </li>
                ))}
              </ul>
            </section>
            <div className="relative hidden min-h-80 overflow-hidden rounded-lg bg-blue-900 p-4 text-center font-bold text-white xl:block">
              <img src="/images/compra/bus-dos-pisos.webp" alt="" className="absolute inset-0 h-full w-full object-cover opacity-60"/>
              <div className="absolute inset-0 bg-linear-to-b from-blue-950/60 via-blue-900/10 to-blue-950/50"/>
              <p className="relative text-lg leading-snug">
                VIAJA SEGURO
                <br />
                VIAJA CÓMODO
                <br />
                VIAJA CON GRAN CONTINENTAL
              </p>
              <p className="relative mt-3 font-serif text-sm font-normal italic">
                El camino merece grandeza
              </p>
            </div>
            <section className="rounded-lg border border-indigo-100 bg-white p-4 text-center">
              <h2 className="flex items-center justify-center gap-2 font-semibold text-[#08035b]">
                <Icono nombre="soporte" className="h-5 w-5" /> ¿Necesitas ayuda?
              </h2>
              <p className="text-sm text-slate-600">
                Contáctanos por correo o envíanos un mensaje.
              </p>
              <Link
                to="/#contacto"
                className={`${botonSecundario} mt-3 border-blue-700 text-blue-800`}
              >
                <Icono nombre="correo" className="h-4 w-4" /> Contáctanos <Icono nombre="flechaDerecha" className="h-4 w-4" />
              </Link>
            </section>
          </aside>
        </div>
      </div>
    </div>
  );
}

const botonSecundario =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-wait disabled:opacity-60";

function Estado({
  icono,
  titulo,
  children,
}: {
  icono: "alerta" | "lupa";
  titulo: string;
  children?: ReactNode;
}) {
  return (
    <div className="rounded-lg border border-indigo-100 bg-slate-50 p-5">
      <p className="flex items-center gap-2 font-semibold text-[#08035b]">
        <Icono nombre={icono} className="h-5 w-5 text-red-600" /> {titulo}
      </p>
      <div className="mt-2">{children}</div>
    </div>
  );
}
