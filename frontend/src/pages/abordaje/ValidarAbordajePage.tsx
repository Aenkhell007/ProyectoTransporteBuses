import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation } from "react-router";
import { http } from "../../services/http";
import { useAuth } from "../../features/auth/AuthContext";
import { accesoPanel } from "../../features/auth/accesoPanel";
import { destinoTrasLogin } from "../../features/auth/destinoTrasLogin";
import {
  crearDecodificadorQr,
  decodificarQrDesdeArchivo,
  detenerStream,
  solicitarStreamCamaraTrasera,
  traducirErrorCamara,
  verificarSoporteCamara,
  type ErrorCamaraDetalle,
} from "../../features/abordaje/escanerQr";

interface PasajeroAbordaje {
  reservaAsientoId: string;
  nombre: string;
  documento: string;
  tipoDocumento: string;
  categoria: string;
  asiento: string;
  piso: number;
  estadoAsiento: string;
  abordado: boolean;
  escaneadoAt: string | null;
  operador: string | null;
}

interface BoletoAbordaje {
  boleto: { id: string; qrId: string; estado: string; emitidoAt: string | null };
  compra: {
    id: string;
    codigo: string;
    estado: string;
    cooperativaId: string;
    cooperativa: string;
    origen: string;
    destino: string;
    terminalOrigen: string;
    terminalDestino: string;
    salida: string;
    unidad: string;
    placa: string;
    servicio: string;
    viajeEstado: string;
  };
  pasajeros: PasajeroAbordaje[];
}

interface ViajeAbordaje {
  id: string;
  estado: "PUBLICADO" | "EN_RUTA";
  salida: string;
  llegada: string;
  cooperativa: string;
  ruta: string;
  frecuencia: string;
  unidad: string;
  placa: string;
}

