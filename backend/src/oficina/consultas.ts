import type { PoolClient } from "pg";
import { ErrorOficina } from "./acceso";

// NULL no equivale a todas las oficinas: una reserva web solo es visible a un
// miembro con ámbito completo o a quien tenga el permiso global.
export const alcanceReserva = (
  permiso = "cooperativa.leer",
) => `transporte.puede('${permiso}',r.cooperativa_id,r.oficina_id) AND
 (r.oficina_id IS NOT NULL OR transporte.puede('${permiso}') OR EXISTS (
 SELECT 1 FROM transporte.membresias m WHERE m.usuario_id=transporte.actor() AND m.activa
 AND m.cooperativa_id=r.cooperativa_id AND m.oficina_id IS NULL))`;

export function sqlTieneAccesoOficina() {
  return {
    sql: `SELECT (
      EXISTS(
        SELECT 1 FROM transporte.oficinas o JOIN transporte.cooperativas c ON c.id=o.cooperativa_id
        WHERE o.activa AND c.activa AND transporte.puede('oficina.vender',c.id,o.id)
      )
      OR EXISTS(
        SELECT 1 FROM transporte.membresias m WHERE m.usuario_id=transporte.actor() AND m.activa AND transporte.puede('cooperativa.leer',m.cooperativa_id,m.oficina_id)
      )
      OR transporte.puede('cooperativa.leer')
    ) AS permitido`,
    valores: [] as unknown[],
  };
}

export async function accesoOficina(db: PoolClient) {
  const oficinas = (
    await db.query(`SELECT o.id,o.nombre,o.cooperativa_id,c.nombre AS cooperativa
    FROM transporte.oficinas o JOIN transporte.cooperativas c ON c.id=o.cooperativa_id
    WHERE o.activa AND c.activa AND transporte.puede('oficina.vender',c.id,o.id) ORDER BY c.nombre,o.nombre`)
  ).rows;
  if (
    !oficinas.length &&
    !(
      await db.query(
        `SELECT EXISTS(SELECT 1 FROM transporte.membresias m WHERE m.usuario_id=transporte.actor() AND m.activa AND transporte.puede('cooperativa.leer',m.cooperativa_id,m.oficina_id)) OR transporte.puede('cooperativa.leer') AS permitido`,
      )
    ).rows[0]?.permitido
  )
    throw new ErrorOficina(403, "No tienes un ámbito de oficina autorizado.");
  return oficinas;
}

export interface OpcionesListaReservas {
  historial?: boolean;
  soloComprobantes?: boolean;
  comprobanteId?: string;
  limite?: number;
}

