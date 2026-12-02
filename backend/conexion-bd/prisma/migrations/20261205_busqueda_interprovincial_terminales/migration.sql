CREATE OR REPLACE FUNCTION transporte.compra_catalogos()
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'transporte', 'pg_catalog'
AS $function$
SELECT jsonb_build_object(
 'ciudades', coalesce((
   SELECT jsonb_agg(
     jsonb_build_object(
       'id', ci.id,
       'nombre', ci.nombre,
       'provincia', ci.provincia,
       'terminales', coalesce((
         SELECT jsonb_agg(t.nombre ORDER BY t.nombre)
         FROM transporte.terminales t
         WHERE t.ciudad_id = ci.id
           AND t.activa
           AND coalesce(t.tipo_punto, 'TERMINAL') = 'TERMINAL'
           AND t.cooperativa_id IS NULL
       ), '[]'::jsonb)
     ) ORDER BY ci.nombre
   )
   FROM transporte.ciudades ci
   WHERE ci.activa
     AND EXISTS (
       SELECT 1 FROM transporte.terminales t
       WHERE t.ciudad_id = ci.id
         AND t.activa
         AND coalesce(t.tipo_punto, 'TERMINAL') = 'TERMINAL'
         AND t.cooperativa_id IS NULL
     )
 ), '[]'::jsonb),
 'cooperativas', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'nombre', nombre) ORDER BY nombre) FROM transporte.cooperativas WHERE activa), '[]'::jsonb),
 'chasis', coalesce((SELECT jsonb_agg(x.chasis) FROM (SELECT DISTINCT chasis FROM transporte.buses b JOIN transporte.cooperativas c ON c.id = b.cooperativa_id WHERE b.activo AND c.activa ORDER BY chasis) x), '[]'::jsonb),
 'carrocerias', coalesce((SELECT jsonb_agg(x.carroceria) FROM (SELECT DISTINCT carroceria FROM transporte.buses b JOIN transporte.cooperativas c ON c.id = b.cooperativa_id WHERE b.activo AND c.activa ORDER BY carroceria) x), '[]'::jsonb),
 'destinos', coalesce((
   SELECT jsonb_agg(x) FROM (
     SELECT ci.id ciudad_id, ci.nombre, min(t.precio_centavos) tarifa_desde_centavos
     FROM transporte.viajes v
     JOIN transporte.frecuencias f ON f.id = v.frecuencia_id
     JOIN transporte.buses b ON b.id = v.bus_id
     JOIN transporte.cooperativas c ON c.id = v.cooperativa_id
     JOIN transporte.tarifas t ON t.frecuencia_id = f.id AND t.grupo_id = b.grupo_id
     JOIN transporte.ruta_paradas rp ON rp.ruta_id = f.ruta_id AND rp.orden = t.destino_orden
     JOIN transporte.terminales te ON te.id = rp.terminal_id
     JOIN transporte.ciudades ci ON ci.id = te.ciudad_id
     WHERE v.estado = 'PUBLICADO'
       AND v.salida > now()
       AND b.activo AND c.activa AND f.activa AND t.activa AND te.activa AND ci.activa
       AND coalesce(te.tipo_punto, 'TERMINAL') = 'TERMINAL'
       AND te.cooperativa_id IS NULL
       AND t.vigencia @> (v.salida AT TIME ZONE 'America/Guayaquil')::date
     GROUP BY ci.id
     ORDER BY ci.nombre
     LIMIT 10
   ) x
 ), '[]'::jsonb)
);
$function$;

