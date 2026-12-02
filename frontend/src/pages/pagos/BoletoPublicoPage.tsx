import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { Icono } from "../../components/compra/Icono";
import { accesoPanel } from "../../features/auth/accesoPanel";
import { useAuth } from "../../features/auth/AuthContext";
import {
  diaEnEcuador,
  formatearDuracion,
  formatearFechaLarga,
  formatearHora,
  minutosEntre,
} from "../../features/compra/fechas";

const API_BASE = (
  (import.meta.env.VITE_API_URL as string | undefined) ?? "/api"
).replace(/\/+$/, "");

interface PasajeroPublico {
  nombre: string;
  documentoEnmascarado: string;
  categoria: string;
  asiento: string;
  piso: number;
  clase: string | null;
  estadoAsiento: string;
  abordado: boolean;
  escaneadoAt: string | null;
}

interface BoletoPublico {
  boleto: {
    qrId: string;
    estado: string;
    emitidoAt: string | null;
  };
  compra: {
    codigo: string;
    estado: string;
    totalPagadoCentavos: number;
    cooperativaId: string;
    cooperativa: string;
    marca: {
      colorPrimario: string;
      colorSecundario: string;
      tieneLogo: boolean;
    };
    origen: string;
    destino: string;
    terminalOrigen: string;
    terminalDestino: string;
    salida: string;
    llegada: string;
    unidad: string;
    placa: string;
    servicio: string;
    viajeEstado: string;
  };
  pasajeros: PasajeroPublico[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dinero = (centavos: number) => `$ ${(centavos / 100).toFixed(2)}`;

function rutaAbordaje(roles: readonly string[]): string {
  if (roles.includes("ADMIN_SISTEMA")) return "/panel/abordaje";
  if (roles.includes("COOPERATIVA")) return "/cooperativa/abordaje";
  if (roles.includes("OFICINISTA")) return "/oficina/abordaje";
  return "/abordaje";
}

export default function BoletoPublicoPage() {
  const { qrId = "" } = useParams<{ qrId: string }>();
  const { usuario } = useAuth();
  const [datos, setDatos] = useState<BoletoPublico | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let activo = true;
    const limpio = qrId.trim();
    if (!UUID.test(limpio)) {
      setDatos(null);
      setError("Boleto no encontrado o código QR inválido.");
      setCargando(false);
      return;
    }

    setCargando(true);
    setError("");
    fetch(`${API_BASE}/publico/boletos/${encodeURIComponent(limpio)}`, {
      cache: "no-store",
    })
      .then(async (r) => {
        const body = (await r.json().catch(() => null)) as
          | BoletoPublico
          | { error?: string }
          | null;
        if (!activo) return;
        if (!r.ok || !body || !("compra" in body)) {
          setDatos(null);
          setError(
            body && "error" in body && body.error
              ? body.error
              : "Boleto no encontrado o código QR inválido.",
          );
          return;
        }
        setDatos(body);
      })
      .catch(() => {
        if (!activo) return;
        setDatos(null);
        setError("No se pudo verificar el boleto en este momento.");
      })
      .finally(() => {
        if (activo) setCargando(false);
      });

    return () => {
      activo = false;
    };
  }, [qrId]);

  if (cargando) {
    return (
      <section className="mx-auto my-8 max-w-2xl rounded-xl border border-slate-200 bg-white p-6 text-center text-[#08035b] shadow-sm">
        <p role="status" className="text-base font-medium">
          Verificando boleto electrónico…
        </p>
      </section>
    );
  }

