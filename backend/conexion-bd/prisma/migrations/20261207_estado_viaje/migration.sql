-- Migración 20261207_estado_viaje (SC-2026-035)
-- Inicio y fin de viaje del chofer desde /abordaje.
-- No cambia tablas: viajes.estado ya admite 'EN_RUTA' y 'FINALIZADO' (CHECK de 0_base_transporte).
-- Agrega tres funciones SECURITY DEFINER: el rol PERSONAL_BUS no tiene 'operacion.admin',
-- que es el permiso que pide la política de UPDATE sobre transporte.viajes.
-- Escrita para el encargado de migraciones; no se aplica desde el módulo de compra.

BEGIN;

-- Viajes que el usuario de la sesión puede iniciar o terminar.
-- Un viaje con conductor asignado solo lo ve ese conductor o quien tenga 'operacion.admin'.
CREATE OR REPLACE FUNCTION transporte.viajes_abordaje()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'transporte', 'pg_catalog'
AS $function$
  SELECT coalesce(jsonb_agg(x.fila ORDER BY x.salida), '[]'::jsonb)
  FROM (
    SELECT v.salida,
           jsonb_build_object(
             'id', v.id,
             'estado', v.estado,
             'salida', v.salida,
             'llegada', v.llegada,
             'cooperativa', c.nombre,
             'ruta', r.nombre,
             'frecuencia', f.codigo,
             'unidad', b.unidad,
             'placa', b.placa
           ) AS fila
    FROM transporte.viajes v
    JOIN transporte.cooperativas c ON c.id = v.cooperativa_id
    JOIN transporte.frecuencias f ON f.id = v.frecuencia_id
    JOIN transporte.rutas r ON r.id = f.ruta_id
    JOIN transporte.buses b ON b.id = v.bus_id
    WHERE v.estado IN ('PUBLICADO', 'EN_RUTA')
      AND (v.estado = 'EN_RUTA' OR (v.llegada > now() AND v.salida <= now() + interval '24 hours'))
      AND transporte.puede('abordaje.registrar', v.cooperativa_id)
      AND (v.conductor_id IS NULL
           OR v.conductor_id = transporte.actor()
           OR transporte.puede('operacion.admin', v.cooperativa_id))
    ORDER BY v.salida
    LIMIT 50
  ) x
$function$;

-- PUBLICADO -> EN_RUTA. Un viaje en ruta deja de aparecer en la búsqueda y en la reserva,
-- que piden estado = 'PUBLICADO'.
CREATE OR REPLACE FUNCTION transporte.iniciar_viaje(p_viaje uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'transporte', 'pg_catalog'
AS $function$
DECLARE
  v transporte.viajes;
BEGIN
  SELECT * INTO v FROM transporte.viajes WHERE id = p_viaje FOR UPDATE;
  IF v.id IS NULL THEN
    RAISE EXCEPTION 'Viaje no encontrado' USING ERRCODE = 'P0002';
  END IF;

  PERFORM transporte.exigir('abordaje.registrar', v.cooperativa_id);
  IF v.conductor_id IS NOT NULL AND v.conductor_id <> transporte.actor()
     AND NOT transporte.puede('operacion.admin', v.cooperativa_id) THEN
    RAISE EXCEPTION 'Viaje asignado a otro conductor' USING ERRCODE = '42501';
  END IF;

  IF v.estado <> 'PUBLICADO' OR v.llegada <= now() THEN
    RAISE EXCEPTION 'Solo se inicia un viaje publicado' USING ERRCODE = 'P0001';
  END IF;

  UPDATE transporte.viajes SET estado = 'EN_RUTA', updated_at = now() WHERE id = v.id;

  RETURN jsonb_build_object('id', v.id, 'estado', 'EN_RUTA', 'salida', v.salida, 'llegada', v.llegada);
END $function$;

-- EN_RUTA -> FINALIZADO. El abordaje ya no acepta boletos de un viaje finalizado.
CREATE OR REPLACE FUNCTION transporte.finalizar_viaje(p_viaje uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'transporte', 'pg_catalog'
AS $function$
DECLARE
  v transporte.viajes;
BEGIN
  SELECT * INTO v FROM transporte.viajes WHERE id = p_viaje FOR UPDATE;
  IF v.id IS NULL THEN
    RAISE EXCEPTION 'Viaje no encontrado' USING ERRCODE = 'P0002';
  END IF;

  PERFORM transporte.exigir('abordaje.registrar', v.cooperativa_id);
  IF v.conductor_id IS NOT NULL AND v.conductor_id <> transporte.actor()
     AND NOT transporte.puede('operacion.admin', v.cooperativa_id) THEN
    RAISE EXCEPTION 'Viaje asignado a otro conductor' USING ERRCODE = '42501';
  END IF;

  IF v.estado <> 'EN_RUTA' THEN
    RAISE EXCEPTION 'Solo se termina un viaje iniciado' USING ERRCODE = 'P0001';
  END IF;

  UPDATE transporte.viajes SET estado = 'FINALIZADO', updated_at = now() WHERE id = v.id;

  RETURN jsonb_build_object('id', v.id, 'estado', 'FINALIZADO', 'salida', v.salida, 'llegada', v.llegada);
END $function$;

REVOKE ALL ON FUNCTION transporte.viajes_abordaje() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION transporte.viajes_abordaje() TO transporte_runtime;
REVOKE ALL ON FUNCTION transporte.iniciar_viaje(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION transporte.iniciar_viaje(uuid) TO transporte_runtime;
REVOKE ALL ON FUNCTION transporte.finalizar_viaje(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION transporte.finalizar_viaje(uuid) TO transporte_runtime;

COMMIT;