CREATE OR REPLACE FUNCTION transporte.compra_buscar(p jsonb)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'transporte', 'pg_catalog'
AS $function$
  WITH candidatos AS (
    SELECT
      v.id,
      po.orden o,
      pd.orden d,
      co.nombre coop,
      v.salida + po.minutos_desde_origen * interval '1 minute' salida,
      x.libres,
      tf.precio
    FROM transporte.viajes v
    JOIN transporte.cooperativas co ON co.id = v.cooperativa_id
    JOIN transporte.frecuencias f ON f.id = v.frecuencia_id
    JOIN transporte.buses b ON b.id = v.bus_id
    JOIN transporte.ruta_paradas po ON po.ruta_id = f.ruta_id
    JOIN transporte.terminales tor ON tor.id = po.terminal_id
    JOIN transporte.ruta_paradas pd ON pd.ruta_id = f.ruta_id
    JOIN transporte.terminales tde ON tde.id = pd.terminal_id
    CROSS JOIN LATERAL (
      SELECT count(*) libres
      FROM transporte.plano_celdas pc
      JOIN transporte.clases_asiento cla ON cla.id = pc.clase_id
      WHERE pc.plano_id = v.plano_id AND pc.tipo = 'ASIENTO' AND pc.activa
        AND (nullif(p->>'clase', '') IS NULL OR cla.codigo = p->>'clase')
        AND NOT EXISTS (
          SELECT 1 FROM transporte.reserva_asientos a
          WHERE a.viaje_id = v.id AND a.asiento_id = pc.id
            AND (a.estado = 'CONFIRMADO' OR (a.estado = 'RETENIDO' AND a.expires_at > now()))
            AND int4range(a.origen_orden, a.destino_orden, '[)') && int4range(least(po.orden, pd.orden), greatest(po.orden, pd.orden), '[)')
        )
    ) x
    CROSS JOIN LATERAL (
      SELECT min(t.precio_centavos) precio
      FROM transporte.tarifas t
      JOIN transporte.clases_asiento cl ON cl.id = t.clase_id
      WHERE t.frecuencia_id = f.id AND t.grupo_id = b.grupo_id
        AND t.origen_orden = po.orden AND t.destino_orden = pd.orden AND t.activa
        AND t.vigencia @> (v.salida AT TIME ZONE 'America/Guayaquil')::date
        AND (nullif(p->>'clase', '') IS NULL OR cl.codigo = p->>'clase')
    ) tf
    WHERE v.estado = 'PUBLICADO'
      AND co.activa AND f.activa AND b.activo
      AND tor.activa AND coalesce(tor.tipo_punto, 'TERMINAL') = 'TERMINAL' AND tor.cooperativa_id IS NULL
      AND tde.activa AND coalesce(tde.tipo_punto, 'TERMINAL') = 'TERMINAL' AND tde.cooperativa_id IS NULL
      AND v.salida >= (((p->>'fecha')::date - interval '1 day')::timestamp AT TIME ZONE 'America/Guayaquil')
      AND v.salida < (((p->>'fecha')::date + interval '2 days')::timestamp AT TIME ZONE 'America/Guayaquil')
      AND (v.salida + po.minutos_desde_origen * interval '1 minute') > now()
      AND ((v.salida + po.minutos_desde_origen * interval '1 minute') AT TIME ZONE 'America/Guayaquil')::date = (p->>'fecha')::date
      AND tor.ciudad_id = (p->>'origen')::uuid
      AND tde.ciudad_id = (p->>'destino')::uuid
      AND po.orden < pd.orden
      AND (
        f.tipo_viaje = 'CON_PARADAS'
        OR (
          po.orden = (SELECT min(orden) FROM transporte.ruta_paradas WHERE ruta_id = f.ruta_id)
          AND pd.orden = (SELECT max(orden) FROM transporte.ruta_paradas WHERE ruta_id = f.ruta_id)
        )
      )
      AND (nullif(p->>'cooperativa', '') IS NULL OR co.id = (p->>'cooperativa')::uuid)
      AND (nullif(p->>'tipo_viaje', '') IS NULL OR f.tipo_viaje = p->>'tipo_viaje')
      AND (nullif(p->>'chasis', '') IS NULL OR b.chasis ILIKE '%' || (p->>'chasis') || '%')
      AND (nullif(p->>'carroceria', '') IS NULL OR b.carroceria ILIKE '%' || (p->>'carroceria') || '%')
      AND x.libres >= (p->>'cantidad')::integer
      AND tf.precio IS NOT NULL
  ),
  filtrados AS (
    SELECT *, row_number() OVER (ORDER BY CASE WHEN p->>'orden' = 'precio' THEN precio END, salida, id, o, d) rn
    FROM candidatos
    WHERE (nullif(p->>'precio_min', '') IS NULL OR precio >= (p->>'precio_min')::bigint)
      AND (nullif(p->>'precio_max', '') IS NULL OR precio <= (p->>'precio_max')::bigint)
      AND (
        nullif(p->>'hora', '') IS NULL OR CASE p->>'hora'
          WHEN 'MADRUGADA' THEN extract(hour FROM salida AT TIME ZONE 'America/Guayaquil') < 6
          WHEN 'MANANA' THEN extract(hour FROM salida AT TIME ZONE 'America/Guayaquil') >= 6 AND extract(hour FROM salida AT TIME ZONE 'America/Guayaquil') < 12
          WHEN 'TARDE' THEN extract(hour FROM salida AT TIME ZONE 'America/Guayaquil') >= 12 AND extract(hour FROM salida AT TIME ZONE 'America/Guayaquil') < 18
          WHEN 'NOCHE' THEN extract(hour FROM salida AT TIME ZONE 'America/Guayaquil') >= 18
          ELSE false
        END
      )
  ),
  pagina AS (
    SELECT * FROM filtrados WHERE rn > coalesce((p->>'cursor')::integer, 0) ORDER BY rn LIMIT 12
  )
  SELECT jsonb_build_object(
    'data', coalesce((
      SELECT jsonb_agg(
        transporte.compra_viaje_datos(id, o, d) || jsonb_build_object('plazas_disponibles', libres, 'tarifa_desde_centavos', precio)
        ORDER BY rn
      ) FROM pagina
    ), '[]'::jsonb),
    'next_cursor', CASE WHEN (SELECT max(rn) FROM filtrados) > (SELECT max(rn) FROM pagina) THEN (SELECT max(rn)::text FROM pagina) ELSE NULL END
  );
