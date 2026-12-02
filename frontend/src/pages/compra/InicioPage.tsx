import { FOTOS_INICIO } from "../../features/compra/fotos";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import type {
  CatalogoBusquedaPublica,
  DestinoDestacado,
} from "../../types/compra/catalogo";
import {
  obtenerCatalogoBusqueda,
  obtenerDestinosDestacados,
} from "../../features/compra/catalogoApi";
import {
  criteriosAUrl,
  formularioDesdeUrl,
  validarBusqueda,
} from "../../features/compra/busqueda";
import type {
  ErroresBusqueda,
  FormularioBusqueda,
} from "../../features/compra/busqueda";
import { hoyEnEcuador } from "../../features/compra/fechas";
import { TripSearch } from "../../components/compra/TripSearch";
import type { EstadoCarga } from "../../components/compra/TripSearch";
import { Icono } from "../../components/compra/Icono";
import type { NombreIcono } from "../../components/compra/Icono";
import { ServiciosSeccion } from "../../components/compra/inicio/ServiciosSeccion";
import type { ClaseServicio } from "../../components/compra/inicio/ServiciosSeccion";
import { DestinosSeccion } from "../../components/compra/inicio/DestinosSeccion";
import { SobreNosotrosSeccion } from "../../components/compra/inicio/SobreNosotrosSeccion";
import { ContactoSeccion } from "../../components/compra/inicio/ContactoSeccion";

const ventajas: [NombreIcono, string, string][] = [
  ["montana", "Rutas nacionales", "a todo el Ecuador"],
  ["asiento", "Asientos cómodos", "y espaciosos"],
  ["escudo", "Viajes seguros", "y confiables"],
  ["soporte", "Soporte 24/7", "a nuestros pasajeros"],
];

