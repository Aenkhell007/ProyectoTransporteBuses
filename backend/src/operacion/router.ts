import { registrarExtras } from './consultasExtras';
import { detectarConflictosEnLote } from './loteAsignaciones';
import { registrarRutasPersonal } from './personalRouter';
import {
  normalizarReglasJornada,
  planificarRotacionEscalonada,
  sumarDiasIso,
  validarJornadasBuses,
  validarParadasDiarias,
} from './reglasJornada';
import express, { type Request } from 'express';
import type { PoolClient } from 'pg';
import { pool } from '../database';
import { conSesion } from '../sesion';
import { consultarLote } from '../lecturas';
import { origenPermitido } from '../origen';
import { uuid } from '../pagos/validacion';
import { invalidarCacheCatalogos } from '../compra/router';
import { ErrorOperacion, exigir, texto, entero, fecha, hora, rango, paradas } from './validacion';

const VISTAS_PERMITIDAS = new Set(['completo', 'resumen', 'frecuencias', 'planificacion', 'tarifas', 'politica']);
const MS_DIA = 86_400_000;

async function sesion<T>(req: Request, fn: (db: PoolClient) => Promise<T>) {
  const token = req.cookies?.transporte_sesion;
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new ErrorOperacion(401, 'Inicia sesión para continuar.');
  }
  return conSesion(token, fn);
}

async function ambito(db: PoolClient, req: Request, permiso = 'cooperativa.leer') {
  const solicitada = req.query.cooperativaId ? uuid(req.query.cooperativaId) : null;
  const bloquearEnConsulta = req.method !== 'GET' && solicitada !== null;
  const disponibles = (
    await db.query(
      `SELECT id, nombre,
        CASE WHEN $2::boolean AND id = $3::uuid
          THEN pg_advisory_xact_lock(hashtextextended('operacion:' || id::text, 0)) IS NOT NULL
          ELSE false
        END AS bloqueada
       FROM transporte.cooperativas
       WHERE activa AND transporte.puede($1, id)
       ORDER BY nombre`,
      [permiso, bloquearEnConsulta, solicitada],
    )
  ).rows;
  const id = solicitada ?? disponibles[0]?.id;
  if (!id || !disponibles.some((c) => c.id === id)) {
    throw new ErrorOperacion(403, 'No tienes acceso a esta cooperativa. Solicita una asignación al administrador.');
  }
  if (req.method !== 'GET' && !bloquearEnConsulta) {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['operacion:' + id]);
  }
  return { id, disponibles: disponibles.map(({ id: cid, nombre }) => ({ id: cid, nombre })) };
}

async function versionFrecuencia(db: PoolClient, c: string, id: string, version: unknown) {
  const f = (
    await db.query('SELECT * FROM transporte.frecuencias WHERE id=$1 AND cooperativa_id=$2 FOR UPDATE', [id, c])
  ).rows[0];
  if (!f) throw new ErrorOperacion(404, 'Frecuencia no disponible.');
  if (f.version !== version) throw new ErrorOperacion(409, 'La frecuencia cambió. Recarga antes de guardar.');
  return f;
}

const CONSULTA_FRECUENCIA_DETALLE = `SELECT f.id,f.codigo,to_char(f.hora_salida,'HH24:MI') hora,f.resolucion_ant resolucion,f.tipo_viaje tipo,f.activa,f.version,f.ruta_id,
    r.nombre ruta,coalesce((SELECT jsonb_agg(jsonb_build_object('terminalId',p.terminal_id,'minutos',p.minutos_desde_origen,'orden',p.orden,'ciudad',ci.nombre,'terminal',t.nombre,'tipo_punto',coalesce(t.tipo_punto,'TERMINAL'),'sector',t.sector) ORDER BY p.orden) FROM transporte.ruta_paradas p JOIN transporte.terminales t ON t.id=p.terminal_id JOIN transporte.ciudades ci ON ci.id=t.ciudad_id WHERE p.ruta_id=f.ruta_id),'[]') paradas,
    coalesce((SELECT jsonb_agg(grupo_id) FROM transporte.frecuencia_grupo WHERE frecuencia_id=f.id),'[]') grupos,
    EXISTS(SELECT 1 FROM transporte.viajes WHERE frecuencia_id=f.id) usada,
    (SELECT tf.precio_centavos::int FROM transporte.tarifas tf JOIN transporte.clases_asiento ca ON ca.id=tf.clase_id WHERE tf.frecuencia_id=f.id AND tf.activa AND ca.codigo='NORMAL' AND tf.origen_orden=0 ORDER BY tf.destino_orden DESC, tf.updated_at DESC LIMIT 1) costo_base_centavos,
    (SELECT tf.precio_centavos::int FROM transporte.tarifas tf JOIN transporte.clases_asiento ca ON ca.id=tf.clase_id WHERE tf.frecuencia_id=f.id AND tf.activa AND ca.codigo='VIP' AND tf.origen_orden=0 ORDER BY tf.destino_orden DESC, tf.updated_at DESC LIMIT 1) costo_vip_centavos
    FROM transporte.frecuencias f JOIN transporte.rutas r ON r.id=f.ruta_id`;

const SQL_PENDIENTES_VIGENCIA = `SELECT EXISTS(
  SELECT 1 FROM transporte.viajes
  WHERE cooperativa_id=$1
    AND ((estado IN ('PUBLICADO','EN_RUTA') AND llegada<=now())
      OR (estado='PUBLICADO' AND salida<=now() AND llegada>now())
      OR (estado='BORRADOR' AND salida<=now()))
) AS necesita`;

function sincronizarVigenciaFondo(cooperativaId: string, necesita?: boolean) {
  if (!necesita) return;
  void pool.query('SELECT transporte.actualizar_vigencia_viajes($1)', [cooperativaId]).catch(() => {});
}

function calcularSalidaLlegadaLiberacion(dia: string, horaSalida: string, duracionMin: number) {
  const salidaMs = Date.parse(`${dia}T${horaSalida}:00-05:00`);
  const llegadaMs = salidaMs + duracionMin * 60_000;
  const liberacionMs = llegadaMs + 30 * 60_000;
  return {
    salida: new Date(salidaMs).toISOString(),
    llegada: new Date(llegadaMs).toISOString(),
    liberacion: new Date(liberacionMs).toISOString(),
    salidaMs,
    liberacionMs,
  };
}

function haySolapeMs(inicioA: number, finA: number, inicioB: number, finB: number): boolean {
  return inicioA < finB && inicioB < finA;
}

function validarTripulacionViaje(
  conductor: string | null,
  conductorSecundario: string | null,
  conductoresValidos: ReadonlySet<string>,
  indispConductorRows: ReadonlyArray<{ conductor_id: string; desde: string; hasta: string }>,
  viajesVentanaRows: ReadonlyArray<{ conductor_id?: string | null; conductor_secundario_id?: string | null; salida: string; liberacion_bus: string }>,
  salidaMs: number,
  liberacionMs: number,
) {
  if (conductor && conductorSecundario) {
    exigir(conductor !== conductorSecundario, 'El conductor principal y el segundo conductor deben ser personas distintas.');
  }
  for (const [etiqueta, cid] of [
    ['conductor principal', conductor],
    ['segundo conductor', conductorSecundario],
  ] as const) {
    if (!cid) continue;
    exigir(conductoresValidos.has(cid), `El ${etiqueta} debe ser personal activo de esta cooperativa.`);
    const indisp = indispConductorRows.some(
      (i) => i.conductor_id === cid && haySolapeMs(Date.parse(i.desde), Date.parse(i.hasta), salidaMs, liberacionMs),
    );
    exigir(!indisp, `El ${etiqueta} está en descanso o indisponible en ese horario.`);
    const ocupado = viajesVentanaRows.some(
      (v) =>
        (v.conductor_id === cid || v.conductor_secundario_id === cid) &&
        haySolapeMs(Date.parse(v.salida), Date.parse(v.liberacion_bus), salidaMs, liberacionMs),
    );
    exigir(!ocupado, `El ${etiqueta} ya tiene otra asignación en ese horario.`);
  }
}