export function sqlListarReservas(opciones: OpcionesListaReservas = {}) {
  const { historial = false, soloComprobantes = false, comprobanteId, limite = 200 } = opciones;
  const lim = Math.max(1, Math.min(500, limite));
  const valores: unknown[] = [];

  if (comprobanteId || soloComprobantes) {
    const filtrosComp = [alcanceReserva()];
    if (comprobanteId) {
      valores.push(comprobanteId);
      filtrosComp.push(`cp.id=$${valores.length}`);
    }
    const sql = `WITH filas_base AS MATERIALIZED (
      SELECT r.id,r.cooperativa_id,r.oficina_id,r.viaje_id,r.cliente_id,r.origen_orden,r.destino_orden,
        r.estado,r.created_at,r.expires_at,r.total_centavos,r.cantidad,r.contacto_email,r.contacto_telefono,
        i.total_centavos AS reportado_centavos,i.cuenta_snapshot,
        cp.id AS comprobante_id,cp.estado AS comprobante_estado,cp.version AS comprobante_version,
        cp.motivo,cp.referencia,cp.created_at AS recibido,cp.archivo_id
      FROM transporte.comprobantes cp
      JOIN transporte.intentos_pago i ON i.id=cp.intento_id
      JOIN transporte.reservas r ON r.id=i.reserva_id
      WHERE ${filtrosComp.join(" AND ")}
      ORDER BY r.created_at DESC, cp.created_at DESC
      LIMIT ${lim}
    )
    SELECT r.id,r.cooperativa_id,r.oficina_id,r.viaje_id,r.estado,
      CASE WHEN r.estado='PENDIENTE' AND r.expires_at<=now() THEN 'VENCIDA' ELSE r.estado END AS estado_actual,
      r.created_at,r.expires_at,r.total_centavos,r.cantidad,v.salida,
      co.nombre AS cooperativa,coalesce((SELECT p.nombres || ' ' || p.apellidos FROM transporte.pasajeros p JOIN transporte.reserva_asientos ra ON ra.id=p.reserva_asiento_id WHERE ra.reserva_id=r.id ORDER BY ra.created_at,ra.id LIMIT 1),u.nombres || ' ' || u.apellidos) AS cliente,
      coalesce(r.contacto_email,u.email) AS email,coalesce(r.contacto_telefono,u.telefono) AS telefono,
      c.id AS compra_id,c.codigo AS compra_codigo,p.monto_centavos AS pagado_centavos,p.confirmado_at,
      r.comprobante_id,r.comprobante_estado,r.comprobante_version,
      r.motivo,r.referencia,r.recibido,r.archivo_id,a.mime,a.bytes,
      r.reportado_centavos,r.cuenta_snapshot,banco.nombre AS banco_nombre,
      sr.estado AS reembolso_estado,sr.monto_centavos AS reembolso_centavos,
      (SELECT string_agg(pc.codigo,', ' ORDER BY pc.piso,pc.fila,pc.columna) FROM transporte.reserva_asientos ra JOIN transporte.plano_celdas pc ON pc.id=ra.asiento_id WHERE ra.reserva_id=r.id AND ra.estado<>'LIBERADO') AS asientos,
      origen.nombre || ' → ' || destino.nombre AS ruta
    FROM filas_base r
    JOIN transporte.viajes v ON v.id=r.viaje_id
    JOIN transporte.frecuencias f ON f.id=v.frecuencia_id
    JOIN transporte.ruta_paradas po ON po.ruta_id=f.ruta_id AND po.orden=r.origen_orden
    JOIN transporte.ruta_paradas pd ON pd.ruta_id=f.ruta_id AND pd.orden=r.destino_orden
    JOIN transporte.terminales tor ON tor.id=po.terminal_id JOIN transporte.ciudades origen ON origen.id=tor.ciudad_id
    JOIN transporte.terminales tde ON tde.id=pd.terminal_id JOIN transporte.ciudades destino ON destino.id=tde.ciudad_id
    JOIN transporte.usuarios u ON u.id=r.cliente_id JOIN transporte.cooperativas co ON co.id=r.cooperativa_id
    LEFT JOIN transporte.compras c ON c.reserva_id=r.id LEFT JOIN transporte.pagos p ON p.reserva_id=r.id
    LEFT JOIN transporte.bancos banco ON banco.id::text=r.cuenta_snapshot->>'banco_id'
    LEFT JOIN LATERAL (SELECT s.estado,s.monto_centavos FROM transporte.solicitudes_reembolso s WHERE s.compra_id=c.id ORDER BY s.created_at DESC LIMIT 1) sr ON true
    LEFT JOIN transporte.archivos a ON a.id=r.archivo_id
    ORDER BY r.created_at DESC, r.recibido DESC`;
    return { sql, valores };
  }

  const sql = `WITH reservas_base AS MATERIALIZED (
    SELECT r.id,r.cooperativa_id,r.oficina_id,r.viaje_id,r.cliente_id,r.origen_orden,r.destino_orden,
      r.estado,r.created_at,r.expires_at,r.total_centavos,r.cantidad,r.contacto_email,r.contacto_telefono
    FROM transporte.reservas r
    WHERE ${alcanceReserva()}
    ORDER BY r.created_at DESC
    LIMIT ${lim}
  )
  SELECT r.id,r.cooperativa_id,r.oficina_id,r.viaje_id,r.estado,
    CASE WHEN r.estado='PENDIENTE' AND r.expires_at<=now() THEN 'VENCIDA' ELSE r.estado END AS estado_actual,
    r.created_at,r.expires_at,r.total_centavos,r.cantidad,v.salida,
    co.nombre AS cooperativa,coalesce((SELECT p.nombres || ' ' || p.apellidos FROM transporte.pasajeros p JOIN transporte.reserva_asientos ra ON ra.id=p.reserva_asiento_id WHERE ra.reserva_id=r.id ORDER BY ra.created_at,ra.id LIMIT 1),u.nombres || ' ' || u.apellidos) AS cliente,
    coalesce(r.contacto_email,u.email) AS email,coalesce(r.contacto_telefono,u.telefono) AS telefono,
    c.id AS compra_id,c.codigo AS compra_codigo,p.monto_centavos AS pagado_centavos,p.confirmado_at,
    cp.id AS comprobante_id,cp.estado AS comprobante_estado,cp.version AS comprobante_version,
    cp.motivo,cp.referencia,cp.created_at AS recibido,cp.archivo_id,a.mime,a.bytes,
    i.total_centavos AS reportado_centavos,i.cuenta_snapshot,banco.nombre AS banco_nombre,
    sr.estado AS reembolso_estado,sr.monto_centavos AS reembolso_centavos,
    (SELECT string_agg(pc.codigo,', ' ORDER BY pc.piso,pc.fila,pc.columna) FROM transporte.reserva_asientos ra JOIN transporte.plano_celdas pc ON pc.id=ra.asiento_id WHERE ra.reserva_id=r.id AND ra.estado<>'LIBERADO') AS asientos,
    origen.nombre || ' → ' || destino.nombre AS ruta
  FROM reservas_base r JOIN transporte.viajes v ON v.id=r.viaje_id
  JOIN transporte.frecuencias f ON f.id=v.frecuencia_id
  JOIN transporte.ruta_paradas po ON po.ruta_id=f.ruta_id AND po.orden=r.origen_orden
  JOIN transporte.ruta_paradas pd ON pd.ruta_id=f.ruta_id AND pd.orden=r.destino_orden
  JOIN transporte.terminales tor ON tor.id=po.terminal_id JOIN transporte.ciudades origen ON origen.id=tor.ciudad_id
  JOIN transporte.terminales tde ON tde.id=pd.terminal_id JOIN transporte.ciudades destino ON destino.id=tde.ciudad_id
  JOIN transporte.usuarios u ON u.id=r.cliente_id JOIN transporte.cooperativas co ON co.id=r.cooperativa_id
  LEFT JOIN transporte.compras c ON c.reserva_id=r.id LEFT JOIN transporte.pagos p ON p.reserva_id=r.id
  LEFT JOIN LATERAL (SELECT * FROM transporte.intentos_pago x WHERE x.reserva_id=r.id ORDER BY x.created_at DESC ${historial ? "" : "LIMIT 1"}) i ON true
  LEFT JOIN transporte.bancos banco ON banco.id::text=i.cuenta_snapshot->>'banco_id'
  LEFT JOIN LATERAL (SELECT s.estado,s.monto_centavos FROM transporte.solicitudes_reembolso s WHERE s.compra_id=c.id ORDER BY s.created_at DESC LIMIT 1) sr ON true
  LEFT JOIN transporte.comprobantes cp ON cp.intento_id=i.id LEFT JOIN transporte.archivos a ON a.id=cp.archivo_id
  ORDER BY r.created_at DESC`;
  return { sql, valores };
}

