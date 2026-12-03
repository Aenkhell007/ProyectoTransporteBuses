import { useCallback, useContext, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Contexto } from '../auth/contextoSesion';
import {
  cambiarEstadoChofer,
  consultarPersonal,
  crearChofer,
  crearIndisponibilidadConductor,
  eliminarIndisponibilidadConductor,
  reenviarInvitacionChofer,
  type ContextoPersonal,
  type PersonalChofer,
} from './api';
import { Aviso, Caja, Campo, Icono, Titulo, boton, campo, primario } from './ui';
import { useMostrarCarga } from '../../components/ui/CargaSeccion';
import { ApiError, leerHttpCacheMeta } from '../../services/http';

function aIsoDesdeLocal(valor: string): string {
  return valor.length === 16 ? `${valor}:00-05:00` : valor;
}

function formatoFechaHora(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('es-EC', {
    timeZone: 'America/Guayaquil',
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

export default function PersonalGestion() {
  const [params, setParams] = useSearchParams();
  const authUsuario = useContext(Contexto)?.usuario ?? null;
  const coopUrl = params.get('cooperativaId') || authUsuario?.cooperativa?.id || '';
  const rutaCache = `/operacion/personal?cooperativaId=${encodeURIComponent(coopUrl)}`;
  const inicialCache = leerHttpCacheMeta<ContextoPersonal>(rutaCache)?.datos ?? null;

  const [datos, setDatos] = useState<ContextoPersonal | null>(inicialCache);
  const [error, setError] = useState('');
  const [mensaje, setMensaje] = useState('');
  const [cargando, setCargando] = useState(!inicialCache);
  const [ocupado, setOcupado] = useState(false);
  const [busqueda, setBusqueda] = useState('');
  const [mostrarForm, setMostrarForm] = useState(false);

  // Formulario nuevo chofer
  const [nombres, setNombres] = useState('');
  const [apellidos, setApellidos] = useState('');
  const [tipoDocumento, setTipoDocumento] = useState<'CEDULA' | 'PASAPORTE' | 'OTRO'>('CEDULA');
  const [documento, setDocumento] = useState('');
  const [email, setEmail] = useState('');
  const [telefono, setTelefono] = useState('');

  // Formulario indisponibilidad de chofer
  const [conductorIndispId, setConductorIndispId] = useState('');
  const [desdeIndisp, setDesdeIndisp] = useState('');
  const [hastaIndisp, setHastaIndisp] = useState('');
  const [motivoIndisp, setMotivoIndisp] = useState('Descanso programado');

  const mostrarCarga = useMostrarCarga(cargando && !datos, 250);

  const cargar = useCallback(
    async (forzar = true) => {
      const coop = coopUrl || datos?.cooperativa.id || '';
      const ruta = `/operacion/personal?cooperativaId=${encodeURIComponent(coop)}`;
      const meta = leerHttpCacheMeta<ContextoPersonal>(ruta);
      if (meta && !forzar && meta.edadMs <= 15_000) {
        setDatos(meta.datos);
        setCargando(false);
        return;
      }
      if (meta) {
        setDatos(meta.datos);
        setCargando(false);
      } else {
        setCargando(true);
      }
      setError('');
      try {
        const res = await consultarPersonal(coop, true);
        setDatos(res);
      } catch (e) {
        const sinAcceso = e instanceof ApiError && (e.status === 401 || e.status === 403);
        if (sinAcceso || !meta) {
          setError(e instanceof Error ? e.message : 'No se pudo cargar el personal de la cooperativa.');
        }
      } finally {
        setCargando(false);
      }
    },
    [coopUrl, datos?.cooperativa.id],
  );

  useEffect(() => {
    void cargar(false);
  }, [coopUrl]);

  useEffect(() => {
    if (datos && !params.get('cooperativaId')) {
      const p = new URLSearchParams(params);
      p.set('cooperativaId', datos.cooperativa.id);
      setParams(p, { replace: true });
    }
  }, [datos, params, setParams]);

  const activos = useMemo(
    () => (datos?.conductores ?? []).filter((c) => c.membresia_activa && c.activo_usuario),
    [datos?.conductores],
  );

  useEffect(() => {
    if (activos.length && !activos.some((c) => c.id === conductorIndispId)) {
      setConductorIndispId(activos[0].id);
    }
  }, [activos, conductorIndispId]);

  const filtrados = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    const lista = datos?.conductores ?? [];
    if (!q) return lista;
    return lista.filter((c) =>
      `${c.nombres} ${c.apellidos} ${c.documento} ${c.email}`.toLowerCase().includes(q),
    );
  }, [datos?.conductores, busqueda]);

  async function manejarCrearChofer(e: FormEvent) {
    e.preventDefault();
    if (!datos || ocupado) return;
    setOcupado(true);
    setError('');
    setMensaje('');
    try {
      const r = await crearChofer(datos.cooperativa.id, {
        nombres,
        apellidos,
        tipoDocumento,
        documento,
        email,
        telefono: telefono.trim() || undefined,
      });
      setMensaje(r.mensaje);
      setNombres('');
      setApellidos('');
      setDocumento('');
      setEmail('');
      setTelefono('');
      setMostrarForm(false);
      await cargar(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo registrar al chofer.');
    } finally {
      setOcupado(false);
    }
  }

  async function alternarEstado(c: PersonalChofer) {
    if (!datos || ocupado) return;
    setOcupado(true);
    setError('');
    setMensaje('');
    try {
      const r = await cambiarEstadoChofer(datos.cooperativa.id, c.id, !c.membresia_activa);
      setMensaje(r.mensaje);
      await cargar(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar el estado del chofer.');
    } finally {
      setOcupado(false);
    }
  }

  async function reenviar(c: PersonalChofer) {
    if (!datos || ocupado) return;
    setOcupado(true);
    setError('');
    setMensaje('');
    try {
      const r = await reenviarInvitacionChofer(datos.cooperativa.id, c.id);
      setMensaje(r.mensaje);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo reenviar la invitación.');
    } finally {
      setOcupado(false);
    }
  }

  async function guardarIndisponibilidad(e: FormEvent) {
    e.preventDefault();
    if (!datos || ocupado || !conductorIndispId) return;
    setOcupado(true);
    setError('');
    setMensaje('');
    try {
      const r = await crearIndisponibilidadConductor(datos.cooperativa.id, {
        conductorId: conductorIndispId,
        desde: aIsoDesdeLocal(desdeIndisp),
        hasta: aIsoDesdeLocal(hastaIndisp),
        motivo: motivoIndisp.trim() || 'Descanso programado',
      });
      setMensaje(r.mensaje);
      setDesdeIndisp('');
      setHastaIndisp('');
      await cargar(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo registrar la indisponibilidad.');
    } finally {
      setOcupado(false);
    }
  }

  async function quitarIndisponibilidad(id: string) {
    if (!datos || ocupado) return;
    setOcupado(true);
    setError('');
    setMensaje('');
    try {
      const r = await eliminarIndisponibilidadConductor(datos.cooperativa.id, id);
      setMensaje(r.mensaje);
      await cargar(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar la indisponibilidad.');
    } finally {
      setOcupado(false);
    }
  }

  return (
    <section className="space-y-4 py-4 text-blue-900">
      <Titulo
        titulo="Choferes y tripulación"
        descripcion="Registra a tus conductores, controla su disponibilidad y asigna relevos desde tu propia cooperativa."
      >
        <div className="flex flex-wrap items-end gap-2">
          {datos && datos.cooperativas.length > 1 && (
            <Campo nombre="Cooperativa">
              <select
                aria-label="Cooperativa de choferes"
                className={campo}
                value={datos.cooperativa.id}
                onChange={(e) => {
                  const p = new URLSearchParams(params);
                  p.set('cooperativaId', e.target.value);
                  setParams(p, { replace: true });
                }}
              >
                {datos.cooperativas.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.nombre}
                  </option>
                ))}
              </select>
            </Campo>
          )}
          <button
            type="button"
            className={primario}
            onClick={() => setMostrarForm((v) => !v)}
          >
            <Icono nombre="mas" />
            {mostrarForm ? 'Cerrar formulario' : 'Registrar chofer'}
          </button>
        </div>
      </Titulo>

      {mostrarCarga && <p role="status" className="text-sm text-blue-700">Cargando personal de la cooperativa…</p>}
      {error && (
        <Aviso tipo="error">
          {error}{' '}
          <button type="button" className="ml-2 underline" onClick={() => void cargar(true)}>
            Reintentar
          </button>
        </Aviso>
      )}
      {mensaje && <Aviso tipo="exito">{mensaje}</Aviso>}

      {datos && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-lg border border-blue-100 bg-white p-3">
              <p className="text-xs text-slate-600">Choferes registrados</p>
              <strong className="text-2xl text-[#1002b4]">{datos.conductores.length}</strong>
            </div>
            <div className="rounded-lg border border-green-100 bg-white p-3">
              <p className="text-xs text-slate-600">Activos</p>
              <strong className="text-2xl text-green-700">{activos.length}</strong>
            </div>
            <div className="rounded-lg border border-indigo-100 bg-white p-3">
              <p className="text-xs text-slate-600">Titulares en unidades</p>
              <strong className="text-2xl text-indigo-700">
                {datos.conductores.filter((c) => c.buses_titular.length > 0).length}
              </strong>
            </div>
            <div className="rounded-lg border border-amber-100 bg-white p-3">
              <p className="text-xs text-slate-600">Descansos registrados</p>
              <strong className="text-2xl text-amber-700">{datos.indisponibilidades.length}</strong>
            </div>
          </div>

          {mostrarForm && (
            <Caja titulo="Nuevo chofer (Personal de bus)" icono="persona">
              <form onSubmit={(e) => void manejarCrearChofer(e)} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <Campo nombre="Nombres *">
                  <input
                    required
                    className={campo}
                    value={nombres}
                    maxLength={100}
                    onChange={(e) => setNombres(e.target.value)}
                  />
                </Campo>
                <Campo nombre="Apellidos *">
                  <input
                    required
                    className={campo}
                    value={apellidos}
                    maxLength={100}
                    onChange={(e) => setApellidos(e.target.value)}
                  />
                </Campo>
                <Campo nombre="Tipo de documento *">
                  <select
                    className={campo}
                    value={tipoDocumento}
                    onChange={(e) => setTipoDocumento(e.target.value as 'CEDULA' | 'PASAPORTE' | 'OTRO')}
                  >
                    <option value="CEDULA">Cédula</option>
                    <option value="PASAPORTE">Pasaporte</option>
                    <option value="OTRO">Otro</option>
                  </select>
                </Campo>
                <Campo nombre="Número de documento *">
                  <input
                    required
                    className={campo}
                    value={documento}
                    maxLength={30}
                    onChange={(e) => setDocumento(e.target.value)}
                  />
                </Campo>
                <Campo nombre="Correo electrónico *">
                  <input
                    required
                    type="email"
                    className={campo}
                    value={email}
                    maxLength={254}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </Campo>
                <Campo nombre="Celular (+5939...) opcional">
                  <input
                    className={campo}
                    placeholder="+593991234567"
                    value={telefono}
                    maxLength={25}
                    onChange={(e) => setTelefono(e.target.value)}
                  />
                </Campo>
                <div className="flex flex-wrap items-center justify-end gap-2 sm:col-span-2 lg:col-span-3">
                  <button type="button" className={boton} disabled={ocupado} onClick={() => setMostrarForm(false)}>
                    Cancelar
                  </button>
                  <button type="submit" className={primario} disabled={ocupado}>
                    <Icono nombre="guardar" />
                    {ocupado ? 'Guardando…' : 'Guardar y enviar invitación'}
                  </button>
                </div>
              </form>
            </Caja>
          )}

          <Caja
            titulo="Nómina de choferes"
            icono="personas"
            accion={
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="search"
                  aria-label="Buscar chofer"
                  placeholder="Buscar nombre, cédula o correo…"
                  className="min-h-9 rounded-md border border-blue-200 px-3 py-1 text-sm"
                  value={busqueda}
                  onChange={(e) => setBusqueda(e.target.value)}
                />
                <Link
                  to={`/cooperativa/buses?cooperativaId=${encodeURIComponent(datos.cooperativa.id)}`}
                  className={boton}
                >
                  Asignar a buses →
                </Link>
              </div>
            }
          >
            {filtrados.length === 0 ? (
              <p className="py-4 text-sm text-slate-600">
                {datos.conductores.length === 0
                  ? 'Todavía no hay choferes registrados en esta cooperativa. Usa «Registrar chofer» para crear el primero.'
                  : 'No hay coincidencias con tu búsqueda.'}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-sm">
                  <thead className="bg-blue-50 text-xs uppercase text-blue-900">
                    <tr>
                      <th className="p-2.5">Chofer</th>
                      <th className="p-2.5">Documento</th>
                      <th className="p-2.5">Contacto</th>
                      <th className="p-2.5">Unidades titulares</th>
                      <th className="p-2.5">Estado</th>
                      <th className="p-2.5 text-right">Acciones</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtrados.map((c) => (
                      <tr key={c.id} className="border-t border-blue-100">
                        <td className="p-2.5 font-semibold text-[#08035b]">
                          {c.nombres} {c.apellidos}
                        </td>
                        <td className="p-2.5 text-xs text-slate-700">
                          {c.tipo_documento}: <span className="font-mono">{c.documento}</span>
                        </td>
                        <td className="p-2.5 text-xs">
                          <div>{c.email}</div>
                          {c.telefono && <div className="text-slate-500">{c.telefono}</div>}
                        </td>
                        <td className="p-2.5 text-xs">
                          {c.buses_titular.length === 0 ? (
                            <span className="text-slate-400">Sin unidad fija</span>
                          ) : (
                            <div className="flex flex-wrap gap-1">
                              {c.buses_titular.map((b) => (
                                <span
                                  key={`${b.id}-${b.rol}`}
                                  className="rounded bg-blue-50 px-2 py-0.5 font-medium text-blue-900"
                                >
                                  Bus {b.unidad} ({b.rol === 'PRINCIPAL' ? 'Principal' : 'Relevo'})
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="p-2.5 text-xs">
                          <div className="flex flex-col items-start gap-1">
                            <span
                              className={`rounded-full px-2 py-0.5 font-semibold ${
                                c.membresia_activa && c.activo_usuario
                                  ? 'bg-green-100 text-green-800'
                                  : 'bg-slate-200 text-slate-700'
                              }`}
                            >
                              {c.membresia_activa && c.activo_usuario ? 'Activo' : 'Inactivo'}
                            </span>
                            {!c.email_verificado_at && c.membresia_activa && (
                              <span className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                                Invitación pendiente
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="p-2.5 text-right">
                          <div className="flex flex-wrap justify-end gap-2">
                            {c.membresia_activa && !c.email_verificado_at && (
                              <button
                                type="button"
                                disabled={ocupado}
                                className={boton}
                                onClick={() => void reenviar(c)}
                              >
                                Reenviar invitación
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={ocupado}
                              className={boton}
                              onClick={() => void alternarEstado(c)}
                            >
                              {c.membresia_activa ? 'Desactivar' : 'Activar'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Caja>

          <Caja titulo="Descansos e indisponibilidades de choferes" icono="reloj">
            <form
              onSubmit={(e) => void guardarIndisponibilidad(e)}
              className="mb-4 grid items-end gap-3 rounded-lg border border-blue-100 bg-slate-50/70 p-3 sm:grid-cols-2 lg:grid-cols-[1.2fr_1fr_1fr_1.2fr_auto]"
            >
              <Campo nombre="Chofer *">
                <select
                  required
                  className={campo}
                  value={conductorIndispId}
                  onChange={(e) => setConductorIndispId(e.target.value)}
                >
                  {activos.length === 0 && <option value="">Sin choferes activos</option>}
                  {activos.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.nombres} {c.apellidos}
                    </option>
                  ))}
                </select>
              </Campo>
              <Campo nombre="Desde *">
                <input
                  required
                  type="datetime-local"
                  className={campo}
                  value={desdeIndisp}
                  onChange={(e) => setDesdeIndisp(e.target.value)}
                />
              </Campo>
              <Campo nombre="Hasta *">
                <input
                  required
                  type="datetime-local"
                  className={campo}
                  value={hastaIndisp}
                  onChange={(e) => setHastaIndisp(e.target.value)}
                />
              </Campo>
              <Campo nombre="Motivo *">
                <input
                  required
                  className={campo}
                  value={motivoIndisp}
                  maxLength={120}
                  onChange={(e) => setMotivoIndisp(e.target.value)}
                />
              </Campo>
              <button
                type="submit"
                className={primario}
                disabled={ocupado || activos.length === 0 || !desdeIndisp || !hastaIndisp}
              >
                Agregar
              </button>
            </form>

            {datos.indisponibilidades.length === 0 ? (
              <p className="text-sm text-slate-600">No hay descansos ni indisponibilidades próximas registradas.</p>
            ) : (
              <ul className="divide-y divide-blue-100">
                {datos.indisponibilidades.map((i) => (
                  <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
                    <div>
                      <strong className="text-[#08035b]">{i.conductor_nombre}</strong>
                      <span className="ml-2 text-xs text-slate-600">
                        {formatoFechaHora(i.desde)} → {formatoFechaHora(i.hasta)}
                      </span>
                      <p className="text-xs text-slate-500">{i.motivo}</p>
                    </div>
                    <button
                      type="button"
                      disabled={ocupado}
                      className={boton}
                      onClick={() => void quitarIndisponibilidad(i.id)}
                    >
                      Quitar
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Caja>
        </>
      )}
    </section>
  );
}