async function catalogo(db: PoolClient, c: string, desde: string, hasta: string, vista = 'completo') {
  exigir(VISTAS_PERMITIDAS.has(vista), 'Vista no válida.');
  const esCompleto = vista === 'completo';
  const esResumen = vista === 'resumen';
  const necesitaFrecuencias = esCompleto || ['resumen', 'frecuencias', 'planificacion', 'tarifas'].includes(vista);
  const necesitaGrupos = esCompleto || ['resumen', 'frecuencias', 'planificacion', 'tarifas'].includes(vista);
  const necesitaBuses = esCompleto || ['resumen', 'planificacion'].includes(vista);
  const necesitaViajes = esCompleto || ['resumen', 'planificacion'].includes(vista);
  const necesitaHistorial = esCompleto || vista === 'planificacion';
  const necesitaJornadas = esCompleto || vista === 'planificacion';
  const necesitaTarifas = esCompleto || vista === 'tarifas';
  const necesitaTerminales = esCompleto || vista === 'frecuencias';
  const necesitaConductores = esCompleto || vista === 'planificacion';
  const necesitaIndispBus = esCompleto || ['resumen', 'planificacion'].includes(vista);
  const necesitaIndispConductor = esCompleto || vista === 'planificacion';
  const vacia = { sql: 'SELECT 1 WHERE false', valores: [] as unknown[] };

  const [
    coopsRaw,
    frecuencias,
    grupos,
    buses,
    viajes,
    viajesHistorial,
    jornadasHistoricas,
    pendientesVigencia,
    tarifas,
    beneficios,
    terminales,
    cantonesProvincia,
    clases,
    impuestos,
    conductores,
    indisponibilidades,
    indisponibilidadesConductor,
    permisosRaw,
  ] = await consultarLote(db, [
    {
      sql: `SELECT c.id,c.nombre,c.ambito_operacion,c.provincia,
        coalesce(k.max_dias_trabajo_continuo,5)::int AS max_dias_trabajo_continuo,
        coalesce(k.dias_descanso_obligatorio,2)::int AS dias_descanso_obligatorio,
        coalesce(k.dias_parada_programada,2)::int AS dias_parada_programada
        FROM transporte.cooperativas c
        LEFT JOIN transporte.config_cooperativa k ON k.cooperativa_id=c.id
        WHERE c.id=$1`,
      valores: [c],
    },
    necesitaFrecuencias
      ? esResumen
        ? {
            sql: `SELECT f.id,f.codigo,to_char(f.hora_salida,'HH24:MI') hora,f.resolucion_ant resolucion,f.tipo_viaje tipo,f.activa,f.version,f.ruta_id,
              r.nombre ruta,'[]'::jsonb paradas,'[]'::jsonb grupos,false usada,NULL::int costo_base_centavos,NULL::int costo_vip_centavos
              FROM transporte.frecuencias f JOIN transporte.rutas r ON r.id=f.ruta_id
              WHERE f.cooperativa_id=$1 ORDER BY f.codigo`,
            valores: [c],
          }
        : { sql: `${CONSULTA_FRECUENCIA_DETALLE} WHERE f.cooperativa_id=$1 ORDER BY f.codigo`, valores: [c] }
      : vacia,
    necesitaGrupos
      ? {
          sql: `SELECT g.id,g.nombre,g.activo,coalesce(g.ambito,'INTERPROVINCIAL') ambito,
            (SELECT count(*)::int FROM transporte.buses b WHERE b.grupo_id=g.id AND b.activo) AS buses_activos,
            coalesce((SELECT jsonb_agg(dia_iso) FROM transporte.grupo_dias_parada WHERE grupo_id=g.id),'[]') descanso
            FROM transporte.grupos_bus g WHERE cooperativa_id=$1 ORDER BY nombre`,
          valores: [c],
        }
      : vacia,
    necesitaBuses
      ? esResumen
        ? {
            sql: `SELECT b.id,b.unidad,b.placa,b.grupo_id,b.activo,
              b.conductor_principal_id,b.conductor_secundario_id,
              NULL::uuid plano_id,false tiene_puertas
              FROM transporte.buses b WHERE b.cooperativa_id=$1 ORDER BY unidad`,
            valores: [c],
          }
        : {
            sql: `SELECT b.id,b.unidad,b.placa,b.grupo_id,b.activo,
              b.conductor_principal_id,b.conductor_secundario_id,
              (SELECT id FROM transporte.planos p WHERE p.bus_id=b.id AND p.publicado AND EXISTS(SELECT 1 FROM transporte.plano_celdas pc WHERE pc.plano_id=p.id AND pc.tipo='ASIENTO' AND pc.activa) ORDER BY numero_version DESC LIMIT 1) plano_id,
              EXISTS(SELECT 1 FROM transporte.planos p JOIN transporte.plano_celdas pc ON pc.plano_id=p.id WHERE p.bus_id=b.id AND pc.tipo='PUERTA' AND pc.activa) tiene_puertas
              FROM transporte.buses b WHERE b.cooperativa_id=$1 ORDER BY unidad`,
            valores: [c],
          }
      : vacia,
    necesitaViajes
      ? {
          sql: `SELECT v.id,v.frecuencia_id,v.bus_id,v.plano_id,v.conductor_id,v.conductor_secundario_id,
            CASE WHEN v.estado='PUBLICADO' AND v.salida<=now() AND v.llegada>now() THEN 'EN_RUTA' ELSE v.estado END AS estado,
            v.version,v.salida,v.llegada,v.liberacion_bus,
            to_char(v.salida AT TIME ZONE 'America/Guayaquil','YYYY-MM-DD') fecha,
            to_char(v.salida AT TIME ZONE 'America/Guayaquil','HH24:MI') hora
            FROM transporte.viajes v
            WHERE v.cooperativa_id=$1
              AND (v.salida AT TIME ZONE 'America/Guayaquil')::date BETWEEN $2::date AND $3::date
              AND v.estado IN ('BORRADOR','PUBLICADO','EN_RUTA')
              AND ((v.estado='BORRADOR' AND v.salida>now()) OR (v.estado IN ('PUBLICADO','EN_RUTA') AND v.llegada>now()))
            ORDER BY v.salida,v.id`,
          valores: [c, desde, hasta],
        }
      : vacia,
    necesitaHistorial
      ? {
          sql: `SELECT v.id,v.frecuencia_id,v.bus_id,
            'FINALIZADO'::text AS estado,
            v.salida,v.llegada,
            to_char(v.salida AT TIME ZONE 'America/Guayaquil','YYYY-MM-DD') fecha,
            to_char(v.salida AT TIME ZONE 'America/Guayaquil','HH24:MI') hora
            FROM transporte.viajes v
            WHERE v.cooperativa_id=$1
              AND (v.estado='FINALIZADO' OR (v.estado IN ('PUBLICADO','EN_RUTA') AND v.llegada<=now()))
              AND v.salida >= now() - interval '14 days'
            ORDER BY v.salida DESC
            LIMIT 50`,
          valores: [c],
        }
      : vacia,
    necesitaJornadas
      ? {
          sql: `SELECT DISTINCT v.bus_id,
            to_char(v.salida AT TIME ZONE 'America/Guayaquil','YYYY-MM-DD') AS fecha
            FROM transporte.viajes v
            WHERE v.cooperativa_id=$1
              AND v.estado IN ('BORRADOR','PUBLICADO','EN_RUTA','FINALIZADO')
              AND NOT (v.estado='BORRADOR' AND v.salida<=now())
              AND (v.salida AT TIME ZONE 'America/Guayaquil')::date BETWEEN ($2::date - 35) AND ($3::date + 35)`,
          valores: [c, desde, hasta],
        }
      : vacia,
    necesitaViajes
      ? { sql: SQL_PENDIENTES_VIGENCIA, valores: [c] }
      : vacia,
    necesitaTarifas
      ? {
          sql: `SELECT id,frecuencia_id,grupo_id,clase_id,origen_orden,destino_orden,precio_centavos::int precio,servicio_centavos::int servicio,impuesto_id,impuesto_servicio_id,lower(vigencia)::text desde,upper(vigencia)::text hasta,activa
            FROM transporte.tarifas WHERE cooperativa_id=$1 ORDER BY frecuencia_id,origen_orden,destino_orden`,
          valores: [c],
        }
      : vacia,
    necesitaTarifas
      ? {
          sql: `SELECT id,codigo,nombre,descuento_bp,edad_min,edad_max_exclusiva,condiciones,activo,lower(vigencia)::text desde,upper(vigencia)::text hasta,updated_at::text revision
            FROM transporte.beneficios WHERE cooperativa_id=$1 ORDER BY codigo,created_at`,
          valores: [c],
        }
      : vacia,
    necesitaTerminales
      ? {
          sql: `SELECT t.id,t.nombre,c.id ciudad_id,c.nombre ciudad,c.provincia,t.direccion,coalesce(t.tipo_punto,'TERMINAL') tipo_punto,t.sector,t.referencia,t.cooperativa_id
            FROM transporte.terminales t JOIN transporte.ciudades c ON c.id=t.ciudad_id
            WHERE t.activa AND c.activa AND (t.cooperativa_id IS NULL OR t.cooperativa_id=$1)
            ORDER BY c.provincia,c.nombre,t.nombre`,
          valores: [c],
        }
      : vacia,
    necesitaTerminales
      ? {
          sql: `SELECT DISTINCT c.id, c.nombre, c.provincia
            FROM transporte.ciudades c JOIN transporte.cooperativas co ON co.id=$1
            WHERE c.activa AND ((co.provincia IS NOT NULL AND trim(co.provincia)<>'' AND lower(trim(c.provincia))=lower(trim(co.provincia)))
              OR EXISTS(SELECT 1 FROM transporte.terminales t WHERE t.ciudad_id=c.id AND t.activa AND coalesce(t.tipo_punto,'TERMINAL')<>'TERMINAL' AND (t.cooperativa_id IS NULL OR t.cooperativa_id=$1)))
            ORDER BY c.nombre`,
          valores: [c],
        }
      : vacia,
    necesitaTarifas ? { sql: 'SELECT id,nombre,codigo FROM transporte.clases_asiento ORDER BY nombre', valores: [] } : vacia,
    necesitaTarifas
      ? { sql: 'SELECT id,nombre,puntos_base,concepto FROM transporte.impuestos WHERE activo ORDER BY concepto,nombre', valores: [] }
      : vacia,
    necesitaConductores
      ? {
          sql: `SELECT DISTINCT u.id,u.nombres||' '||u.apellidos nombre
            FROM transporte.usuarios u
            JOIN transporte.membresias m ON m.usuario_id=u.id
            JOIN transporte.roles r ON r.id=m.rol_id
            WHERE m.cooperativa_id=$1 AND m.activa AND u.activo AND r.codigo='PERSONAL_BUS'
            ORDER BY nombre`,
          valores: [c],
        }
      : vacia,
    necesitaIndispBus
      ? {
          sql: 'SELECT bus_id,desde,hasta,motivo FROM transporte.indisponibilidades_bus WHERE cooperativa_id=$1 AND hasta>=$2::date AND desde<($3::date+1)',
          valores: [c, desde, hasta],
        }
      : vacia,
    necesitaIndispConductor
      ? {
          sql: 'SELECT id,conductor_id,desde,hasta,motivo FROM transporte.indisponibilidades_conductor WHERE cooperativa_id=$1 AND hasta>=$2::date AND desde<($3::date+1) ORDER BY desde',
          valores: [c, desde, hasta],
        }
      : vacia,
    { sql: "SELECT transporte.puede('operacion.admin',$1) operacion,transporte.puede('tarifas.admin',$1) tarifas", valores: [c] },
  ]);

  sincronizarVigenciaFondo(c, Boolean(pendientesVigencia[0]?.necesita));

  const cooperativa = coopsRaw[0] as any;
  const permisos = permisosRaw[0] as any;
  return {
    cooperativa,
    frecuencias: frecuencias as any[],
    grupos: grupos as any[],
    buses: buses as any[],
    viajes: viajes as any[],
    viajesHistorial: viajesHistorial as any[],
    jornadasHistoricas: jornadasHistoricas as any[],
    tarifas: tarifas as any[],
    beneficios: beneficios as any[],
    terminales: terminales as any[],
    cantonesProvincia: cantonesProvincia as any[],
    clases: clases as any[],
    impuestos: impuestos as any[],
    conductores: conductores as any[],
    indisponibilidades: indisponibilidades as any[],
    indisponibilidadesConductor: indisponibilidadesConductor as any[],
    permisos,
  };
}