export function sqlResumenOficinaKpis(fecha: string) {
  return {
    sql: `WITH reservas_alcance AS MATERIALIZED (
      SELECT r.id, r.cantidad
      FROM transporte.reservas r
      WHERE ${alcanceReserva()}
    ),
    pagos_dia AS (
      SELECT
        coalesce(sum(p.monto_centavos), 0)::bigint AS ventas_centavos,
        coalesce(sum(ra.cantidad), 0)::int AS asientos_vendidos,
        count(*)::int AS reservas_confirmadas
      FROM reservas_alcance ra
      JOIN transporte.pagos p ON p.reserva_id = ra.id
      WHERE p.confirmado_at IS NOT NULL
        AND (p.confirmado_at AT TIME ZONE 'America/Guayaquil')::date = $1::date
    )
    SELECT
      pd.ventas_centavos,
      pd.asientos_vendidos,
      pd.reservas_confirmadas,
      (
        SELECT count(*)::int
        FROM reservas_alcance ra
        JOIN LATERAL (
          SELECT x.id FROM transporte.intentos_pago x
          WHERE x.reserva_id = ra.id
          ORDER BY x.created_at DESC LIMIT 1
        ) i ON true
        JOIN transporte.comprobantes cp ON cp.intento_id = i.id
        WHERE cp.estado = 'EN_REVISION'
      ) AS comprobantes_pendientes
    FROM pagos_dia pd`,
    valores: [fecha] as unknown[],
  };
}