  if (error || !datos) {
    return (
      <section className="mx-auto my-8 max-w-xl rounded-xl border border-red-200 bg-white p-6 text-center text-[#08035b] shadow-sm">
        <span className="mx-auto mb-3 flex size-14 items-center justify-center rounded-full bg-red-50 text-red-600">
          <Icono nombre="alerta" className="size-8" />
        </span>
        <h1 className="text-xl font-bold">No se pudo validar el boleto</h1>
        <p className="mt-2 text-sm text-slate-600">
          {error || "Boleto no encontrado o código QR inválido."}
        </p>
        <Link
          to="/"
          className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-md bg-[#08035b] px-5 py-2 text-sm font-semibold text-white hover:brightness-110"
        >
          <Icono nombre="inicio" className="size-4" />
          Ir al inicio
        </Link>
      </section>
    );
  }

  const { compra, boleto, pasajeros } = datos;
  const colorPrimario = compra.marca?.colorPrimario || "#CB102E";
  const colorSecundario = compra.marca?.colorSecundario || "#00833E";
  const logoSrc = compra.marca?.tieneLogo
    ? `${API_BASE}/publico/cooperativas/${encodeURIComponent(compra.cooperativaId)}/logo`
    : /gran continental/i.test(compra.cooperativa)
      ? "/images/Logo G-C.png"
      : "";

  const cancelado = ["CANCELADA", "REEMBOLSADA"].includes(compra.estado);
  const finalizado = compra.viajeEstado === "FINALIZADO";
  const vigente = compra.estado === "CONFIRMADA" && !finalizado;

  const estadoBadge = cancelado
    ? {
        texto: "Boleto cancelado / reembolsado",
        clase: "bg-red-600 text-white",
        icono: "xCirculo" as const,
      }
    : vigente
      ? {
          texto: "Boleto confirmado y vigente",
          clase: "bg-emerald-700 text-white",
          icono: "checkCirculo" as const,
        }
      : {
          texto: "Viaje finalizado",
          clase: "bg-slate-700 text-white",
          icono: "reloj" as const,
        };

  const fechaSalida = formatearFechaLarga(diaEnEcuador(compra.salida));
  const horaSalida = formatearHora(compra.salida);
  const horaLlegada = formatearHora(compra.llegada);
  const duracion = formatearDuracion(minutosEntre(compra.salida, compra.llegada));
  const puedeAbordar =
    Boolean(usuario) &&
    accesoPanel("abordaje", usuario!.roles, usuario!.permisos);

  return (
    <section className="mx-auto my-5 w-[calc(100%-24px)] max-w-3xl text-[#08035b]">
      <article className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex h-2.5 w-full">
          <div className="w-1/2" style={{ backgroundColor: colorPrimario }} />
          <div className="w-1/2" style={{ backgroundColor: colorSecundario }} />
        </div>

        <div className="space-y-5 p-4 sm:p-6">
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div className="flex items-center gap-3">
              {logoSrc ? (
                <img
                  src={logoSrc}
                  alt={compra.cooperativa}
                  className="h-12 w-auto max-w-[160px] object-contain"
                />
              ) : (
                <span
                  className="rounded-md px-3 py-1.5 text-sm font-bold text-white"
                  style={{ backgroundColor: colorPrimario }}
                >
                  {compra.cooperativa}
                </span>
              )}
              <div>
                <p className="text-xs font-medium text-slate-500">
                  Verificación de boleto digital
                </p>
                <h1 className="text-lg font-bold sm:text-xl">
                  {compra.cooperativa}
                </h1>
              </div>
            </div>

            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold sm:text-sm ${estadoBadge.clase}`}
            >
              <Icono nombre={estadoBadge.icono} className="size-4" />
              {estadoBadge.texto}
            </span>
          </header>

          <div className="rounded-lg border border-indigo-100 bg-slate-50/70 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-lg font-bold sm:text-xl">
                <span>{compra.origen}</span>
                <Icono nombre="flechaDerecha" className="size-5 text-blue-700" />
                <span>{compra.destino}</span>
              </h2>
              <span className="text-sm font-semibold text-slate-600">
                {duracion}
              </span>
            </div>

            <div className="mt-3 grid gap-2.5 text-sm text-slate-700 sm:grid-cols-2">
              <p className="flex items-start gap-2">
                <Icono nombre="ubicacion" className="mt-0.5 size-4 shrink-0 text-emerald-700" />
                <span>
                  <strong className="block text-xs text-slate-500">Origen</strong>
                  {compra.terminalOrigen}
                </span>
              </p>
              <p className="flex items-start gap-2">
                <Icono nombre="ubicacion" className="mt-0.5 size-4 shrink-0 text-emerald-700" />
                <span>
                  <strong className="block text-xs text-slate-500">Destino</strong>
                  {compra.terminalDestino}
                </span>
              </p>
              <p className="flex items-center gap-2">
                <Icono nombre="calendario" className="size-4 shrink-0 text-blue-700" />
                <span>{fechaSalida}</span>
              </p>
              <p className="flex items-center gap-2">
                <Icono nombre="reloj" className="size-4 shrink-0 text-blue-700" />
                <span>
                  {horaSalida} → {horaLlegada}
                </span>
              </p>
              <p className="flex items-center gap-2">
                <Icono nombre="bus" className="size-4 shrink-0 text-blue-700" />
                <span>
                  {compra.servicio} · Unidad {compra.unidad} · Placa {compra.placa}
                </span>
              </p>
              <p className="flex items-center gap-2">
                <Icono nombre="dinero" className="size-4 shrink-0 text-emerald-700" />
                <span>
                  Total pagado: <strong>{dinero(compra.totalPagadoCentavos)}</strong>
                </span>
              </p>
            </div>
          </div>

          <div>
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-bold">
                Pasajeros y asientos ({pasajeros.length})
              </h2>
              <span className="text-xs text-slate-500">
                Código: <strong className="text-[#08035b]">{compra.codigo}</strong>
              </span>
            </div>

            <ul className="space-y-2.5">
              {pasajeros.map((p, idx) => {
                const esVip =
                  p.clase?.toUpperCase() === "VIP" ||
                  p.clase?.toUpperCase() === "EJECUTIVO";
                return (
                  <li
                    key={`${p.asiento}-${idx}`}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 p-3.5"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="font-bold text-[#08035b]">{p.nombre}</p>
                      <p className="text-xs text-slate-600">
                        {p.categoria} · Doc. {p.documentoEnmascarado || "—"}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 rounded-md bg-sky-50 px-2.5 py-1 text-sm font-bold text-sky-950">
                        Asiento {p.asiento} (P{p.piso})
                        {esVip && (
                          <span className="rounded bg-amber-200 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-950">
                            VIP
                          </span>
                        )}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${
                          p.abordado
                            ? "bg-emerald-100 text-emerald-900"
                            : "bg-slate-100 text-slate-700"
                        }`}
                      >
                        <Icono
                          nombre={p.abordado ? "checkCirculo" : "reloj"}
                          className="size-3.5"
                        />
                        {p.abordado
                          ? `Abordado${p.escaneadoAt ? ` · ${formatearHora(p.escaneadoAt)}` : ""}`
                          : "Pendiente de abordaje"}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>

          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4 text-xs text-slate-500">
            <span>
              ID QR: <code>{boleto.qrId}</code>
            </span>
            <div className="flex flex-wrap gap-2">
              {puedeAbordar && (
                <Link
                  to={rutaAbordaje(usuario!.roles)}
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-md bg-[#ff0018] px-4 py-2 text-sm font-semibold text-white hover:brightness-95"
                >
                  <Icono nombre="boleto" className="size-4" />
                  Validar abordaje
                </Link>
              )}
              <Link
                to="/"
                className="inline-flex min-h-10 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-[#08035b] hover:bg-slate-50"
              >
                <Icono nombre="inicio" className="size-4" />
                Ir al inicio
              </Link>
            </div>
          </footer>
        </div>
      </article>
    </section>
  );
}