export function crearOperacionRouter(contexto: typeof sesion = sesion) {
  const router = express.Router();
  router.use(express.json({ limit: '128kb' }));
  router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    if (
      !['GET', 'HEAD'].includes(req.method) &&
      (req.get('sec-fetch-site') === 'cross-site' || !origenPermitido(req.get('origin')))
    ) {
      return next(new ErrorOperacion(403, 'Origen no autorizado.'));
    }
    next();
  });

  router.get('/contexto', async (req, res, next) => {
    try {
      res.json(
        await contexto(req, async (db) => {
          const a = await ambito(db, req);
          const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });
          const r = rango(req.query.desde ?? hoy, req.query.hasta ?? hoy);
          const vista = String(req.query.vista ?? 'completo');
          return { ...(await catalogo(db, a.id, r.desde, r.hasta, vista)), cooperativas: a.disponibles };
        }),
      );
    } catch (e) {
      next(e);
    }
  });

  router.put('/reglas-jornada', async (req, res, next) => {
    try {
      res.json(
        await contexto(req, async (db) => {
          const { id: c } = await ambito(db, req, 'operacion.admin');
          const maxDiasTrabajo = entero(req.body?.maxDiasTrabajo, 1, 30);
          const diasDescanso = entero(req.body?.diasDescanso, 0, 14);
          const diasParada = req.body?.diasParada === undefined ? 2 : entero(req.body?.diasParada, 0, 14);
          const fila = (
            await db.query<{
              max_dias_trabajo_continuo: number;
              dias_descanso_obligatorio: number;
              dias_parada_programada: number;
            }>('SELECT * FROM transporte.actualizar_reglas_jornada($1,$2,$3,$4)', [
              c,
              maxDiasTrabajo,
              diasDescanso,
              diasParada,
            ])
          ).rows[0];
          return {
            max_dias_trabajo_continuo: fila.max_dias_trabajo_continuo,
            dias_descanso_obligatorio: fila.dias_descanso_obligatorio,
            dias_parada_programada: fila.dias_parada_programada,
            mensaje: `Regla actualizada: máximo ${fila.max_dias_trabajo_continuo} día(s) seguidos, ${fila.dias_descanso_obligatorio} día(s) de descanso y ${fila.dias_parada_programada} bus(es) en parada programada.`,
          };
        }),
      );
    } catch (e) {
      next(e);
    }
  });

  router.post('/paraderos', async (req, res, next) => {
    try {
      const { ciudadId, nombre, tipoPunto, sector, direccion, referencia } = req.body ?? {};
      const canton = uuid(ciudadId);
      const nombreParadero = texto(nombre);
      exigir(nombreParadero.length >= 2, 'El nombre del paradero debe tener al menos dos caracteres.');
      const tipo =
        typeof tipoPunto === 'string' &&
        ['PARADERO', 'BARRIO', 'PARROQUIA', 'MERCADO', 'SECTOR', 'REFERENCIA'].includes(tipoPunto.toUpperCase())
          ? tipoPunto.toUpperCase()
          : 'PARADERO';
      const sectorTxt = typeof sector === 'string' && sector.trim() ? texto(sector, 100) : null;
      const dirTxt = typeof direccion === 'string' && direccion.trim() ? texto(direccion, 200) : null;
      const refTxt = typeof referencia === 'string' && referencia.trim() ? texto(referencia, 200) : null;

      const paradero = await contexto(req, async (db) => {
        const { id } = await ambito(db, req, 'operacion.admin');
        const resultado = await db.query<{ id: string }>(
          'SELECT transporte.registrar_paradero_local($1,$2,$3,$4,$5,$6,$7) AS id',
          [id, canton, nombreParadero, tipo, sectorTxt, dirTxt, refTxt],
        );
        const termId = resultado.rows[0].id;
        const terminal = (
          await db.query(
            `SELECT t.id,t.nombre,c.id ciudad_id,c.nombre ciudad,c.provincia,t.direccion,coalesce(t.tipo_punto,'TERMINAL') tipo_punto,t.sector,t.referencia,t.cooperativa_id
             FROM transporte.terminales t JOIN transporte.ciudades c ON c.id=t.ciudad_id WHERE t.id=$1`,
            [termId],
          )
        ).rows[0];
        return { id: termId, terminal, mensaje: 'Paradero registrado. Ya puedes seleccionarlo en la frecuencia.' };
      });
      res.status(201).json(paradero);
    } catch (error) {
      next(error);
    }
  });

  router.put('/frecuencias', async (req, res, next) => {
    try {
      res.json(
        await contexto(req, async (db) => {
          const { id: c } = await ambito(db, req, 'operacion.admin');
          const d = req.body;
          const ps = paradas(d.paradas);
          const resolucion = texto(d.resolucion);
          const h = hora(d.hora);
          const rawCodigo = typeof d.codigo === 'string' ? d.codigo.trim() : '';
          let codigo = rawCodigo ? texto(rawCodigo, 50) : '';
          if (!codigo) {
            const seq =
              (await db.query(`SELECT count(*)::int + 1 AS sig FROM transporte.frecuencias WHERE cooperativa_id=$1`, [c]))
                .rows[0]?.sig ?? 1;
            codigo = `FRE-${String(seq).padStart(3, '0')}`;
          }
          exigir(d.tipo === 'DIRECTO' || d.tipo === 'CON_PARADAS', 'Selecciona un tipo de viaje.');
          exigir(typeof d.activa === 'boolean', 'Selecciona el estado.');
          exigir(d.tipo !== 'DIRECTO' || ps.length === 2, 'Una frecuencia directa solo tiene origen y destino.');
          exigir(Array.isArray(d.grupos) && d.grupos.length > 0 && d.grupos.length <= 50, 'Habilita al menos un grupo de buses.');
          const gs = [...new Set<string>(d.grupos.map(uuid))];
          exigir(
            (await db.query('SELECT id FROM transporte.grupos_bus WHERE cooperativa_id=$1 AND activo AND id=ANY($2::uuid[])', [c, gs]))
              .rowCount === gs.length,
            'Los grupos deben estar activos y pertenecer a esta cooperativa.',
          );
          exigir(
            (
              await db.query(
                'SELECT id FROM transporte.terminales WHERE activa AND id=ANY($1::uuid[]) AND (cooperativa_id IS NULL OR cooperativa_id=$2)',
                [ps.map((p) => uuid(p.terminalId)), c],
              )
            ).rowCount === ps.length,
            'Las terminales y paraderos deben estar activos y disponibles para esta cooperativa.',
          );

          const insertarParadas = async (rutaId: string) => {
            await db.query(
              `INSERT INTO transporte.ruta_paradas(cooperativa_id,ruta_id,terminal_id,orden,minutos_desde_origen)
               SELECT $1,$2,u.tid,u.orden,u.minutos
               FROM unnest($3::uuid[],$4::int[],$5::int[]) AS u(tid,orden,minutos)`,
              [c, rutaId, ps.map((p) => p.terminalId), ps.map((_, idx) => idx), ps.map((p) => p.minutos)],
            );
          };

          let id = d.id ? uuid(d.id) : null;
          let rutaId: string;
          if (id) {
            const f = await versionFrecuencia(db, c, id, d.version);
            rutaId = f.ruta_id;
            const usadas = (await db.query('SELECT 1 FROM transporte.viajes WHERE frecuencia_id=$1 LIMIT 1', [id])).rowCount;
            const old = (
              await db.query(
                'SELECT terminal_id AS "terminalId",minutos_desde_origen AS minutos FROM transporte.ruta_paradas WHERE ruta_id=$1 ORDER BY orden',
                [rutaId],
              )
            ).rows;
            if (usadas && (JSON.stringify(old) !== JSON.stringify(ps) || f.hora_salida.slice(0, 5) !== h || f.tipo_viaje !== d.tipo)) {
              throw new ErrorOperacion(409, 'La frecuencia ya tiene viajes. Crea otra para cambiar su ruta, horarios o paradas y conservar el historial.');
            }
            if (!usadas && JSON.stringify(old) !== JSON.stringify(ps)) {
              exigir(
                !(await db.query('SELECT 1 FROM transporte.tarifas WHERE frecuencia_id=$1 LIMIT 1', [id])).rowCount,
                'La frecuencia ya tiene tarifas. Crea otra para cambiar sus paradas sin alterar los tramos existentes.',
              );
              const nombre = (
                await db.query(
                  `SELECT string_agg(ci.nombre,' → ' ORDER BY p.orden) nombre FROM unnest($1::uuid[]) WITH ORDINALITY p(id,orden) JOIN transporte.terminales t ON t.id=p.id JOIN transporte.ciudades ci ON ci.id=t.ciudad_id`,
                  [[ps[0].terminalId, ps[ps.length - 1].terminalId]],
                )
              ).rows[0].nombre;
              rutaId = (await db.query('INSERT INTO transporte.rutas(cooperativa_id,nombre)VALUES($1,$2)RETURNING id', [c, nombre])).rows[0].id;
              await insertarParadas(rutaId);
            }
            await db.query(
              'UPDATE transporte.frecuencias SET codigo=$2,hora_salida=$3,resolucion_ant=$4,tipo_viaje=$5,activa=$6,ruta_id=$7,version=version+1,updated_at=now() WHERE id=$1',
              [id, codigo, h, resolucion, d.tipo, d.activa, rutaId],
            );
            const incompatibles = (
              await db.query(
                `SELECT 1 FROM transporte.viajes v JOIN transporte.buses b ON b.id=v.bus_id WHERE v.frecuencia_id=$1 AND v.estado IN('BORRADOR','PUBLICADO','EN_RUTA') AND NOT(b.grupo_id=ANY($2::uuid[])) LIMIT 1`,
                [id, gs],
              )
            ).rowCount;
            exigir(!incompatibles, 'Hay viajes asignados a un grupo que intentas quitar.');
            await db.query('DELETE FROM transporte.frecuencia_grupo WHERE frecuencia_id=$1', [id]);
          } else {
            const nombre = (
              await db.query(
                `SELECT string_agg(c.nombre,' → ' ORDER BY p.orden) nombre FROM unnest($1::uuid[]) WITH ORDINALITY p(id,orden) JOIN transporte.terminales t ON t.id=p.id JOIN transporte.ciudades c ON c.id=t.ciudad_id`,
                [[ps[0].terminalId, ps[ps.length - 1].terminalId]],
              )
            ).rows[0].nombre;
            rutaId = (await db.query('INSERT INTO transporte.rutas(cooperativa_id,nombre) VALUES($1,$2) RETURNING id', [c, nombre])).rows[0].id;
            await insertarParadas(rutaId);
            id = (
              await db.query(
                'INSERT INTO transporte.frecuencias(cooperativa_id,ruta_id,codigo,hora_salida,resolucion_ant,tipo_viaje,activa) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id',
                [c, rutaId, codigo, h, resolucion, d.tipo, d.activa],
              )
            ).rows[0].id;
          }

          await db.query(
            `INSERT INTO transporte.frecuencia_grupo(cooperativa_id,frecuencia_id,grupo_id)
             SELECT $1,$2,u.gid FROM unnest($3::uuid[]) AS u(gid)`,
            [c, id, gs],
          );

          if (d.costoBaseCentavos !== undefined && d.costoBaseCentavos !== null) {
            const puedeTarifas = (await db.query("SELECT transporte.puede('tarifas.admin',$1) ok", [c])).rows[0]?.ok;
            if (puedeTarifas) {
              const costoBase = entero(d.costoBaseCentavos, 1);
              const recargoVip =
                d.recargoVipPct === undefined || d.recargoVipPct === null
                  ? 60
                  : Math.max(0, Math.min(500, Number(d.recargoVipPct) || 0));
              const costoVip = Math.max(costoBase, Math.round(costoBase * (1 + recargoVip / 100)));
              const destinoOrden = ps.length - 1;
              const hoyEcuador = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });

              const [clasesRows, impRows] = await consultarLote(db, [
                { sql: "SELECT id,codigo FROM transporte.clases_asiento WHERE codigo IN ('NORMAL','VIP')", valores: [] },
                { sql: "SELECT id FROM transporte.impuestos WHERE activo AND concepto='TRANSPORTE_TERRESTRE' ORDER BY puntos_base ASC LIMIT 1", valores: [] },
              ]);
              const claseNormalId = clasesRows.find((x) => x.codigo === 'NORMAL')?.id as string | undefined;
              const claseVipId = clasesRows.find((x) => x.codigo === 'VIP')?.id as string | undefined;
              const impuestoId = impRows[0]?.id as string | undefined;

              if (impuestoId && (claseNormalId || claseVipId)) {
                const pares: { gid: string; cid: string; precio: number }[] = [];
                for (const gid of gs) {
                  if (claseNormalId) pares.push({ gid, cid: claseNormalId, precio: costoBase });
                  if (claseVipId) pares.push({ gid, cid: claseVipId, precio: costoVip });
                }
                const claseIds = [claseNormalId, claseVipId].filter((x): x is string => Boolean(x));
                await db.query(
                  `UPDATE transporte.tarifas
                   SET activa=false,updated_at=now()
                   WHERE cooperativa_id=$1 AND frecuencia_id=$2
                     AND grupo_id=ANY($3::uuid[]) AND clase_id=ANY($4::uuid[])
                     AND origen_orden=0 AND destino_orden=$5
                     AND activa AND vigencia && daterange($6::date,NULL,'[)')`,
                  [c, id, gs, claseIds, destinoOrden, hoyEcuador],
                );
                await db.query(
                  `INSERT INTO transporte.tarifas(
                     cooperativa_id,frecuencia_id,grupo_id,clase_id,origen_orden,destino_orden,
                     precio_centavos,servicio_centavos,impuesto_id,impuesto_servicio_id,vigencia
                   )
                   SELECT $1,$2,u.gid,u.cid,0,$3,u.precio,0,$4,NULL,daterange($5::date,NULL,'[)')
                   FROM unnest($6::uuid[],$7::uuid[],$8::int[]) AS u(gid,cid,precio)`,
                  [
                    c,
                    id,
                    destinoOrden,
                    impuestoId,
                    hoyEcuador,
                    pares.map((p) => p.gid),
                    pares.map((p) => p.cid),
                    pares.map((p) => p.precio),
                  ],
                );
              }
            }
          }

          const frecuencia = (await db.query(`${CONSULTA_FRECUENCIA_DETALLE} WHERE f.id=$1`, [id])).rows[0];
          invalidarCacheCatalogos();
          return { id, frecuencia, mensaje: 'Frecuencia y paradas guardadas.' };
        }),
      );
    } catch (e) {
      next(e);
    }
  });

  router.put('/tarifas', async (req, res, next) => {
    try {
      res.json(
        await contexto(req, async (db) => {
          const { id: c } = await ambito(db, req, 'tarifas.admin');
          const r = await guardarTarifas(db, c, req.body);
          invalidarCacheCatalogos();
          return r;
        }),
      );
    } catch (e) {
      next(e);
    }
  });

  router.put('/beneficios', async (req, res, next) => {
    try {
      res.json(
        await contexto(req, async (db) => {
          const { id: c } = await ambito(db, req, 'tarifas.admin');
          return guardarBeneficio(db, c, req.body);
        }),
      );
    } catch (e) {
      next(e);
    }
  });

  router.put('/configuracion-tarifas', async (req, res, next) => {
    try {
      res.json(
        await contexto(req, async (db) => {
          const { id: c } = await ambito(db, req, 'tarifas.admin');
          const d = req.body;
          exigir(Array.isArray(d.tarifas) && Array.isArray(d.beneficios) && d.beneficios.length <= 3, 'Configuración no válida.');
          exigir(d.tarifas.length + d.beneficios.length > 0, 'No hay cambios que guardar.');
          if (d.tarifas.length) await guardarTarifas(db, c, d);
          for (const b of d.beneficios) await guardarBeneficio(db, c, b);
          invalidarCacheCatalogos();
          return { mensaje: 'Configuración guardada. Las compras confirmadas conservan sus importes.' };
        }),
      );
    } catch (e) {
      next(e);
    }
  });

  router.post('/propuestas', async (req, res, next) => {
    try {
      res.json(
        await contexto(req, async (db) => {
          const { id: c } = await ambito(db, req, 'operacion.admin');
          const r = rango(req.body?.desde, req.body?.hasta);
          exigir(Date.parse(r.desde + 'T00:00:00-05:00') > Date.now() - 86400000, 'La propuesta debe comenzar hoy o después.');

          const grupoRaw = req.body?.grupoId;
          const grupoId = grupoRaw && grupoRaw !== 'TODOS' ? uuid(grupoRaw) : null;
          const permitirMezclaGrupos = req.body?.permitirMezclaGrupos === true || grupoRaw === 'TODOS';

          const data = await catalogo(db, c, r.desde, r.hasta, 'planificacion');
          const viajesVentana = (
            await db.query(
              `SELECT bus_id,frecuencia_id,conductor_id,conductor_secundario_id,salida,liberacion_bus,to_char(salida AT TIME ZONE 'America/Guayaquil','YYYY-MM-DD') fecha
               FROM transporte.viajes
               WHERE cooperativa_id=$1
                 AND estado IN ('BORRADOR','PUBLICADO','EN_RUTA','FINALIZADO')
                 AND NOT (estado='BORRADOR' AND salida<=now())
                 AND salida >= ($2::date - 14) AT TIME ZONE 'America/Guayaquil'
                 AND salida < ($3::date + 1) AT TIME ZONE 'America/Guayaquil'`,
              [c, r.desde, r.hasta],
            )
          ).rows;
          const reglas = normalizarReglasJornada(data.cooperativa);

          const fechasExistentesPorBus = new Map<string, Set<string>>();
          for (const j of data.jornadasHistoricas as { bus_id: string; fecha: string }[]) {
            if (!fechasExistentesPorBus.has(j.bus_id)) fechasExistentesPorBus.set(j.bus_id, new Set());
            fechasExistentesPorBus.get(j.bus_id)!.add(j.fecha);
          }

          const busesActivos = data.buses.filter(
            (b): b is { id: string; unidad: string; grupo_id: string; plano_id: string } =>
              Boolean(b.activo && b.plano_id && (!grupoId || b.grupo_id === grupoId)),
          );
          const descansosPorGrupo = new Map<string, Set<number>>();
          for (const g of data.grupos) {
            descansosPorGrupo.set(g.id, new Set((g.descanso ?? []).map(Number)));
          }
          const frecuenciasObjetivo = data.frecuencias
            .filter((f) => f.activa && (!grupoId || f.grupos.includes(grupoId)))
            .map((f) => ({
              id: f.id as string,
              codigo: f.codigo as string,
              hora: f.hora as string,
              duracion: Number(f.paradas.at(-1)?.minutos ?? 0),
              grupos: f.grupos as string[],
            }));

          const inicioRangoMs = Date.parse(r.desde + 'T00:00:00-05:00');
          const conflictosEnRango = viajesVentana.filter(
            (v) => v.fecha >= r.desde || Date.parse(v.liberacion_bus) > inicioRangoMs,
          );

          const freqIdsSet = new Set(frecuenciasObjetivo.map((f) => f.id));
          const busIdsSet = new Set(busesActivos.map((b) => b.id));
          const previasCompatibles = viajesVentana.filter(
            (v) => v.fecha < r.desde && freqIdsSet.has(v.frecuencia_id) && busIdsSet.has(v.bus_id),
          );
          const ultimoDiaFecha = previasCompatibles.reduce(
            (max, v) => (v.fecha > max ? v.fecha : max),
            '',
          );
          let ultimoDiaPrevio: {
            fecha: string;
            porFrecuencia: Map<string, string>;
            ultimaFechaPorBus: Map<string, string>;
          } | null = null;
          if (ultimoDiaFecha) {
            const porFrecuencia = new Map<string, string>();
            for (const v of previasCompatibles) {
              if (v.fecha === ultimoDiaFecha) porFrecuencia.set(v.frecuencia_id, v.bus_id);
            }
            const ultimaFechaPorBus = new Map<string, string>();
            for (const [bid, fset] of fechasExistentesPorBus) {
              let maxF = '';
              for (const f of fset) {
                if (f <= ultimoDiaFecha && f > maxF) maxF = f;
              }
              if (maxF) ultimaFechaPorBus.set(bid, maxF);
            }
            ultimoDiaPrevio = { fecha: ultimoDiaFecha, porFrecuencia, ultimaFechaPorBus };
          }

          const dias: string[] = [];
          for (let diaMs = Date.parse(r.desde + 'T12:00:00Z'); diaMs <= Date.parse(r.hasta + 'T12:00:00Z'); diaMs += MS_DIA) {
            dias.push(new Date(diaMs).toISOString().slice(0, 10));
          }

          const { propuestas, avisos, paradasPorDia } = planificarRotacionEscalonada({
            dias,
            frecuencias: frecuenciasObjetivo,
            buses: busesActivos,
            reglas,
            fechasExistentesPorBus,
            conflictos: conflictosEnRango,
            indisponibilidades: data.indisponibilidades,
            descansosPorGrupo,
            permitirMezclaGrupos,
            grupoId,
            ultimoDiaPrevio,
          });
          exigir(propuestas.length <= 100, 'Reduce el intervalo para generar como máximo 100 asignaciones.');

          const busesTitularPorId = new Map<string, { p: string | null; s: string | null }>(
            data.buses.map((b: any) => [b.id, { p: b.conductor_principal_id ?? null, s: b.conductor_secundario_id ?? null }]),
          );
          const conductoresActivosSet = new Set<string>(data.conductores.map((x: any) => x.id));
          const intervalosOcupadosPorConductor = new Map<string, Array<{ ini: number; fin: number }>>();
          const registrarIntervalo = (cid: string | null | undefined, ini: number, fin: number) => {
            if (!cid) return;
            const arr = intervalosOcupadosPorConductor.get(cid) ?? [];
            arr.push({ ini, fin });
            intervalosOcupadosPorConductor.set(cid, arr);
          };
          for (const v of conflictosEnRango) {
            const ini = Date.parse(v.salida), fin = Date.parse(v.liberacion_bus);
            registrarIntervalo(v.conductor_id, ini, fin);
            registrarIntervalo(v.conductor_secundario_id, ini, fin);
          }
          for (const ind of (data.indisponibilidadesConductor ?? []) as any[]) {
            registrarIntervalo(ind.conductor_id, Date.parse(ind.desde), Date.parse(ind.hasta));
          }
          const conductorDisponibleParaSlot = (cid: string | null, ini: number, fin: number): string | null => {
            if (!cid || !conductoresActivosSet.has(cid)) return null;
            const listaOcupado = intervalosOcupadosPorConductor.get(cid) ?? [];
            if (listaOcupado.some((rango) => haySolapeMs(rango.ini, rango.fin, ini, fin))) return null;
            return cid;
          };
          const propuestasConTripulacion = propuestas.map((prop: any) => {
            const tit = busesTitularPorId.get(prop.busId);
            const ini = Date.parse(prop.salida), fin = Date.parse(prop.liberacion);
            const principal = conductorDisponibleParaSlot(tit?.p ?? null, ini, fin);
            if (principal) registrarIntervalo(principal, ini, fin);
            const secundario = conductorDisponibleParaSlot(tit?.s && tit.s !== principal ? tit.s : null, ini, fin);
            if (secundario) registrarIntervalo(secundario, ini, fin);
            return { ...prop, conductorId: principal, conductorSecundarioId: secundario };
          });

          return { propuestas: propuestasConTripulacion, avisos, paradasPorDia, reglas };
        }),
      );
    } catch (e) {
      next(e);
    }
  });

  router.put('/asignaciones', async (req, res, next) => {
    try {
      const resultado = await contexto(req, async (db) => {
        const { id: cooperativaId } = await ambito(db, req, 'operacion.admin');
        const lista = req.body?.asignaciones;
        const permitirMezclaGrupos = req.body?.permitirMezclaGrupos === true;
        exigir(Array.isArray(lista) && lista.length > 0 && lista.length <= 100, 'Selecciona entre una y 100 asignaciones.');

        const existentes = new Set<string>();
        const normalizadas = lista.map((entrada: any) => {
          exigir(entrada && typeof entrada === 'object', 'Selecciona asignaciones válidas.');
          const id = entrada.id ? uuid(entrada.id) : null;
          if (id) {
            exigir(!existentes.has(id), 'No repitas un borrador en el mismo lote.');
            existentes.add(id);
          }
          return {
            id,
            version: entrada.version,
            dia: fecha(entrada.fecha),
            frecuenciaId: uuid(entrada.frecuenciaId),
            busId: uuid(entrada.busId),
            conductor: entrada.conductorId ? uuid(entrada.conductorId) : null,
            conductorSecundario: entrada.conductorSecundarioId ? uuid(entrada.conductorSecundarioId) : null,
            heredarTripulacion: entrada.heredarTripulacion === true && entrada.conductorId === undefined && entrada.conductorSecundarioId === undefined,
          };
        });

        const editIds = normalizadas.filter((x) => x.id).map((x) => x.id as string);
        const uniqueBusIds = [...new Set(normalizadas.map((x) => x.busId))];
        const uniqueFreqIds = [...new Set(normalizadas.map((x) => x.frecuenciaId))];
        const uniqueConductoresDirectos = [
          ...new Set(
            normalizadas
              .flatMap((x) => [x.conductor, x.conductorSecundario])
              .filter((x): x is string => Boolean(x)),
          ),
        ];

        if (editIds.length) {
          const borradoresLockedRes = await db.query(
            `SELECT id,estado,version FROM transporte.viajes WHERE cooperativa_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE`,
            [cooperativaId, editIds],
          );
          const borradoresPorId = new Map<string, any>(borradoresLockedRes.rows.map((r) => [r.id, r]));
          for (const item of normalizadas) {
            if (!item.id) continue;
            const v = borradoresPorId.get(item.id);
            if (!v) throw new ErrorOperacion(404, 'Asignación no disponible.');
            if (v.version !== item.version) throw new ErrorOperacion(409, 'La asignación cambió. Recarga la planificación.');
            exigir(v.estado === 'BORRADOR', 'Solo se puede editar una asignación en borrador.');
          }
        }

        const fechasOrdenadas = normalizadas.map((x) => x.dia).sort();
        const minVentana = sumarDiasIso(fechasOrdenadas[0], -45);
        const maxVentana = sumarDiasIso(fechasOrdenadas[fechasOrdenadas.length - 1], 45);

        const [
          configRows,
          busesCoopRows,
          frecRows,
          planosRows,
          freqGrupoRows,
          descansoRows,
          indispRows,
          indispConductorRows,
          viajesVentanaRows,
          conductoresRows,
        ] = await consultarLote(db, [
          {
            sql: `SELECT max_dias_trabajo_continuo,dias_descanso_obligatorio,dias_parada_programada
                  FROM transporte.config_cooperativa WHERE cooperativa_id=$1`,
            valores: [cooperativaId],
          },
          {
            sql: `SELECT b.id,b.unidad,b.activo,b.grupo_id,b.conductor_principal_id,b.conductor_secundario_id,
                  EXISTS(SELECT 1 FROM transporte.planos p WHERE p.bus_id=b.id AND p.publicado AND EXISTS(SELECT 1 FROM transporte.plano_celdas pc WHERE pc.plano_id=p.id AND pc.tipo='ASIENTO' AND pc.activa)) tiene_plano
                  FROM transporte.buses b WHERE b.cooperativa_id=$1`,
            valores: [cooperativaId],
          },
          {
            sql: `SELECT f.id,f.activa,to_char(f.hora_salida,'HH24:MI') hora,
                  (SELECT max(minutos_desde_origen)::int FROM transporte.ruta_paradas p WHERE p.ruta_id=f.ruta_id) duracion
                  FROM transporte.frecuencias f WHERE f.cooperativa_id=$1 AND f.id=ANY($2::uuid[])`,
            valores: [cooperativaId, uniqueFreqIds],
          },
          {
            sql: `SELECT DISTINCT ON (p.bus_id) p.bus_id, p.id
                  FROM transporte.planos p
                  WHERE p.bus_id=ANY($1::uuid[]) AND p.publicado
                    AND EXISTS(SELECT 1 FROM transporte.plano_celdas pc WHERE pc.plano_id=p.id AND pc.tipo='ASIENTO' AND pc.activa)
                  ORDER BY p.bus_id, p.numero_version DESC`,
            valores: [uniqueBusIds],
          },
          {
            sql: `SELECT frecuencia_id,grupo_id FROM transporte.frecuencia_grupo WHERE frecuencia_id=ANY($1::uuid[])`,
            valores: [uniqueFreqIds],
          },
          {
            sql: `SELECT dp.grupo_id,dp.dia_iso FROM transporte.grupo_dias_parada dp
                  JOIN transporte.grupos_bus gb ON gb.id=dp.grupo_id WHERE gb.cooperativa_id=$1`,
            valores: [cooperativaId],
          },
          {
            sql: `SELECT bus_id,desde,hasta FROM transporte.indisponibilidades_bus
                  WHERE bus_id=ANY($1::uuid[]) AND hasta >= $2::date AND desde < ($3::date + 1)`,
            valores: [uniqueBusIds, fechasOrdenadas[0], fechasOrdenadas[fechasOrdenadas.length - 1]],
          },
          {
            sql: `SELECT conductor_id,desde,hasta FROM transporte.indisponibilidades_conductor
                  WHERE cooperativa_id=$1 AND hasta >= $2::date AND desde < ($3::date + 1)`,
            valores: [cooperativaId, fechasOrdenadas[0], fechasOrdenadas[fechasOrdenadas.length - 1]],
          },
          {
            sql: `SELECT id,frecuencia_id,bus_id,conductor_id,conductor_secundario_id,salida,liberacion_bus,
                  to_char(salida AT TIME ZONE 'America/Guayaquil','YYYY-MM-DD') fecha
                  FROM transporte.viajes
                  WHERE cooperativa_id=$1
                    AND estado IN ('BORRADOR','PUBLICADO','EN_RUTA','FINALIZADO')
                    AND NOT (estado='BORRADOR' AND salida<=now())
                    AND NOT (id=ANY($2::uuid[]))
                    AND (salida AT TIME ZONE 'America/Guayaquil')::date BETWEEN $3::date AND $4::date`,
            valores: [cooperativaId, editIds, minVentana, maxVentana],
          },
          {
            sql: `SELECT DISTINCT m.usuario_id id FROM transporte.membresias m
                  JOIN transporte.roles r ON r.id=m.rol_id JOIN transporte.usuarios u ON u.id=m.usuario_id
                  WHERE m.cooperativa_id=$1 AND m.activa AND u.activo AND r.codigo='PERSONAL_BUS'`,
            valores: [cooperativaId],
          },
        ]);
        void uniqueConductoresDirectos;

        const busesPorId = new Map<string, any>(busesCoopRows.map((r) => [r.id, r]));
        const totalBusesActivosConPlano = busesCoopRows.filter((b) => b.activo && b.tiene_plano).length;

        const reglas = normalizarReglasJornada(configRows[0] as any);
        const frecPorId = new Map<string, any>(frecRows.map((f) => [f.id, f]));
        const planoPorBus = new Map<string, string>(planosRows.map((p) => [p.bus_id, p.id]));
        const freqGrupos = new Set<string>(freqGrupoRows.map((x) => `${x.frecuencia_id}::${x.grupo_id}`));
        const descansosPorGrupo = new Map<string, Set<number>>();
        for (const r of descansoRows) {
          if (!descansosPorGrupo.has(r.grupo_id)) descansosPorGrupo.set(r.grupo_id, new Set());
          descansosPorGrupo.get(r.grupo_id)!.add(Number(r.dia_iso));
        }
        const conductoresValidos = new Set<string>(conductoresRows.map((x) => x.id));

        const mezclaPendiente = new Map<string, { frecuenciaId: string; grupoId: string }>();
        const verificadas: Array<{
          id: string | null;
          dia: string;
          frecuenciaId: string;
          busId: string;
          conductor: string | null;
          conductorSecundario: string | null;
          planoId: string;
          salida: string;
          llegada: string;
          liberacion: string;
        }> = [];

        const ahoraMs = Date.now();
        for (const item of normalizadas) {
          const f = frecPorId.get(item.frecuenciaId);
          const b = busesPorId.get(item.busId);
          exigir(f?.activa && b?.activo, 'Selecciona una frecuencia y un bus activos de tu cooperativa.');
          exigir(f.duracion > 0, 'Define los tiempos de las paradas antes de planificar.');

          const tiempos = calcularSalidaLlegadaLiberacion(item.dia, f.hora, Number(f.duracion));
          exigir(tiempos.salidaMs > ahoraMs, 'La salida debe estar en el futuro.');

          const fgKey = `${item.frecuenciaId}::${b.grupo_id}`;
          if (!freqGrupos.has(fgKey)) {
            if (permitirMezclaGrupos) {
              mezclaPendiente.set(fgKey, { frecuenciaId: item.frecuenciaId, grupoId: b.grupo_id });
            } else {
              throw new ErrorOperacion(422, 'El grupo del bus no está habilitado para esta frecuencia.');
            }
          }

          const planoId = planoPorBus.get(item.busId);
          exigir(planoId, 'El bus necesita un plano publicado con asientos.');

          const diaIso = new Date(`${item.dia}T12:00:00Z`).getUTCDay() || 7;
          exigir(!descansosPorGrupo.get(b.grupo_id)?.has(diaIso), 'El grupo del bus está en parada ese día.');

          const busIndisponible = indispRows.some(
            (i) =>
              i.bus_id === item.busId &&
              haySolapeMs(Date.parse(i.desde), Date.parse(i.hasta), tiempos.salidaMs, tiempos.liberacionMs),
          );
          exigir(!busIndisponible, 'El bus está indisponible en ese horario.');

          const viajeConflicto = viajesVentanaRows.some(
            (v) =>
              (v.frecuencia_id === item.frecuenciaId && v.fecha === item.dia) ||
              (v.bus_id === item.busId &&
                haySolapeMs(Date.parse(v.salida), Date.parse(v.liberacion_bus), tiempos.salidaMs, tiempos.liberacionMs)),
          );
          exigir(!viajeConflicto, 'Ya existe una salida de esa frecuencia o un horario ocupado para el bus (incluye 30 minutos de margen).');

          const conductorFinal = item.heredarTripulacion ? (b.conductor_principal_id ?? null) : item.conductor;
          const conductorSecFinal = item.heredarTripulacion ? (b.conductor_secundario_id ?? null) : item.conductorSecundario;

          validarTripulacionViaje(
            conductorFinal,
            conductorSecFinal,
            conductoresValidos,
            indispConductorRows as any[],
            viajesVentanaRows as any[],
            tiempos.salidaMs,
            tiempos.liberacionMs,
          );

          verificadas.push({
            id: item.id,
            dia: item.dia,
            frecuenciaId: item.frecuenciaId,
            busId: item.busId,
            conductor: conductorFinal,
            conductorSecundario: conductorSecFinal,
            planoId: planoId!,
            salida: tiempos.salida,
            llegada: tiempos.llegada,
            liberacion: tiempos.liberacion,
          });
        }

        detectarConflictosEnLote(verificadas);

        // Regla configurable de días seguidos y descanso obligatorio (por defecto 5 / 2).
        const fechasExistentesPorBus = new Map<string, Set<string>>();
        for (const v of viajesVentanaRows) {
          if (!fechasExistentesPorBus.has(v.bus_id)) fechasExistentesPorBus.set(v.bus_id, new Set());
          fechasExistentesPorBus.get(v.bus_id)!.add(v.fecha);
        }
        const nuevasPorBus = new Map<string, Set<string>>();
        const etiquetasBus = new Map<string, string>();
        for (const v of verificadas) {
          if (!nuevasPorBus.has(v.busId)) nuevasPorBus.set(v.busId, new Set());
          nuevasPorBus.get(v.busId)!.add(v.dia);
          const b = busesPorId.get(v.busId);
          if (b) etiquetasBus.set(v.busId, `Bus ${b.unidad}`);
        }
        validarJornadasBuses(fechasExistentesPorBus, nuevasPorBus, etiquetasBus, reglas);

        const fechasAfectadas = new Set(verificadas.map((v) => v.dia));
        const operandoPorDia = new Map<string, Set<string>>();
        for (const d of fechasAfectadas) operandoPorDia.set(d, new Set());
        for (const v of viajesVentanaRows) {
          if (fechasAfectadas.has(v.fecha)) operandoPorDia.get(v.fecha)!.add(v.bus_id);
        }
        for (const v of verificadas) operandoPorDia.get(v.dia)!.add(v.busId);
        validarParadasDiarias(operandoPorDia, totalBusesActivosConPlano, reglas);

        if (mezclaPendiente.size > 0) {
          const pares = [...mezclaPendiente.values()];
          await db.query(
            `INSERT INTO transporte.frecuencia_grupo(cooperativa_id,frecuencia_id,grupo_id)
             SELECT $1,u.fid,u.gid FROM unnest($2::uuid[],$3::uuid[]) AS u(fid,gid)
             ON CONFLICT DO NOTHING`,
            [cooperativaId, pares.map((p) => p.frecuenciaId), pares.map((p) => p.grupoId)],
          );
        }

        const updates = verificadas.filter((v) => v.id !== null);
        const inserts = verificadas.filter((v) => v.id === null);
        const viajesPorClave = new Map<string, any>();

        const SELECT_VIAJE_FILA = `id,frecuencia_id,bus_id,plano_id,conductor_id,conductor_secundario_id,estado,version,salida,llegada,liberacion_bus,
          to_char(salida AT TIME ZONE 'America/Guayaquil','YYYY-MM-DD') fecha,
          to_char(salida AT TIME ZONE 'America/Guayaquil','HH24:MI') hora`;

        let guardadasRows: any[] = [];
        if (updates.length > 0 && inserts.length > 0) {
          guardadasRows = (
            await db.query(
              `WITH upd AS (
                 UPDATE transporte.viajes v
                 SET frecuencia_id=u.fid,bus_id=u.bid,plano_id=u.pid,salida=u.salida,llegada=u.llegada,
                     liberacion_bus=u.lib,conductor_id=u.cid,conductor_secundario_id=u.csid,version=v.version+1,updated_at=now()
                 FROM unnest($2::uuid[],$3::uuid[],$4::uuid[],$5::uuid[],$6::timestamptz[],$7::timestamptz[],$8::timestamptz[],$9::uuid[],$10::uuid[])
                   AS u(id,fid,bid,pid,salida,llegada,lib,cid,csid)
                 WHERE v.id=u.id AND v.cooperativa_id=$1
                 RETURNING ${SELECT_VIAJE_FILA}
               ),
               ins AS (
                 INSERT INTO transporte.viajes(cooperativa_id,frecuencia_id,bus_id,plano_id,salida,llegada,liberacion_bus,conductor_id,conductor_secundario_id)
                 SELECT $1,u.fid,u.bid,u.pid,u.salida,u.llegada,u.lib,u.cid,u.csid
                 FROM unnest($11::uuid[],$12::uuid[],$13::uuid[],$14::timestamptz[],$15::timestamptz[],$16::timestamptz[],$17::uuid[],$18::uuid[])
                   AS u(fid,bid,pid,salida,llegada,lib,cid,csid)
                 RETURNING ${SELECT_VIAJE_FILA}
               )
               SELECT * FROM upd UNION ALL SELECT * FROM ins`,
              [
                cooperativaId,
                updates.map((x) => x.id),
                updates.map((x) => x.frecuenciaId),
                updates.map((x) => x.busId),
                updates.map((x) => x.planoId),
                updates.map((x) => x.salida),
                updates.map((x) => x.llegada),
                updates.map((x) => x.liberacion),
                updates.map((x) => x.conductor),
                updates.map((x) => x.conductorSecundario),
                inserts.map((x) => x.frecuenciaId),
                inserts.map((x) => x.busId),
                inserts.map((x) => x.planoId),
                inserts.map((x) => x.salida),
                inserts.map((x) => x.llegada),
                inserts.map((x) => x.liberacion),
                inserts.map((x) => x.conductor),
                inserts.map((x) => x.conductorSecundario),
              ],
            )
          ).rows;
        } else if (updates.length > 0) {
          guardadasRows = (
            await db.query(
              `UPDATE transporte.viajes v
               SET frecuencia_id=u.fid,bus_id=u.bid,plano_id=u.pid,salida=u.salida,llegada=u.llegada,
                   liberacion_bus=u.lib,conductor_id=u.cid,conductor_secundario_id=u.csid,version=v.version+1,updated_at=now()
               FROM unnest($2::uuid[],$3::uuid[],$4::uuid[],$5::uuid[],$6::timestamptz[],$7::timestamptz[],$8::timestamptz[],$9::uuid[],$10::uuid[])
                 AS u(id,fid,bid,pid,salida,llegada,lib,cid,csid)
               WHERE v.id=u.id AND v.cooperativa_id=$1
               RETURNING ${SELECT_VIAJE_FILA}`,
              [
                cooperativaId,
                updates.map((x) => x.id),
                updates.map((x) => x.frecuenciaId),
                updates.map((x) => x.busId),
                updates.map((x) => x.planoId),
                updates.map((x) => x.salida),
                updates.map((x) => x.llegada),
                updates.map((x) => x.liberacion),
                updates.map((x) => x.conductor),
                updates.map((x) => x.conductorSecundario),
              ],
            )
          ).rows;
        } else if (inserts.length > 0) {
          guardadasRows = (
            await db.query(
              `INSERT INTO transporte.viajes(cooperativa_id,frecuencia_id,bus_id,plano_id,salida,llegada,liberacion_bus,conductor_id,conductor_secundario_id)
               SELECT $1,u.fid,u.bid,u.pid,u.salida,u.llegada,u.lib,u.cid,u.csid
               FROM unnest($2::uuid[],$3::uuid[],$4::uuid[],$5::timestamptz[],$6::timestamptz[],$7::timestamptz[],$8::uuid[],$9::uuid[])
                 AS u(fid,bid,pid,salida,llegada,lib,cid,csid)
               RETURNING ${SELECT_VIAJE_FILA}`,
              [
                cooperativaId,
                inserts.map((x) => x.frecuenciaId),
                inserts.map((x) => x.busId),
                inserts.map((x) => x.planoId),
                inserts.map((x) => x.salida),
                inserts.map((x) => x.llegada),
                inserts.map((x) => x.liberacion),
                inserts.map((x) => x.conductor),
                inserts.map((x) => x.conductorSecundario),
              ],
            )
          ).rows;
        }
        for (const row of guardadasRows) viajesPorClave.set(`${row.fecha}::${row.frecuencia_id}`, row);

        const viajesOrdenados = verificadas
          .map((v) => viajesPorClave.get(`${v.dia}::${v.frecuenciaId}`))
          .filter(Boolean);
        const ids = viajesOrdenados.map((v) => v.id as string);

        return {
          ids,
          viajes: viajesOrdenados,
          mensaje: 'Borrador guardado. Todavía no está disponible para la venta.',
        };
      });
      res.json(resultado);
    } catch (error) {
      next(error);
    }
  });

  router.post('/publicar', async (req, res, next) => {
    try {
      const resultado = await contexto(req, async (db) => {
        const { id: cooperativaId } = await ambito(db, req, 'operacion.admin');
        const lista = req.body?.viajes;
        exigir(Array.isArray(lista) && lista.length > 0 && lista.length <= 100, 'Selecciona los borradores a publicar.');

        const solicitudes = lista.map((entrada: any) => {
          exigir(entrada && typeof entrada === 'object', 'Selecciona borradores válidos.');
          const id = uuid(entrada.id);
          return { id, version: entrada.version };
        });
        const uniqueDraftIds = [...new Set(solicitudes.map((s) => s.id))];

        const borradoresRows = (
          await db.query(
            `SELECT id,estado,version,frecuencia_id,bus_id,plano_id,conductor_id,conductor_secundario_id,salida,llegada,liberacion_bus,
              to_char(salida AT TIME ZONE 'America/Guayaquil','YYYY-MM-DD') fecha
             FROM transporte.viajes WHERE cooperativa_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE`,
            [cooperativaId, uniqueDraftIds],
          )
        ).rows;
        const borradoresPorId = new Map<string, any>(borradoresRows.map((r) => [r.id, r]));

        const idSet = new Set<string>();
        for (const s of solicitudes) {
          const viaje = borradoresPorId.get(s.id);
          if (!viaje) throw new ErrorOperacion(404, 'Asignación no disponible.');
          if (viaje.version !== s.version) throw new ErrorOperacion(409, 'La asignación cambió. Recarga la planificación.');
          exigir(viaje.estado === 'BORRADOR', 'Solo se publican viajes en borrador.');
          exigir(!idSet.has(s.id), 'No repitas un borrador en la publicación.');
          idSet.add(s.id);
        }
        const draftIds = uniqueDraftIds;

        const uniqueBusIds = [...new Set(borradoresRows.map((r) => r.bus_id as string))];
        const uniqueFreqIds = [...new Set(borradoresRows.map((r) => r.frecuencia_id as string))];
        const uniqueConductores = [
          ...new Set(
            borradoresRows
              .flatMap((r) => [r.conductor_id as string | null, r.conductor_secundario_id as string | null])
              .filter((x): x is string => Boolean(x)),
          ),
        ];
        const fechasOrdenadas = borradoresRows.map((r) => r.fecha as string).sort();
        const minVentana = sumarDiasIso(fechasOrdenadas[0], -45);
        const maxVentana = sumarDiasIso(fechasOrdenadas[fechasOrdenadas.length - 1], 45);

        const [
          configRows,
          busesCoopRows,
          frecRows,
          planosRows,
          freqGrupoRows,
          descansoRows,
          indispRows,
          indispConductorRows,
          viajesVentanaRows,
          conductoresRows,
          tarifaFaltanteRows,
        ] = await consultarLote(db, [
          {
            sql: `SELECT max_dias_trabajo_continuo,dias_descanso_obligatorio,dias_parada_programada
                  FROM transporte.config_cooperativa WHERE cooperativa_id=$1`,
            valores: [cooperativaId],
          },
          {
            sql: `SELECT b.id,b.unidad,b.activo,b.grupo_id,
                  EXISTS(SELECT 1 FROM transporte.planos p WHERE p.bus_id=b.id AND p.publicado AND EXISTS(SELECT 1 FROM transporte.plano_celdas pc WHERE pc.plano_id=p.id AND pc.tipo='ASIENTO' AND pc.activa)) tiene_plano
                  FROM transporte.buses b WHERE b.cooperativa_id=$1`,
            valores: [cooperativaId],
          },
          {
            sql: `SELECT f.id,f.activa,to_char(f.hora_salida,'HH24:MI') hora,
                  (SELECT max(minutos_desde_origen)::int FROM transporte.ruta_paradas p WHERE p.ruta_id=f.ruta_id) duracion
                  FROM transporte.frecuencias f WHERE f.cooperativa_id=$1 AND f.id=ANY($2::uuid[])`,
            valores: [cooperativaId, uniqueFreqIds],
          },
          {
            sql: `SELECT DISTINCT ON (p.bus_id) p.bus_id, p.id
                  FROM transporte.planos p
                  WHERE p.bus_id=ANY($1::uuid[]) AND p.publicado
                    AND EXISTS(SELECT 1 FROM transporte.plano_celdas pc WHERE pc.plano_id=p.id AND pc.tipo='ASIENTO' AND pc.activa)
                  ORDER BY p.bus_id, p.numero_version DESC`,
            valores: [uniqueBusIds],
          },
          {
            sql: `SELECT frecuencia_id,grupo_id FROM transporte.frecuencia_grupo WHERE frecuencia_id=ANY($1::uuid[])`,
            valores: [uniqueFreqIds],
          },
          {
            sql: `SELECT dp.grupo_id,dp.dia_iso FROM transporte.grupo_dias_parada dp
                  JOIN transporte.grupos_bus gb ON gb.id=dp.grupo_id WHERE gb.cooperativa_id=$1`,
            valores: [cooperativaId],
          },
          {
            sql: `SELECT bus_id,desde,hasta FROM transporte.indisponibilidades_bus
                  WHERE bus_id=ANY($1::uuid[]) AND hasta >= $2::date AND desde < ($3::date + 1)`,
            valores: [uniqueBusIds, fechasOrdenadas[0], fechasOrdenadas[fechasOrdenadas.length - 1]],
          },
          {
            sql: `SELECT conductor_id,desde,hasta FROM transporte.indisponibilidades_conductor
                  WHERE cooperativa_id=$1 AND hasta >= $2::date AND desde < ($3::date + 1)`,
            valores: [cooperativaId, fechasOrdenadas[0], fechasOrdenadas[fechasOrdenadas.length - 1]],
          },
          {
            sql: `SELECT id,frecuencia_id,bus_id,conductor_id,conductor_secundario_id,salida,liberacion_bus,
                  to_char(salida AT TIME ZONE 'America/Guayaquil','YYYY-MM-DD') fecha
                  FROM transporte.viajes
                  WHERE cooperativa_id=$1
                    AND estado IN ('BORRADOR','PUBLICADO','EN_RUTA','FINALIZADO')
                    AND NOT (estado='BORRADOR' AND salida<=now())
                    AND NOT (id=ANY($2::uuid[]))
                    AND (salida AT TIME ZONE 'America/Guayaquil')::date BETWEEN $3::date AND $4::date`,
            valores: [cooperativaId, draftIds, minVentana, maxVentana],
          },
          uniqueConductores.length
            ? {
                sql: `SELECT m.usuario_id id FROM transporte.membresias m
                      JOIN transporte.roles r ON r.id=m.rol_id JOIN transporte.usuarios u ON u.id=m.usuario_id
                      WHERE m.cooperativa_id=$1 AND m.usuario_id=ANY($2::uuid[]) AND m.activa AND u.activo AND r.codigo='PERSONAL_BUS'`,
                valores: [cooperativaId, uniqueConductores],
              }
            : { sql: 'SELECT 1 WHERE false', valores: [] },
          {
            sql: `SELECT DISTINCT f.codigo, g.nombre AS grupo, ca.codigo AS clase
                  FROM unnest($1::uuid[],$2::uuid[],$3::uuid[],$4::uuid[],$5::date[]) AS u(id,pid,fid,bid,fecha)
                  JOIN transporte.buses b ON b.id=u.bid
                  JOIN transporte.grupos_bus g ON g.id=b.grupo_id
                  JOIN transporte.frecuencias f ON f.id=u.fid
                  JOIN transporte.plano_celdas pc ON pc.plano_id=u.pid AND pc.tipo='ASIENTO' AND pc.activa
                  JOIN transporte.clases_asiento ca ON ca.id=pc.clase_id
                  WHERE NOT EXISTS(
                    SELECT 1 FROM transporte.tarifas t
                    WHERE t.frecuencia_id=u.fid AND t.grupo_id=b.grupo_id
                      AND t.clase_id=pc.clase_id AND t.activa AND t.precio_centavos>0
                      AND t.vigencia @> u.fecha
                      AND t.origen_orden=0
                      AND t.destino_orden=(SELECT max(orden) FROM transporte.ruta_paradas WHERE ruta_id=f.ruta_id)
                  )
                  ORDER BY f.codigo, g.nombre, ca.codigo
                  LIMIT 6`,
            valores: [
              borradoresRows.map((v) => v.id),
              borradoresRows.map((v) => v.plano_id),
              borradoresRows.map((v) => v.frecuencia_id),
              borradoresRows.map((v) => v.bus_id),
              borradoresRows.map((v) => v.fecha),
            ],
          },
        ]);

        const busesPorId = new Map<string, any>(busesCoopRows.map((b) => [b.id, b]));
        const totalBusesActivosConPlano = busesCoopRows.filter((b) => b.activo && b.tiene_plano).length;

        const reglas = normalizarReglasJornada(configRows[0] as any);
        const frecPorId = new Map<string, any>(frecRows.map((f) => [f.id, f]));
        const planoPorBus = new Map<string, string>(planosRows.map((p) => [p.bus_id, p.id]));
        const freqGrupos = new Set<string>(freqGrupoRows.map((x) => `${x.frecuencia_id}::${x.grupo_id}`));
        const descansosPorGrupo = new Map<string, Set<number>>();
        for (const r of descansoRows) {
          if (!descansosPorGrupo.has(r.grupo_id)) descansosPorGrupo.set(r.grupo_id, new Set());
          descansosPorGrupo.get(r.grupo_id)!.add(Number(r.dia_iso));
        }
        const conductoresValidos = new Set<string>(conductoresRows.map((x) => x.id));

        const ahoraMs = Date.now();
        const verificadasParaLote = borradoresRows.map((viaje) => {
          const f = frecPorId.get(viaje.frecuencia_id);
          const b = busesPorId.get(viaje.bus_id);
          exigir(f?.activa && b?.activo, 'Selecciona una frecuencia y un bus activos de tu cooperativa.');
          exigir(f.duracion > 0, 'Define los tiempos de las paradas antes de planificar.');
          const tiempos = calcularSalidaLlegadaLiberacion(viaje.fecha, f.hora, Number(f.duracion));
          exigir(tiempos.salidaMs > ahoraMs, 'La salida debe estar en el futuro.');
          exigir(freqGrupos.has(`${viaje.frecuencia_id}::${b.grupo_id}`), 'El grupo del bus no está habilitado para esta frecuencia.');
          const planoId = planoPorBus.get(viaje.bus_id);
          exigir(planoId, 'El bus necesita un plano publicado con asientos.');
          const diaIso = new Date(`${viaje.fecha}T12:00:00Z`).getUTCDay() || 7;
          exigir(!descansosPorGrupo.get(b.grupo_id)?.has(diaIso), 'El grupo del bus está en parada ese día.');
          exigir(
            !indispRows.some(
              (i) =>
                i.bus_id === viaje.bus_id &&
                haySolapeMs(Date.parse(i.desde), Date.parse(i.hasta), tiempos.salidaMs, tiempos.liberacionMs),
            ),
            'El bus está indisponible en ese horario.',
          );
          exigir(
            !viajesVentanaRows.some(
              (v) =>
                (v.frecuencia_id === viaje.frecuencia_id && v.fecha === viaje.fecha) ||
                (v.bus_id === viaje.bus_id &&
                  haySolapeMs(Date.parse(v.salida), Date.parse(v.liberacion_bus), tiempos.salidaMs, tiempos.liberacionMs)),
            ),
            'Ya existe una salida de esa frecuencia o un horario ocupado para el bus (incluye 30 minutos de margen).',
          );
          exigir(
            viaje.plano_id === planoId &&
              new Date(viaje.salida).toISOString() === tiempos.salida &&
              new Date(viaje.llegada).toISOString() === tiempos.llegada &&
              new Date(viaje.liberacion_bus).toISOString() === tiempos.liberacion,
            'La frecuencia o el plano del bus cambió. Vuelve a guardar el borrador antes de publicar.',
          );
          validarTripulacionViaje(
            viaje.conductor_id ?? null,
            viaje.conductor_secundario_id ?? null,
            conductoresValidos,
            indispConductorRows as any[],
            viajesVentanaRows as any[],
            tiempos.salidaMs,
            tiempos.liberacionMs,
          );
          return {
            dia: viaje.fecha as string,
            frecuenciaId: viaje.frecuencia_id as string,
            busId: viaje.bus_id as string,
            conductor: viaje.conductor_id as string | null,
            conductorSecundario: (viaje.conductor_secundario_id as string | null) ?? null,
            salida: tiempos.salida,
            liberacion: tiempos.liberacion,
          };
        });

        detectarConflictosEnLote(verificadasParaLote);

        const fechasExistentesPorBus = new Map<string, Set<string>>();
        for (const v of viajesVentanaRows) {
          if (!fechasExistentesPorBus.has(v.bus_id)) fechasExistentesPorBus.set(v.bus_id, new Set());
          fechasExistentesPorBus.get(v.bus_id)!.add(v.fecha);
        }
        const nuevasPorBus = new Map<string, Set<string>>();
        const etiquetasBus = new Map<string, string>();
        for (const v of verificadasParaLote) {
          if (!nuevasPorBus.has(v.busId)) nuevasPorBus.set(v.busId, new Set());
          nuevasPorBus.get(v.busId)!.add(v.dia);
          const b = busesPorId.get(v.busId);
          if (b) etiquetasBus.set(v.busId, `Bus ${b.unidad}`);
        }
        validarJornadasBuses(fechasExistentesPorBus, nuevasPorBus, etiquetasBus, reglas);

        const fechasAfectadas = new Set(verificadasParaLote.map((v) => v.dia));
        const operandoPorDia = new Map<string, Set<string>>();
        for (const d of fechasAfectadas) operandoPorDia.set(d, new Set());
        for (const v of viajesVentanaRows) {
          if (fechasAfectadas.has(v.fecha)) operandoPorDia.get(v.fecha)!.add(v.bus_id);
        }
        for (const v of verificadasParaLote) operandoPorDia.get(v.dia)!.add(v.busId);
        validarParadasDiarias(operandoPorDia, totalBusesActivosConPlano, reglas);

        if (tarifaFaltanteRows.length) {
          const detalleFaltantes = tarifaFaltanteRows
            .map((x: any) => `${x.codigo} (${x.grupo} · ${x.clase})`)
            .join(', ');
          throw new ErrorOperacion(
            422,
            `Configura una tarifa de ruta completa para cada clase de asiento antes de publicar. Faltan: ${detalleFaltantes}`,
          );
        }

        const publicados = (
          await db.query(
            `UPDATE transporte.viajes
             SET estado='PUBLICADO',version=version+1,updated_at=now()
             WHERE cooperativa_id=$1 AND id=ANY($2::uuid[])
             RETURNING id,frecuencia_id,bus_id,plano_id,conductor_id,conductor_secundario_id,estado,version,salida,llegada,liberacion_bus,
               to_char(salida AT TIME ZONE 'America/Guayaquil','YYYY-MM-DD') fecha,
               to_char(salida AT TIME ZONE 'America/Guayaquil','HH24:MI') hora`,
            [cooperativaId, draftIds],
          )
        ).rows;

        invalidarCacheCatalogos();
        return {
          viajes: publicados,
          mensaje: 'Salidas publicadas. Ya pueden encontrarse en la búsqueda del cliente.',
        };
      });
      res.json(resultado);
    } catch (error) {
      next(error);
    }
  });

  router.post('/cancelar', async (req, res, next) => {
    try {
      res.json(
        await contexto(req, async (db) => {
          const { id: c } = await ambito(db, req, 'operacion.admin');
          const id = uuid(req.body.id);
          const v = (
            await db.query('SELECT estado,version FROM transporte.viajes WHERE id=$1 AND cooperativa_id=$2 FOR UPDATE', [id, c])
          ).rows[0];
          if (!v) throw new ErrorOperacion(404, 'Asignación no disponible.');
          if (v.version !== req.body.version) throw new ErrorOperacion(409, 'La asignación cambió.');
          exigir(['BORRADOR', 'PUBLICADO'].includes(v.estado), 'Este viaje ya no se puede cancelar desde la planificación.');
          exigir(
            !(await db.query("SELECT 1 FROM transporte.reservas WHERE viaje_id=$1 AND estado IN('PENDIENTE','CONFIRMADA') LIMIT 1", [id])).rowCount,
            'Hay reservas activas. Resuélvelas antes de cancelar.',
          );
          await db.query("UPDATE transporte.viajes SET estado='CANCELADO',version=version+1,updated_at=now() WHERE id=$1", [id]);
          invalidarCacheCatalogos();
          return { mensaje: 'Salida cancelada. Se conserva el historial.' };
        }),
      );
    } catch (e) {
      next(e);
    }
  });

  router.post('/cancelar-lote', async (req, res, next) => {
    try {
      const raw = req.body?.viajes;
      exigir(Array.isArray(raw) && raw.length > 0 && raw.length <= 100, 'Selecciona entre 1 y 100 salidas para cancelar.');
      const mapaEntrada = new Map<string, number>();
      for (const item of raw) {
        const vid = uuid(item?.id);
        const ver = entero(item?.version, 1, 1_000_000);
        if (!mapaEntrada.has(vid)) mapaEntrada.set(vid, ver);
      }
      const idsSolicitados = [...mapaEntrada.keys()];

      res.json(
        await contexto(req, async (db) => {
          const { id: c } = await ambito(db, req, 'operacion.admin');
          const viajesRows = (
            await db.query<{ id: string; estado: string; version: number }>(
              'SELECT id,estado,version FROM transporte.viajes WHERE cooperativa_id=$1 AND id=ANY($2::uuid[]) FOR UPDATE',
              [c, idsSolicitados],
            )
          ).rows;

          const conReservasRows = viajesRows.length
            ? (
                await db.query<{ viaje_id: string }>(
                  "SELECT DISTINCT viaje_id FROM transporte.reservas WHERE viaje_id=ANY($1::uuid[]) AND estado IN('PENDIENTE','CONFIRMADA')",
                  [viajesRows.map((x) => x.id)],
                )
              ).rows
            : [];
          const conReservasSet = new Set(conReservasRows.map((r) => r.viaje_id));

          const cancelables: string[] = [];
          let omitidosConReservas = 0;
          let omitidosEstado = idsSolicitados.length - viajesRows.length;

          for (const v of viajesRows) {
            const versionEsperada = mapaEntrada.get(v.id);
            if (!['BORRADOR', 'PUBLICADO'].includes(v.estado) || v.version !== versionEsperada) {
              omitidosEstado += 1;
              continue;
            }
            if (conReservasSet.has(v.id)) {
              omitidosConReservas += 1;
              continue;
            }
            cancelables.push(v.id);
          }

          if (cancelables.length > 0) {
            await db.query(
              "UPDATE transporte.viajes SET estado='CANCELADO',version=version+1,updated_at=now() WHERE cooperativa_id=$1 AND id=ANY($2::uuid[])",
              [c, cancelables],
            );
            invalidarCacheCatalogos();
          }

          const detalles: string[] = [];
          if (omitidosConReservas > 0) {
            detalles.push(`${omitidosConReservas} con reservas activas`);
          }
          if (omitidosEstado > 0) {
            detalles.push(`${omitidosEstado} ya iniciadas o actualizadas`);
          }
          const mensaje =
            cancelables.length > 0
              ? `Se cancelaron ${cancelables.length} salida(s).${detalles.length ? ` Se conservaron ${detalles.join(' y ')}.` : ''}`
              : omitidosConReservas > 0
                ? 'No se canceló ninguna salida porque todas tienen reservas activas.'
                : 'No había salidas elegibles para cancelar.';

          return {
            cancelados: cancelables,
            omitidosConReservas,
            omitidosEstado,
            mensaje,
          };
        }),
      );
    } catch (e) {
      next(e);
    }
  });

  registrarRutasPersonal(router, contexto);
  registrarExtras(router, contexto, ambito);

  router.use((e: unknown, _req: Request, res: express.Response, _next: express.NextFunction) => {
    const error = e as { status?: number; code?: string; message?: string };
    const conflicto = ['23505', '23P01', '40001', '40P01'].includes(error.code ?? '');
    const status =
      error.status ??
      (conflicto
        ? 409
        : error.code === '28000'
          ? 401
          : error.code === '42501'
            ? 403
            : ['P0001', '23514', '23503', '22P02', '22023'].includes(error.code ?? '')
              ? 422
              : 500);
    if (status === 500) {
      console.error('Error en /api/operacion:', error.code ?? 'desconocido', error.message ?? '');
    }
    res.status(status).json({
      error:
        error.status && error.status < 500
          ? error.message
          : conflicto
            ? 'Los datos entran en conflicto con otro registro o una salida existente.'
            : status === 401
              ? 'La sesión venció. Inicia sesión nuevamente.'
              : status === 403
                ? 'No tienes permiso para esta operación.'
                : status === 422
                  ? 'La base rechazó la operación. Revisa la disponibilidad, las tarifas y los estados.'
                  : 'No se pudo completar la operación.',
    });
  });

  return router;
}

