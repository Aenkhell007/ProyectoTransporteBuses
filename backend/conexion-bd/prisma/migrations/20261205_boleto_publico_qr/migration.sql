CREATE OR REPLACE FUNCTION transporte.consultar_boleto_publico(p_qr uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'transporte', 'pg_catalog'
AS $function$
DECLARE
  b transporte.boletos;
  c transporte.compras;
  r transporte.reservas;
  v transporte.viajes;
  resultado jsonb;
BEGIN
  SELECT * INTO b FROM transporte.boletos WHERE qr_id = p_qr;
  IF b.id IS NULL THEN
    RAISE EXCEPTION 'Boleto no encontrado' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO c FROM transporte.compras WHERE id = b.compra_id;
  SELECT * INTO r FROM transporte.reservas WHERE id = c.reserva_id;
  SELECT * INTO v FROM transporte.viajes WHERE id = r.viaje_id;

  SELECT jsonb_build_object(
    'boleto', jsonb_build_object(
      'qrId', b.qr_id,
      'estado', b.estado,
      'emitidoAt', b.emitido_at
    ),
    'compra', (
      SELECT jsonb_build_object(
        'codigo', c.codigo,
        'estado', c.estado,
        'totalPagadoCentavos', c.total_pagado_centavos,
        'cooperativaId', co.id,
        'cooperativa', co.nombre,
        'marca', jsonb_build_object(
          'colorPrimario', coalesce(cc.color_primario, '#CB102E'),
          'colorSecundario', coalesce(cc.color_secundario, '#00833E'),
          'tieneLogo', cc.logo_archivo_id IS NOT NULL
        ),
        'origen', co_ori.nombre,
        'destino', co_des.nombre,
        'terminalOrigen', tor.nombre,
        'terminalDestino', tde.nombre,
        'salida', v.salida + (po.minutos_desde_origen * interval '1 minute'),
        'llegada', v.salida + (pd.minutos_desde_origen * interval '1 minute'),
        'unidad', bu.unidad,
        'placa', bu.placa,
        'servicio', gb.nombre,
        'viajeEstado', v.estado
      )
      FROM transporte.cooperativas co
      LEFT JOIN transporte.config_cooperativa cc ON cc.cooperativa_id = co.id
      JOIN transporte.frecuencias f ON f.id = v.frecuencia_id
      JOIN transporte.buses bu ON bu.id = v.bus_id
      JOIN transporte.grupos_bus gb ON gb.id = bu.grupo_id
      JOIN transporte.ruta_paradas po ON po.ruta_id = f.ruta_id AND po.orden = r.origen_orden
      JOIN transporte.ruta_paradas pd ON pd.ruta_id = f.ruta_id AND pd.orden = r.destino_orden
      JOIN transporte.terminales tor ON tor.id = po.terminal_id
      JOIN transporte.ciudades co_ori ON co_ori.id = tor.ciudad_id
      JOIN transporte.terminales tde ON tde.id = pd.terminal_id
      JOIN transporte.ciudades co_des ON co_des.id = tde.ciudad_id
      WHERE co.id = c.cooperativa_id
    ),
    'pasajeros', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'nombre', p.nombres || ' ' || p.apellidos,
        'documentoEnmascarado', CASE
          WHEN length(coalesce(p.documento, '')) > 4 THEN '••••' || right(p.documento, 4)
          ELSE coalesce(p.documento, '')
        END,
        'categoria', CASE p.tipo_pasajero
          WHEN 'NINO' THEN 'Niño'
          WHEN 'TERCERA_EDAD' THEN 'Tercera edad'
          WHEN 'DISCAPACIDAD' THEN 'Persona con discapacidad'
          ELSE 'Adulto'
        END,
        'asiento', pc.codigo,
        'piso', pc.piso,
        'clase', ca.codigo,
        'estadoAsiento', a.estado,
        'abordado', ab.id IS NOT NULL,
        'escaneadoAt', ab.escaneado_at
      ) ORDER BY pc.piso, pc.fila, pc.columna)
      FROM transporte.reserva_asientos a
      JOIN transporte.plano_celdas pc ON pc.id = a.asiento_id
      LEFT JOIN transporte.clases_asiento ca ON ca.id = pc.clase_id
      JOIN transporte.pasajeros p ON p.reserva_asiento_id = a.id
      LEFT JOIN transporte.abordajes ab ON ab.reserva_asiento_id = a.id
      WHERE a.reserva_id = r.id
    ), '[]'::jsonb)
  ) INTO resultado;

  RETURN resultado;
END $function$;

REVOKE ALL ON FUNCTION transporte.consultar_boleto_publico(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION transporte.consultar_boleto_publico(uuid) TO transporte_runtime;