/** Vistas 1 y 1.1: inicio, búsqueda, servicios, destinos, sobre nosotros y contacto. */
export function InicioPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const formRef = useRef<HTMLFormElement>(null);

  const [catalogoBusqueda, setCatalogoBusqueda] = useState<CatalogoBusquedaPublica | null>(null);
  const [estadoCiudades, setEstadoCiudades] = useState<EstadoCarga>("cargando");
  const [destinos, setDestinos] = useState<DestinoDestacado[]>([]);
  const [cargandoDestinos, setCargandoDestinos] = useState(true);
  // "Editar" en la vista 2 vuelve aquí con los criterios en la URL.
  const [valores, setValores] = useState<FormularioBusqueda>(() =>
    formularioDesdeUrl(params),
  );
  const [errores, setErrores] = useState<ErroresBusqueda>({});
  const [clase, setClase] = useState<{
    codigo: ClaseServicio;
    nombre: string;
  } | null>(null);
  const hoy = hoyEnEcuador();

  const cargarCiudades = useCallback(() => {
    setEstadoCiudades("cargando");
    obtenerCatalogoBusqueda()
      .then((cat) => {
        setCatalogoBusqueda(cat);
        setEstadoCiudades("listo");
      })
      .catch(() => setEstadoCiudades("error"));
  }, []);

  useEffect(() => {
    cargarCiudades();
    obtenerDestinosDestacados()
      .then(setDestinos)
      .catch(() => setDestinos([]))
      .finally(() => setCargandoDestinos(false));
  }, [cargarCiudades]);

  // Al entrar con /#contacto desde otra página, el ancla aún no existía cuando el navegador intentó desplazarse.
  useEffect(() => {
    if (!location.hash) return;
    document
      .getElementById(decodeURIComponent(location.hash.slice(1)))
      ?.scrollIntoView({ block: "start" });
  }, [location.hash]);

  const idsCiudades = useMemo(
    () => new Set((catalogoBusqueda?.interprovincial.ubicaciones ?? []).map((u) => u.ciudad_id)),
    [catalogoBusqueda],
  );
  const idsCiudadesIntra = useMemo(
    () => new Set((catalogoBusqueda?.intraprovincial.ubicaciones ?? []).map((u) => u.ciudad_id)),
    [catalogoBusqueda],
  );

  const cambiar = (nuevos: FormularioBusqueda) => {
    setValores(nuevos);
    setErrores((actuales) => {
      const siguiente = { ...actuales };
      for (const campo of Object.keys(nuevos) as (keyof FormularioBusqueda)[]) {
        if (nuevos[campo] !== valores[campo]) delete siguiente[campo];
      }
      return siguiente;
    });
  };

  const buscar = () => {
    const validas =
      valores.modalidad === "INTRAPROVINCIAL" ? idsCiudadesIntra : idsCiudades;
    const { criterios, errores: encontrados } = validarBusqueda(
      valores,
      validas,
      hoyEnEcuador(),
    );
    setErrores(encontrados);
    if (!criterios) return;
    navigate(
      `/viajes?${criteriosAUrl(criterios, { clase: clase?.codigo ?? "" })}`,
    );
  };

  const llevarAlFormulario = () => {
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    formRef.current
      ?.querySelector<HTMLInputElement>("input")
      ?.focus({ preventScroll: true });
  };

  const elegirDestino = (nombre: string) => {
    const u = (catalogoBusqueda?.interprovincial.ubicaciones ?? []).find(
      (item) =>
        item.permite_desembarque &&
        item.ciudad.trim().localeCompare(nombre, "es", { sensitivity: "base" }) === 0,
    );
    if (u) {
      cambiar({
        ...valores,
        modalidad: undefined,
        provincia: "",
        destino: u.ciudad_id,
        destinoTerminal: "",
        origen: valores.origen === u.ciudad_id ? "" : valores.origen,
        origenTerminal: valores.origen === u.ciudad_id ? "" : valores.origenTerminal,
      });
    }
    llevarAlFormulario();
  };

  const elegirServicio = (codigo: ClaseServicio, nombre: string) => {
    setClase({ codigo, nombre });
    llevarAlFormulario();
  };

  return (
    <div className="mx-auto w-full max-w-[1440px] px-3 sm:w-[calc(100%-36px)] sm:px-0">
      <section
        aria-labelledby="inicio-titulo"
        style={{ backgroundImage: `url("${FOTOS_INICIO.portada}")` }}
        className="relative overflow-hidden rounded-lg bg-slate-900 bg-[length:auto_440px] bg-[position:78%_0] bg-no-repeat sm:bg-cover sm:bg-[position:75%_center]"
      >
        <div
          className="absolute inset-0 bg-linear-to-r from-slate-950/85 via-slate-900/55 to-slate-900/10"
          aria-hidden="true"
        />
        <div className="relative px-4 pt-10 pb-4 sm:px-8 sm:pt-16">
          <h1
            id="inicio-titulo"
            className="max-w-xl text-3xl leading-tight font-bold text-white sm:text-5xl"
          >
            Viaja por todo Ecuador con{" "}
            <span className="text-green-400">Gran Continental</span>
          </h1>
          <p className="mt-3 font-serif text-xl text-white italic sm:text-3xl">
            El camino merece grandeza.
          </p>
          <ul className="mt-8 hidden gap-2 sm:mt-14 sm:grid sm:grid-cols-2 lg:grid-cols-4">
            {ventajas.map(([icono, titulo, texto]) => (
              <li
                key={titulo}
                className="flex items-center gap-3 rounded-md bg-slate-900/60 px-3 py-2 text-sm text-white"
              >
                <Icono nombre={icono} className="h-7 w-7" />
                <span>
                  <span className="block">{titulo}</span>
                  <span className="text-slate-200">{texto}</span>
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-4">
            <TripSearch
              ref={formRef}
              catalogoBusqueda={catalogoBusqueda}
              estadoCiudades={estadoCiudades}
              onReintentar={cargarCiudades}
              valores={valores}
              onCambiar={cambiar}
              onCambioModalidad={() => setErrores({})}
              errores={errores}
              onBuscar={buscar}
              hoy={hoy}
              aviso={
                clase && (
                  <p className="mt-3 flex flex-wrap items-center gap-2 text-sm text-slate-700">
                    <span>Servicio preferido:</span>
                    <span className="inline-flex items-center gap-1 rounded-full bg-green-50 px-3 py-1 font-semibold text-green-800">
                      {clase.nombre}
                      <button
                        type="button"
                        onClick={() => setClase(null)}
                        aria-label={`Quitar el servicio ${clase.nombre}`}
                        className="rounded-full p-0.5 hover:bg-green-100 focus-visible:outline-2 focus-visible:outline-blue-600"
                      >
                        <Icono nombre="cerrar" className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  </p>
                )
              }
            />
          </div>
        </div>
      </section>

      <ul className="mt-3 grid grid-cols-4 gap-1.5 sm:hidden" aria-label="Ventajas de viajar con Gran Continental">
        {ventajas.map(([icono, titulo]) => (
          <li
            key={titulo}
            className="flex flex-col items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white/95 px-1.5 py-2.5 text-center shadow-xs"
          >
            <Icono nombre={icono} className="h-5 w-5 text-[#ff0018]" />
            <span className="text-[11px] leading-tight font-semibold text-[#08035b]">
              {titulo}
            </span>
          </li>
        ))}
      </ul>

      <div className="mt-4 rounded-lg bg-white/95 px-4 sm:px-8">
        <ServiciosSeccion onElegir={elegirServicio} />
        <DestinosSeccion
          destinos={destinos}
          cargando={cargandoDestinos}
          onElegir={elegirDestino}
        />
        <SobreNosotrosSeccion />
        <ContactoSeccion />
      </div>
    </div>
  );
}