export const operacionRouter = crearOperacionRouter();

async function guardarTarifas(db: PoolClient, c: string, d: any) {
  const id = uuid(d.frecuenciaId);
  const f = await versionFrecuencia(db, c, id, d.version);
  exigir(Array.isArray(d.tarifas) && d.tarifas.length > 0 && d.tarifas.length <= 300, 'Añade entre una y 300 tarifas.');

  const [paradasRows, gruposRows, impuestosRows] = await consultarLote(db, [
    { sql: 'SELECT orden FROM transporte.ruta_paradas WHERE ruta_id=$1', valores: [f.ruta_id] },
    { sql: 'SELECT grupo_id FROM transporte.frecuencia_grupo WHERE frecuencia_id=$1', valores: [id] },
    { sql: 'SELECT id,concepto FROM transporte.impuestos WHERE activo', valores: [] },
  ]);

  const ordenesSet = new Set<number>(paradasRows.map((p) => Number(p.orden)));
  const gruposSet = new Set<string>(gruposRows.map((g) => g.grupo_id));
  const impuestosTransporte = new Set<string>(impuestosRows.filter((i) => i.concepto === 'TRANSPORTE_TERRESTRE').map((i) => i.id));
  const impuestosServicio = new Set<string>(impuestosRows.filter((i) => i.concepto === 'SERVICIO_ADICIONAL').map((i) => i.id));

  const reemplazarIds: string[] = [];
  const filas: Array<{
    grupoId: string;
    claseId: string;
    origen: number;
    destino: number;
    precio: number;
    servicio: number;
    impuestoId: string;
    impuestoServicioId: string | null;
    desde: string;
    hasta: string | null;
  }> = [];

  for (const t of d.tarifas) {
    const grupoId = uuid(t.grupo_id);
    const claseId = uuid(t.clase_id);
    const impuestoId = uuid(t.impuesto_id);
    const origen = entero(t.origen_orden, 0, 29);
    const destino = entero(t.destino_orden, 1, 29);
    exigir(destino > origen, 'El destino debe estar después del origen.');
    exigir(ordenesSet.has(origen) && ordenesSet.has(destino), 'El tramo no pertenece a esta frecuencia.');
    exigir(gruposSet.has(grupoId), 'El grupo no está habilitado para esta frecuencia.');
    exigir(impuestosTransporte.has(impuestoId), 'Selecciona un impuesto de transporte autorizado.');

    const precio = entero(t.precio, 1);
    const servicio = entero(t.servicio ?? 0);
    const impuestoServicioId = t.impuesto_servicio_id ? uuid(t.impuesto_servicio_id) : null;
    if (servicio) {
      exigir(impuestoServicioId && impuestosServicio.has(impuestoServicioId), 'Selecciona el impuesto del servicio adicional.');
    }

    const desde = fecha(t.desde);
    const hasta = t.hasta ? fecha(t.hasta) : null;
    exigir(!hasta || hasta > desde, 'La vigencia hasta debe ser posterior a desde (fecha final excluida).');
    if (t.id) reemplazarIds.push(uuid(t.id));

    filas.push({ grupoId, claseId, origen, destino, precio, servicio, impuestoId, impuestoServicioId, desde, hasta });
  }

  if (reemplazarIds.length > 0) {
    const r = await db.query(
      'UPDATE transporte.tarifas SET activa=false,updated_at=now() WHERE id=ANY($1::uuid[]) AND cooperativa_id=$2 AND frecuencia_id=$3 AND activa RETURNING id',
      [reemplazarIds, c, id],
    );
    if (r.rowCount !== new Set(reemplazarIds).size) {
      throw new ErrorOperacion(409, 'La tarifa cambió. Recarga antes de guardar.');
    }
  }

  await db.query(
    `INSERT INTO transporte.tarifas(
       cooperativa_id,frecuencia_id,grupo_id,clase_id,origen_orden,destino_orden,
       precio_centavos,servicio_centavos,impuesto_id,impuesto_servicio_id,vigencia
     )
     SELECT $1,$2,u.gid,u.cid,u.origen,u.destino,u.precio,u.servicio,u.imp,u.imp_serv,daterange(u.desde,u.hasta,'[)')
     FROM unnest(
       $3::uuid[],$4::uuid[],$5::int[],$6::int[],$7::int[],$8::int[],$9::uuid[],$10::uuid[],$11::date[],$12::date[]
     ) AS u(gid,cid,origen,destino,precio,servicio,imp,imp_serv,desde,hasta)`,
    [
      c,
      id,
      filas.map((x) => x.grupoId),
      filas.map((x) => x.claseId),
      filas.map((x) => x.origen),
      filas.map((x) => x.destino),
      filas.map((x) => x.precio),
      filas.map((x) => x.servicio),
      filas.map((x) => x.impuestoId),
      filas.map((x) => x.impuestoServicioId),
      filas.map((x) => x.desde),
      filas.map((x) => x.hasta),
    ],
  );

  await db.query('UPDATE transporte.frecuencias SET version=version+1 WHERE id=$1', [id]);
  return { mensaje: 'Tarifas guardadas. Las cotizaciones existentes conservan sus importes.' };
}