$function$;

CREATE OR REPLACE FUNCTION transporte.buscar_viajes(
  p_origen_ciudad uuid,
  p_destino_ciudad uuid,
  p_fecha date,
  p_cantidad integer DEFAULT 1,
  p_cooperativa uuid DEFAULT NULL::uuid,
  p_clase text DEFAULT NULL::text,
  p_chasis text DEFAULT NULL::text,
  p_carroceria text DEFAULT NULL::text,
  p_tipo text DEFAULT NULL::text,
  p_desde uuid DEFAULT NULL::uuid
)
RETURNS TABLE(
  viaje_id uuid,
  cooperativa text,
  salida timestamp with time zone,
  llegada timestamp with time zone,
  origen_orden integer,
  destino_orden integer,
  bus jsonb,
  plazas_disponibles bigint,
  tarifa_desde_centavos bigint
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'transporte', 'pg_catalog'
AS $function$
 SELECT v.id,c.nombre,v.salida,v.llegada,po.orden,pd.orden,
 jsonb_build_object('id',b.id,'unidad',b.unidad,'placa',b.placa,'chasis',b.chasis,'carroceria',b.carroceria,'grupo',g.nombre,'planoId',v.plano_id),
 x.libres,tf.precio
 FROM transporte.viajes v
 JOIN transporte.cooperativas c ON c.id=v.cooperativa_id
 JOIN transporte.frecuencias f ON f.id=v.frecuencia_id
 JOIN transporte.buses b ON b.id=v.bus_id
 JOIN transporte.grupos_bus g ON g.id=b.grupo_id
 JOIN transporte.ruta_paradas po ON po.ruta_id=f.ruta_id
 JOIN transporte.terminales tor ON tor.id=po.terminal_id
 JOIN transporte.ruta_paradas pd ON pd.ruta_id=f.ruta_id
 JOIN transporte.terminales tde ON tde.id=pd.terminal_id
 CROSS JOIN LATERAL(
   SELECT count(*) libres
   FROM transporte.plano_celdas pc
   JOIN transporte.clases_asiento cla ON cla.id=pc.clase_id
   WHERE pc.plano_id=v.plano_id AND pc.tipo='ASIENTO' AND pc.activa
     AND (p_clase IS NULL OR cla.codigo=p_clase)
     AND NOT EXISTS(
       SELECT 1 FROM transporte.reserva_asientos a
       WHERE a.viaje_id=v.id AND a.asiento_id=pc.id
         AND (a.estado='CONFIRMADO' OR (a.estado='RETENIDO' AND a.expires_at>now()))
         AND int4range(a.origen_orden,a.destino_orden,'[)') && int4range(po.orden,pd.orden,'[)')
     )
 ) x
 CROSS JOIN LATERAL(
   SELECT min(t.precio_centavos) precio
   FROM transporte.tarifas t
   JOIN transporte.clases_asiento cla ON cla.id=t.clase_id
   WHERE t.frecuencia_id=f.id AND t.grupo_id=g.id
     AND t.origen_orden=po.orden AND t.destino_orden=pd.orden
     AND t.activa AND t.vigencia @> p_fecha
     AND (p_clase IS NULL OR cla.codigo=p_clase)
 ) tf
 WHERE v.estado='PUBLICADO' AND c.activa AND f.activa AND b.activo
   AND tor.activa AND coalesce(tor.tipo_punto,'TERMINAL')='TERMINAL' AND tor.cooperativa_id IS NULL
   AND tde.activa AND coalesce(tde.tipo_punto,'TERMINAL')='TERMINAL' AND tde.cooperativa_id IS NULL
   AND v.salida>now()
   AND (v.salida AT TIME ZONE 'America/Guayaquil')::date=p_fecha
   AND tor.ciudad_id=p_origen_ciudad AND tde.ciudad_id=p_destino_ciudad
   AND po.orden<pd.orden
   AND (f.tipo_viaje='CON_PARADAS' OR (po.orden=(SELECT min(orden) FROM transporte.ruta_paradas WHERE ruta_id=f.ruta_id) AND pd.orden=(SELECT max(orden) FROM transporte.ruta_paradas WHERE ruta_id=f.ruta_id)))
   AND (p_cooperativa IS NULL OR c.id=p_cooperativa)
   AND (p_chasis IS NULL OR b.chasis ILIKE '%'||p_chasis||'%')
   AND (p_carroceria IS NULL OR b.carroceria ILIKE '%'||p_carroceria||'%')
   AND (p_tipo IS NULL OR f.tipo_viaje=p_tipo)
   AND (p_desde IS NULL OR v.id>p_desde)
   AND x.libres>=greatest(p_cantidad,1)
   AND tf.precio IS NOT NULL
 ORDER BY v.id LIMIT 50;
$function$;