function ViajesDelChofer() {
  const [viajes, setViajes] = useState<ViajeAbordaje[] | null>(null);
  const [error, setError] = useState("");
  const [mensaje, setMensaje] = useState("");
  const [operando, setOperando] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    try {
      const resp = await http<{ viajes: ViajeAbordaje[] }>("/abordaje/viajes");
      setViajes(resp.viajes);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudieron cargar los viajes.");
    }
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  async function cambiarEstado(viaje: ViajeAbordaje, accion: "iniciar" | "finalizar") {
    if (operando) return;
    setOperando(viaje.id);
    setError("");
    setMensaje("");
    try {
      const resp = await http<{ mensaje: string }>(`/abordaje/viajes/${encodeURIComponent(viaje.id)}/${accion}`, {
        method: "POST",
      });
      setMensaje(`${resp.mensaje} ${viaje.ruta}.`);
      await cargar();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo actualizar el viaje.");
    } finally {
      setOperando(null);
    }
  }

  return (
    <section aria-labelledby="viajes-chofer" className="space-y-3 rounded-lg border border-blue-100 bg-blue-50/30 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="viajes-chofer" className="text-lg font-bold">
          Mis viajes de hoy
        </h2>
        <button
          type="button"
          onClick={() => void cargar()}
          disabled={operando !== null}
          className="min-h-10 rounded-md border border-blue-200 px-3 py-1.5 text-xs font-semibold text-blue-900 hover:bg-blue-50 disabled:opacity-60"
        >
          Actualizar
        </button>
      </div>
      {error && (
        <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800">
          {error}
        </p>
      )}
      {mensaje && (
        <p role="status" className="rounded-md bg-green-50 p-3 text-sm font-medium text-green-800">
          {mensaje}
        </p>
      )}
      {viajes === null && !error && <p role="status" className="text-sm text-slate-600">Cargando viajes…</p>}
      {viajes?.length === 0 && (
        <p className="text-sm text-slate-600">No hay viajes publicados con salida en las próximas 24 horas.</p>
      )}
      <ul className="space-y-2">
        {viajes?.map((v) => (
          <li
            key={v.id}
            className="flex flex-col justify-between gap-3 rounded-lg border border-blue-100 bg-white p-3 sm:flex-row sm:items-center"
          >
            <div>
              <p className="font-semibold">{v.ruta}</p>
              <p className="text-xs text-slate-600">
                {v.cooperativa} · Unidad {v.unidad} · Placa {v.placa} · Salida{" "}
                {new Date(v.salida).toLocaleString("es-EC", {
                  timeZone: "America/Guayaquil",
                  dateStyle: "short",
                  timeStyle: "short",
                })}
              </p>
              <span
                className={`mt-1 inline-flex rounded-full px-3 py-0.5 text-xs font-semibold ${
                  v.estado === "EN_RUTA" ? "bg-blue-100 text-blue-800" : "bg-green-100 text-green-800"
                }`}
              >
                {v.estado === "EN_RUTA" ? "En ruta" : "Publicado"}
              </span>
            </div>
            <button
              type="button"
              disabled={operando !== null}
              onClick={() => void cambiarEstado(v, v.estado === "EN_RUTA" ? "finalizar" : "iniciar")}
              className={`min-h-10 shrink-0 rounded-md px-4 py-2 text-xs font-semibold text-white disabled:opacity-50 ${
                v.estado === "EN_RUTA" ? "bg-[#CB102E] hover:bg-[#a60c25]" : "bg-[#00833E] hover:bg-[#006b32]"
              }`}
            >
              {operando === v.id ? "Guardando…" : v.estado === "EN_RUTA" ? "Finalizar viaje" : "Iniciar viaje"}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export default function ValidarAbordajePage() {
  const { usuario, cargando } = useAuth();
  const location = useLocation();

  const [codigoEntrada, setCodigoEntrada] = useState("");
  const [buscando, setBuscando] = useState(false);
  const [registrandoId, setRegistrandoId] = useState<string | null>(null);
  const [datos, setDatos] = useState<BoletoAbordaje | null>(null);
  const [error, setError] = useState("");
  const [errorCamara, setErrorCamara] = useState<ErrorCamaraDetalle | null>(null);
  const [mensaje, setMensaje] = useState("");
  const [camaraActiva, setCamaraActiva] = useState(false);
  const [motorEscaner, setMotorEscaner] = useState<"nativo" | "compatible" | null>(null);
  const [leyendoFoto, setLeyendoFoto] = useState(false);

  const solicitudActiva = useRef(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const clavesAbordaje = useRef<Map<string, string>>(new Map());

  const detenerCamara = useCallback(() => {
    detenerStream(streamRef.current, videoRef.current);
    streamRef.current = null;
    setMotorEscaner(null);
    setCamaraActiva(false);
  }, []);

  useEffect(() => {
    const liberarAlOcultar = () => {
      if (document.hidden) detenerCamara();
    };
    window.addEventListener("pagehide", detenerCamara);
    document.addEventListener("visibilitychange", liberarAlOcultar);
    return () => {
      window.removeEventListener("pagehide", detenerCamara);
      document.removeEventListener("visibilitychange", liberarAlOcultar);
      detenerCamara();
    };
  }, [detenerCamara]);

  const consultarQr = useCallback(async (raw: string) => {
    if (solicitudActiva.current) return;
    setDatos(null);
    setMensaje("");
    setErrorCamara(null);
    const coincidencia = raw.trim().match(UUID);
    if (!coincidencia) {
      setError("Ingresa o escanea un código QR válido de boleto (UUID).");
      return;
    }
    const qrId = coincidencia[0].toLowerCase();
    solicitudActiva.current = true;
    setBuscando(true);
    setError("");
    setMensaje("");
    try {
      const resp = await http<BoletoAbordaje>(`/abordaje/boletos/${encodeURIComponent(qrId)}`);
      setDatos(resp);
      setCodigoEntrada(qrId);
    } catch (e) {
      setDatos(null);
      setError(e instanceof Error ? e.message : "No se pudo consultar el boleto.");
    } finally {
      solicitudActiva.current = false;
      setBuscando(false);
    }
  }, []);

  useEffect(() => {
    if (!camaraActiva) return;
    let cancelado = false;
    let temporizador: number | undefined;

    async function iniciarEscaneo() {
      const soporte = verificarSoporteCamara();
      if (!soporte.ok) {
        setErrorCamara({ motivo: soporte.motivo, pasos: soporte.pasos });
        detenerCamara();
        return;
      }
      try {
        const [stream, decodificador] = await Promise.all([
          solicitarStreamCamaraTrasera(navigator.mediaDevices),
          crearDecodificadorQr(),
        ]);
        if (cancelado) {
          detenerStream(stream);
          return;
        }
        streamRef.current = stream;
        setMotorEscaner(decodificador.motor);
        const video = videoRef.current;
        if (video) {
          video.setAttribute("playsinline", "true");
          video.setAttribute("webkit-playsinline", "true");
          video.muted = true;
          video.srcObject = stream;
          await video.play();
        }
        const detectar = async () => {
          if (cancelado || !videoRef.current) return;
          try {
            const raw = await decodificador.detectarEnVideo(videoRef.current);
            if (!cancelado && raw && UUID.test(raw)) {
              detenerCamara();
              void consultarQr(raw);
              return;
            }
          } catch {
            // Continuar en el siguiente ciclo.
          }
          if (!cancelado) {
            temporizador = window.setTimeout(() => void detectar(), 220);
          }
        };
        temporizador = window.setTimeout(() => void detectar(), 220);
      } catch (err) {
        if (!cancelado) {
          setErrorCamara(traducirErrorCamara(err));
          detenerCamara();
        }
      }
    }

    void iniciarEscaneo();
    return () => {
      cancelado = true;
      if (temporizador !== undefined) window.clearTimeout(temporizador);
      detenerStream(streamRef.current, videoRef.current);
      streamRef.current = null;
    };
  }, [camaraActiva, consultarQr, detenerCamara]);

  async function manejarFotoQr(archivo: File | null) {
    if (!archivo) return;
    detenerCamara();
    setError("");
    setErrorCamara(null);
    setLeyendoFoto(true);
    try {
      const raw = await decodificarQrDesdeArchivo(archivo);
      if (!raw || !UUID.test(raw)) {
        setError("No se encontró un código QR de boleto legible en la imagen. Acerca la cámara e inténtalo de nuevo.");
        return;
      }
      await consultarQr(raw);
    } catch {
      setError("No pudimos procesar la fotografía seleccionada.");
    } finally {
      setLeyendoFoto(false);
    }
  }

  async function confirmarAbordaje(reservaAsientoId: string) {
    if (!datos || solicitudActiva.current) return;
    let clave = clavesAbordaje.current.get(reservaAsientoId);
    if (!clave) {
      clave = crypto.randomUUID();
      clavesAbordaje.current.set(reservaAsientoId, clave);
    }
    detenerCamara();
    solicitudActiva.current = true;
    setRegistrandoId(reservaAsientoId);
    setError("");
    setMensaje("");
    try {
      const resp = await http<{ abordajeId: string; boleto: BoletoAbordaje; mensaje: string }>("/abordaje/registrar", {
        method: "POST",
        body: JSON.stringify({
          qrId: datos.boleto.qrId,
          reservaAsientoId,
          clave,
        }),
      });
      setDatos(resp.boleto);
      setMensaje(resp.mensaje || "Abordaje registrado correctamente.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo registrar el abordaje.");
    } finally {
      solicitudActiva.current = false;
      setRegistrandoId(null);
    }
  }

  if (cargando) {
    return (
      <section className="mx-auto my-8 max-w-3xl rounded-lg bg-white p-6 text-blue-950">
        <p role="status">Verificando permisos de abordaje…</p>
      </section>
    );
  }

  if (!usuario) {
    return <Navigate to="/iniciar-sesion" state={{ from: location }} replace />;
  }

  if (!accesoPanel("abordaje", usuario.roles, usuario.permisos)) {
    return (
      <section className="mx-auto my-8 max-w-2xl rounded-lg bg-white p-6 text-blue-950 shadow-sm">
        <h1 className="text-2xl font-bold">Acceso restringido</h1>
        <p className="mt-2 text-sm text-slate-700">
          Esta sección es exclusiva para personal de abordaje o administradores autorizados de la cooperativa.
        </p>
        <Link className="mt-4 inline-block text-blue-700 underline" to={destinoTrasLogin(null, usuario.roles).pathname}>
          Volver a mi inicio
        </Link>
      </section>
    );
  }

  const boletoHabilitado =
    datos &&
    datos.boleto.estado === "LISTO" &&
    datos.compra.estado === "CONFIRMADA" &&
    ["PUBLICADO", "EN_RUTA"].includes(datos.compra.viajeEstado);

  return (
    <section className="mx-auto my-6 w-[calc(100%-24px)] max-w-4xl space-y-5 rounded-xl border border-blue-100 bg-white p-5 text-[#08035b] shadow-sm sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-blue-100 pb-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Validación de abordaje por QR</h1>
          <p className="mt-1 text-sm text-slate-600">
            Escanea el QR del boleto PDF o del pase en Google Wallet para verificar y confirmar el ingreso al bus.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              if (camaraActiva) {
                detenerCamara();
              } else {
                setError("");
                setErrorCamara(null);
                setCamaraActiva(true);
              }
            }}
            className={`min-h-11 rounded-md px-4 py-2 text-sm font-semibold text-white transition ${
              camaraActiva ? "bg-slate-700 hover:bg-slate-800" : "bg-[#08064e] hover:bg-[#101070]"
            }`}
          >
            {camaraActiva ? "Detener cámara" : "Escanear QR con cámara"}
          </button>
          <label className="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-[#08035b] hover:bg-slate-50">
            {leyendoFoto ? "Leyendo imagen…" : "Escanear desde foto"}
            <input
              type="file"
              accept="image/*"
              capture="environment"
              disabled={leyendoFoto || buscando || registrandoId !== null}
              className="sr-only"
              onChange={(e) => {
                void manejarFotoQr(e.target.files?.[0] ?? null);
                e.target.value = "";
              }}
            />
          </label>
        </div>
      </header>

      <ViajesDelChofer />

      {camaraActiva && (
        <div className="space-y-2 rounded-lg border border-blue-200 bg-slate-950 p-2">
          <div className="relative overflow-hidden rounded-md bg-black">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="mx-auto max-h-72 w-full object-cover"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 grid place-items-center"
            >
              <div className="size-44 rounded-xl border-2 border-emerald-400/90 shadow-[0_0_0_9999px_rgba(2,6,23,0.38)]" />
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-slate-200">
            <span>
              Enfoca el código QR dentro del recuadro ·{" "}
              {motorEscaner === "nativo"
                ? "Lector nativo"
                : motorEscaner === "compatible"
                  ? "Lector compatible (iOS/Android)"
                  : "Iniciando cámara trasera…"}
            </span>
            <button
              type="button"
              onClick={detenerCamara}
              className="rounded bg-white/15 px-2.5 py-1 font-semibold text-white hover:bg-white/25"
            >
              Cerrar cámara
            </button>
          </div>
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void consultarQr(codigoEntrada);
        }}
        className="flex flex-col gap-3 sm:flex-row"
      >
        <label className="sr-only" htmlFor="qr-input">
          Código QR del boleto
        </label>
        <input
          id="qr-input"
          type="text"
          value={codigoEntrada}
          onChange={(e) => setCodigoEntrada(e.target.value)}
          placeholder="Pega el UUID del boleto o escanea con lector USB…"
          className="min-h-11 flex-1 rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
        />
        <button
          type="submit"
          disabled={buscando || registrandoId !== null}
          className="min-h-11 rounded-md bg-[#CB102E] px-5 py-2 text-sm font-semibold text-white hover:bg-[#a60c25] disabled:opacity-60"
        >
          {buscando ? "Consultando…" : "Consultar boleto"}
        </button>
      </form>

      {errorCamara && (
        <div role="alert" className="space-y-1.5 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-900">
          <p className="font-semibold">{errorCamara.motivo}</p>
          <ol className="list-decimal space-y-1 pl-5 text-xs text-red-800">
            {errorCamara.pasos.map((paso) => (
              <li key={paso}>{paso}</li>
            ))}
          </ol>
        </div>
      )}
      {error && (
        <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800">
          {error}
        </p>
      )}
      {mensaje && (
        <p role="status" className="rounded-md bg-green-50 p-3 text-sm font-medium text-green-800">
          {mensaje}
        </p>
      )}

      {datos && (
        <div className="space-y-4 rounded-lg border border-blue-100 bg-blue-50/30 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-blue-700">
                {datos.compra.cooperativa} · Código {datos.compra.codigo}
              </p>
              <h2 className="text-lg font-bold">
                {datos.compra.origen} → {datos.compra.destino}
              </h2>
              <p className="text-sm text-slate-600">
                {datos.compra.terminalOrigen} → {datos.compra.terminalDestino} ·{" "}
                {new Date(datos.compra.salida).toLocaleString("es-EC", {
                  timeZone: "America/Guayaquil",
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </p>
              <p className="mt-1 text-xs text-slate-600">
                Unidad {datos.compra.unidad} · Placa {datos.compra.placa} · Servicio {datos.compra.servicio}
              </p>
            </div>
            <div className="flex flex-wrap gap-2 text-xs font-semibold">
              <span
                className={`rounded-full px-3 py-1 ${
                  datos.boleto.estado === "LISTO" ? "bg-green-100 text-green-800" : "bg-amber-100 text-amber-800"
                }`}
              >
                Boleto: {datos.boleto.estado}
              </span>
              <span
                className={`rounded-full px-3 py-1 ${
                  datos.compra.estado === "CONFIRMADA" ? "bg-blue-100 text-blue-800" : "bg-red-100 text-red-800"
                }`}
              >
                Compra: {datos.compra.estado}
              </span>
            </div>
          </div>

          <div className="space-y-2">
            {datos.pasajeros.map((p) => {
              const habilitadoPasajero = Boolean(boletoHabilitado && p.estadoAsiento === "CONFIRMADO" && !p.abordado);
              return (
                <article
                  key={p.reservaAsientoId}
                  className="flex flex-col justify-between gap-3 rounded-lg border border-blue-100 bg-white p-3 sm:flex-row sm:items-center"
                >
                  <div>
                    <p className="font-semibold">
                      Asiento {p.asiento} (Piso {p.piso}) · {p.nombre}
                    </p>
                    <p className="text-xs text-slate-600">
                      {p.tipoDocumento} {p.documento} · {p.categoria} · Estado asiento: {p.estadoAsiento}
                    </p>
                    {p.abordado && p.escaneadoAt && (
                      <p className="mt-1 text-xs font-medium text-green-700">
                        Abordado el{" "}
                        {new Date(p.escaneadoAt).toLocaleString("es-EC", {
                          timeZone: "America/Guayaquil",
                          timeStyle: "short",
                          dateStyle: "short",
                        })}
                        {p.operador ? ` por ${p.operador}` : ""}
                      </p>
                    )}
                  </div>
                  <div className="shrink-0">
                    {p.abordado ? (
                      <span className="inline-flex rounded-md bg-green-100 px-3 py-1.5 text-xs font-bold text-green-800">
                        Abordaje confirmado
                      </span>
                    ) : p.estadoAsiento !== "CONFIRMADO" ? (
                      <span className="inline-flex rounded-md bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-600">
                        No vigente ({p.estadoAsiento})
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={!habilitadoPasajero || buscando || registrandoId !== null}
                        onClick={() => void confirmarAbordaje(p.reservaAsientoId)}
                        className="min-h-10 rounded-md bg-[#00833E] px-4 py-2 text-xs font-semibold text-white hover:bg-[#006b32] disabled:opacity-50"
                      >
                        {registrandoId === p.reservaAsientoId ? "Confirmando…" : "Confirmar abordaje"}
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