async function guardarBeneficio(db: PoolClient, c: string, d: any) {
  exigir(['NINO', 'TERCERA_EDAD', 'DISCAPACIDAD'].includes(d.codigo), 'Beneficio no reconocido.');
  const bp = d.descuento_bp === null ? null : entero(d.descuento_bp, 0, 10000);
  const condiciones = typeof d.condiciones === 'string' ? d.condiciones.trim() : '';
  exigir(
    typeof d.activo === 'boolean' && (!d.activo || (bp !== null && condiciones.length > 0)),
    'Define el porcentaje y las condiciones antes de activar.',
  );
  exigir(condiciones.length <= 1000 && !/[<>]/.test(condiciones), 'Condiciones inválidas.');
  const min = d.edad_min === null ? null : entero(d.edad_min, 0, 130);
  const max = d.edad_max_exclusiva === null ? null : entero(d.edad_max_exclusiva, 1, 131);
  exigir(min === null || max === null || max > min, 'Revisa los límites de edad.');
  if (d.codigo === 'NINO' && d.activo) exigir(min !== null && max !== null, 'Define las edades del beneficio infantil.');
  const desde = fecha(d.desde);
  const hasta = d.hasta ? fecha(d.hasta) : null;
  exigir(!hasta || hasta > desde, 'La vigencia final debe ser posterior a la inicial.');
  if (d.id) {
    const r = await db.query(
      'SELECT id FROM transporte.beneficios WHERE id=$1 AND cooperativa_id=$2 AND updated_at::text=$3 FOR UPDATE',
      [uuid(d.id), c, d.revision],
    );
    if (!r.rowCount) throw new ErrorOperacion(409, 'El beneficio cambió. Recarga la vista.');
    await db.query('UPDATE transporte.beneficios SET activo=false,updated_at=clock_timestamp() WHERE id=$1', [d.id]);
  }
  await db.query(
    `INSERT INTO transporte.beneficios(cooperativa_id,codigo,nombre,descuento_bp,edad_min,edad_max_exclusiva,condiciones,activo,vigencia)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,daterange($9::date,$10::date,'[)'))`,
    [
      c,
      d.codigo,
      ({ NINO: 'Niño', TERCERA_EDAD: 'Tercera edad', DISCAPACIDAD: 'Persona con discapacidad' } as Record<string, string>)[d.codigo],
      bp,
      min,
      max,
      condiciones,
      d.activo,
      desde,
      hasta,
    ],
  );
  return { mensaje: 'Beneficio guardado con sus condiciones y vigencia.' };
}