export function sqlComprobantesPendientesOficina(limite = 50) {
  const lim = Math.max(1, Math.min(200, Math.trunc(limite)));
  return {
    sql: `WITH pendientes_base AS MATERIALIZED (
      SELECT
        cp.id AS comprobante_id,
        r.id AS reserva_id,
        r.viaje_id,
        r.cliente_id,
        r.origen_orden,
        r.destino_orden,
        i.total_centavos AS reportado_centavos
      FROM transporte.comprobantes cp
      JOIN transporte.intentos_pago i ON i.id = cp.intento_id
      JOIN transporte.reservas r ON r.id = i.reserva_id
      WHERE cp.estado = 'EN_REVISION'
        AND ${alcanceReserva()}
        AND i.id = (
          SELECT x.id FROM transporte.intentos_pago x
          WHERE x.reserva_id = r.id
          ORDER BY x.created_at DESC LIMIT 1
        )
      ORDER BY cp.created_at DESC, r.created_at DESC
      LIMIT ${lim}
    )
    SELECT
      pb.comprobante_id,
      pb.reserva_id,
      c.codigo AS compra_codigo,
      coalesce(
        (
          SELECT p.nombres || ' ' || p.apellidos
          FROM transporte.pasajeros p
          JOIN transporte.reserva_asientos ra ON ra.id = p.reserva_asiento_id
          WHERE ra.reserva_id = pb.reserva_id
          ORDER BY ra.created_at, ra.id LIMIT 1
        ),
        u.nombres || ' ' || u.apellidos
      ) AS cliente,
      origen.nombre || ' → ' || destino.nombre AS ruta,
      pb.reportado_centavos
    FROM pendientes_base pb
    JOIN transporte.viajes v ON v.id = pb.viaje_id
    JOIN transporte.frecuencias f ON f.id = v.frecuencia_id
    JOIN transporte.ruta_paradas po ON po.ruta_id = f.ruta_id AND po.orden = pb.origen_orden
    JOIN transporte.ruta_paradas pd ON pd.ruta_id = f.ruta_id AND pd.orden = pb.destino_orden
    JOIN transporte.terminales tor ON tor.id = po.terminal_id
    JOIN transporte.ciudades origen ON origen.id = tor.ciudad_id
    JOIN transporte.terminales tde ON tde.id = pd.terminal_id
    JOIN transporte.ciudades destino ON destino.id = tde.ciudad_id
    JOIN transporte.usuarios u ON u.id = pb.cliente_id
    LEFT JOIN transporte.compras c ON c.reserva_id = pb.reserva_id`,
    valores: [] as unknown[],
  };
}

export async function listarReservas(
  db: PoolClient,
  historial = false,
  opciones: Omit<OpcionesListaReservas, "historial"> = {},
) {
  await accesoOficina(db);
  const { sql, valores } = sqlListarReservas({ ...opciones, historial });
  return (await db.query(sql, valores)).rows;
}
