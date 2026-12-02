-- Migración aditiva:
-- 1. compra_viaje_datos añade provincia/terminal_id/tipo_punto y modalidad por ruta.
-- 2. compra_catalogos añade 'busqueda_publica' con ubicaciones verificadas vinculadas a rutas activas y reglas de embarque/desembarque.
-- 3. compra_buscar permite exploración sin filtros en INTERPROVINCIAL e INTRAPROVINCIAL, excluyendo cancelados/finalizados y respetando orden y modalidad.
-- 4. compra_rutas_activas expone rutas activas (con o sin salidas próximas) para distinguir ruta vs viaje.

CREATE OR REPLACE FUNCTION transporte.compra_viaje_datos(p_id uuid, p_origen integer, p_destino integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'transporte', 'pg_catalog'
AS $function$
  WITH route_prov AS (
    SELECT rp.ruta_id, count(DISTINCT ct.provincia) AS num_provs
    FROM transporte.ruta_paradas rp
    JOIN transporte.terminales te ON te.id = rp.terminal_id
    JOIN transporte.ciudades ct ON ct.id = te.ciudad_id
    GROUP BY rp.ruta_id
  )
  SELECT jsonb_build_object(
    'viaje_id', v.id,
    'cooperativa', co.nombre,
    'cooperativa_id', co.id,
    'cooperativa_logo_url', CASE
      WHEN k.logo_archivo_id IS NOT NULL THEN '/api/publico/cooperativas/' || co.id::text || '/logo'
      ELSE NULL
    END,
    'ambito_operacion', co.ambito_operacion,
    'modalidad', CASE
      WHEN co.ambito_operacion IN ('URBANA', 'RURAL') OR coalesce(rprov.num_provs, 0) = 1 THEN 'INTRAPROVINCIAL'
      ELSE 'INTERPROVINCIAL'
    END,
    'provincia', CASE
      WHEN co.ambito_operacion IN ('URBANA', 'RURAL') OR coalesce(rprov.num_provs, 0) = 1 THEN coalesce(co.provincia, ci.provincia)
      ELSE NULL
    END,
    'tipo_viaje', f.tipo_viaje,
    'paradas_total', (SELECT count(*)::int FROM transporte.ruta_paradas rp WHERE rp.ruta_id = f.ruta_id),
    'salida', v.salida + po.minutos_desde_origen * interval '1 minute',
    'llegada', v.salida + pd.minutos_desde_origen * interval '1 minute',
    'origen_orden', po.orden,
    'destino_orden', pd.orden,
    'origen', jsonb_build_object(
      'orden', po.orden,
      'ciudad_id', ci.id,
      'ciudad', ci.nombre,
      'provincia', ci.provincia,
      'terminal_id', to1.id,
      'terminal', to1.nombre,
      'tipo_punto', coalesce(to1.tipo_punto, 'TERMINAL')
    ),
    'destino', jsonb_build_object(
      'orden', pd.orden,
      'ciudad_id', cd.id,
      'ciudad', cd.nombre,
      'provincia', cd.provincia,
      'terminal_id', td.id,
      'terminal', td.nombre,
      'tipo_punto', coalesce(td.tipo_punto, 'TERMINAL')
    ),
    'bus', jsonb_build_object(
      'id', b.id,
      'unidad', b.unidad,
      'placa', b.placa,
      'chasis', b.chasis,
      'carroceria', b.carroceria,
      'grupo', g.nombre,
      'plano_id', v.plano_id,
      'pisos', pl.pisos,
      'foto_url', (
        SELECT '/api/publico/imagenes/' || bf.archivo_id::text
        FROM transporte.bus_fotos bf
        JOIN transporte.archivos af ON af.id = bf.archivo_id
        WHERE bf.bus_id = b.id AND af.categoria = 'FOTO_BUS' AND af.validado_servidor
        ORDER BY bf.orden, bf.created_at, bf.id
        LIMIT 1
      ),
      'carroceria_modelo', null,
      'servicios', coalesce((
        SELECT jsonb_agg(e.codigo ORDER BY e.codigo)
        FROM transporte.bus_equipamiento be
        JOIN transporte.equipamientos e ON e.id = be.equipamiento_id
        WHERE be.bus_id = b.id
      ), '[]'::jsonb)
    ),
    'clases', coalesce((
      SELECT jsonb_agg(DISTINCT cl.codigo)
      FROM transporte.tarifas t
      JOIN transporte.clases_asiento cl ON cl.id = t.clase_id
      WHERE t.frecuencia_id = f.id AND t.grupo_id = b.grupo_id
        AND t.origen_orden = po.orden AND t.destino_orden = pd.orden
        AND t.activa AND t.vigencia @> (v.salida AT TIME ZONE 'America/Guayaquil')::date
    ), '[]'::jsonb),
    'paradas', (
      SELECT jsonb_agg(jsonb_build_object(
        'orden', rp.orden,
        'terminal_id', te.id,
        'terminal', te.nombre,
        'tipo_punto', coalesce(te.tipo_punto, 'TERMINAL'),
        'ciudad', ct.nombre,
        'provincia', ct.provincia,
        'hora', v.salida + rp.minutos_desde_origen * interval '1 minute'
      ) ORDER BY rp.orden)
      FROM transporte.ruta_paradas rp
      JOIN transporte.terminales te ON te.id = rp.terminal_id
      JOIN transporte.ciudades ct ON ct.id = te.ciudad_id
      WHERE rp.ruta_id = f.ruta_id
    )
  )
  FROM transporte.viajes v
  JOIN transporte.frecuencias f ON f.id = v.frecuencia_id
  LEFT JOIN route_prov rprov ON rprov.ruta_id = f.ruta_id
  JOIN transporte.buses b ON b.id = v.bus_id
  JOIN transporte.cooperativas co ON co.id = v.cooperativa_id
  LEFT JOIN transporte.config_cooperativa k ON k.cooperativa_id = co.id
  JOIN transporte.grupos_bus g ON g.id = b.grupo_id
  JOIN transporte.planos pl ON pl.id = v.plano_id
  JOIN transporte.ruta_paradas po ON po.ruta_id = f.ruta_id AND po.orden = p_origen
  JOIN transporte.ruta_paradas pd ON pd.ruta_id = f.ruta_id AND pd.orden = p_destino
  JOIN transporte.terminales to1 ON to1.id = po.terminal_id JOIN transporte.ciudades ci ON ci.id = to1.ciudad_id
  JOIN transporte.terminales td ON td.id = pd.terminal_id JOIN transporte.ciudades cd ON cd.id = td.ciudad_id
  WHERE v.id = p_id;
$function$;

CREATE OR REPLACE FUNCTION transporte.compra_catalogos()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'transporte', 'pg_catalog'
AS $function$
WITH coops_intra AS (
  SELECT id, nombre, provincia, ambito_operacion
  FROM transporte.cooperativas
  WHERE activa AND ambito_operacion IN ('URBANA', 'RURAL')
),
provincias_intra AS (
  SELECT DISTINCT p FROM (
    SELECT ci.provincia AS p
    FROM transporte.terminales t
    JOIN transporte.ciudades ci ON ci.id = t.ciudad_id
    LEFT JOIN transporte.cooperativas c ON c.id = t.cooperativa_id
    WHERE t.activa AND ci.activa
      AND (c.id IS NULL OR c.activa)
      AND (coalesce(t.tipo_punto, 'TERMINAL') <> 'TERMINAL' OR t.cooperativa_id IS NOT NULL)
    UNION
    SELECT co.provincia AS p
    FROM coops_intra co
    WHERE nullif(trim(co.provincia), '') IS NOT NULL
  ) src
  WHERE nullif(trim(p), '') IS NOT NULL
),
ruta_stats AS (
  SELECT
    f.id AS freq_id,
    f.ruta_id,
    f.cooperativa_id,
    f.tipo_viaje,
    co.nombre AS coop_nombre,
    co.ambito_operacion,
    co.provincia AS coop_provincia,
    min(rp.orden) AS min_orden,
    max(rp.orden) AS max_orden,
    count(DISTINCT ci.provincia) AS num_provs,
    EXISTS(
      SELECT 1 FROM transporte.viajes v
      WHERE v.frecuencia_id = f.id AND v.estado = 'PUBLICADO' AND v.salida > now()
    ) AS tiene_viajes_futuros
  FROM transporte.frecuencias f
  JOIN transporte.rutas r ON r.id = f.ruta_id
  JOIN transporte.cooperativas co ON co.id = f.cooperativa_id
  JOIN transporte.ruta_paradas rp ON rp.ruta_id = r.id
  JOIN transporte.terminales t ON t.id = rp.terminal_id
  JOIN transporte.ciudades ci ON ci.id = t.ciudad_id
  WHERE f.activa AND r.activa AND co.activa AND t.activa AND ci.activa
  GROUP BY f.id, f.ruta_id, f.cooperativa_id, f.tipo_viaje, co.nombre, co.ambito_operacion, co.provincia
),
tramos_activos AS (
  SELECT
    CASE
      WHEN rs.num_provs = 1 OR rs.ambito_operacion IN ('URBANA', 'RURAL') THEN 'INTRAPROVINCIAL'
      ELSE 'INTERPROVINCIAL'
    END AS modalidad,
    rs.freq_id,
    rs.cooperativa_id,
    rs.coop_nombre,
    rs.ambito_operacion,
    rs.tiene_viajes_futuros,
    po.terminal_id AS orig_tid,
    tor.nombre AS orig_nombre,
    coalesce(tor.tipo_punto, 'TERMINAL') AS orig_tipo,
    cio.id AS orig_cid,
    cio.nombre AS orig_ciudad,
    cio.provincia AS orig_prov,
    pd.terminal_id AS dest_tid,
    td.nombre AS dest_nombre,
    coalesce(td.tipo_punto, 'TERMINAL') AS dest_tipo,
    cid.id AS dest_cid,
    cid.nombre AS dest_ciudad,
    cid.provincia AS dest_prov
  FROM ruta_stats rs
  JOIN transporte.ruta_paradas po ON po.ruta_id = rs.ruta_id
  JOIN transporte.terminales tor ON tor.id = po.terminal_id
  JOIN transporte.ciudades cio ON cio.id = tor.ciudad_id
  JOIN transporte.ruta_paradas pd ON pd.ruta_id = rs.ruta_id
  JOIN transporte.terminales td ON td.id = pd.terminal_id
  JOIN transporte.ciudades cid ON cid.id = td.ciudad_id
  WHERE tor.activa AND cio.activa AND td.activa AND cid.activa
    AND (tor.cooperativa_id IS NULL OR tor.cooperativa_id = rs.cooperativa_id)
    AND (td.cooperativa_id IS NULL OR td.cooperativa_id = rs.cooperativa_id)
    AND po.orden < pd.orden
    AND (rs.tipo_viaje = 'CON_PARADAS' OR (po.orden = rs.min_orden AND pd.orden = rs.max_orden))
    AND (
      (rs.ambito_operacion = 'INTERPROVINCIAL' AND rs.num_provs > 1 AND cio.provincia <> cid.provincia)
      OR ((rs.ambito_operacion IN ('URBANA', 'RURAL') OR rs.num_provs = 1) AND rs.num_provs = 1 AND cio.provincia = cid.provincia)
    )
),
puntos_por_modalidad AS (
  SELECT
    modalidad,
    terminal_id,
    nombre,
    tipo_punto,
    ciudad_id,
    ciudad,
    provincia,
    bool_or(es_origen) AS permite_embarque,
    bool_or(es_destino) AS permite_desembarque,
    bool_or(tiene_viajes_futuros) AS tiene_viajes_futuros
  FROM (
    SELECT modalidad, orig_tid AS terminal_id, orig_nombre AS nombre, orig_tipo AS tipo_punto,
           orig_cid AS ciudad_id, orig_ciudad AS ciudad, orig_prov AS provincia,
           true AS es_origen, false AS es_destino, tiene_viajes_futuros
    FROM tramos_activos
    UNION ALL
    SELECT modalidad, dest_tid AS terminal_id, dest_nombre AS nombre, dest_tipo AS tipo_punto,
           dest_cid AS ciudad_id, dest_ciudad AS ciudad, dest_prov AS provincia,
           false AS es_origen, true AS es_destino, tiene_viajes_futuros
    FROM tramos_activos
  ) raw_pts
  GROUP BY modalidad, terminal_id, nombre, tipo_punto, ciudad_id, ciudad, provincia
),
alcances_por_terminal AS (
  SELECT
    p.modalidad,
    p.terminal_id,
    coalesce((
      SELECT jsonb_agg(DISTINCT t.dest_tid)
      FROM tramos_activos t
      WHERE t.modalidad = p.modalidad AND t.orig_tid = p.terminal_id
    ), '[]'::jsonb) AS destinos_terminal_ids,
    coalesce((
      SELECT jsonb_agg(DISTINCT t.orig_tid)
      FROM tramos_activos t
      WHERE t.modalidad = p.modalidad AND t.dest_tid = p.terminal_id
    ), '[]'::jsonb) AS origenes_terminal_ids
  FROM puntos_por_modalidad p
)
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
       ), '[]'::jsonb),
       'terminales_detalle', coalesce((
         SELECT jsonb_agg(jsonb_build_object('id', t.id, 'nombre', t.nombre) ORDER BY t.nombre)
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
 ), '[]'::jsonb),
 'intraprovincial', jsonb_build_object(
   'provincias', coalesce((SELECT jsonb_agg(p ORDER BY p) FROM provincias_intra), '[]'::jsonb),
   'cooperativas', coalesce((
     SELECT jsonb_agg(jsonb_build_object('id', id, 'nombre', nombre, 'provincia', provincia, 'ambito_operacion', ambito_operacion) ORDER BY nombre)
     FROM coops_intra
   ), '[]'::jsonb),
   'ciudades', coalesce((
     SELECT jsonb_agg(
       jsonb_build_object(
         'id', ci.id,
         'nombre', ci.nombre,
         'provincia', ci.provincia,
         'terminales', coalesce((
           SELECT jsonb_agg(t.nombre ORDER BY t.nombre)
           FROM transporte.terminales t
           LEFT JOIN transporte.cooperativas c ON c.id = t.cooperativa_id
           WHERE t.ciudad_id = ci.id
             AND t.activa
             AND (c.id IS NULL OR c.activa)
         ), '[]'::jsonb),
         'terminales_detalle', coalesce((
           SELECT jsonb_agg(
             jsonb_build_object(
               'id', t.id,
               'nombre', t.nombre,
               'tipo_punto', coalesce(t.tipo_punto, 'TERMINAL')
             ) ORDER BY CASE WHEN coalesce(t.tipo_punto, 'TERMINAL') <> 'TERMINAL' THEN 0 ELSE 1 END, t.nombre
           )
           FROM transporte.terminales t
           LEFT JOIN transporte.cooperativas c ON c.id = t.cooperativa_id
           WHERE t.ciudad_id = ci.id
             AND t.activa
             AND (c.id IS NULL OR c.activa)
         ), '[]'::jsonb)
       ) ORDER BY ci.provincia, ci.nombre
     )
     FROM transporte.ciudades ci
     WHERE ci.activa
       AND (
         ci.provincia IN (SELECT p FROM provincias_intra)
         OR EXISTS (
           SELECT 1 FROM transporte.terminales t
           WHERE t.ciudad_id = ci.id AND t.activa
             AND (coalesce(t.tipo_punto, 'TERMINAL') <> 'TERMINAL' OR t.cooperativa_id IS NOT NULL)
         )
       )
       AND EXISTS (
         SELECT 1 FROM transporte.terminales t
         LEFT JOIN transporte.cooperativas c ON c.id = t.cooperativa_id
         WHERE t.ciudad_id = ci.id AND t.activa AND (c.id IS NULL OR c.activa)
       )
   ), '[]'::jsonb)
 ),
 'busqueda_publica', jsonb_build_object(
   'interprovincial', jsonb_build_object(
     'provincias', coalesce((
       SELECT jsonb_agg(p ORDER BY p) FROM (
         SELECT DISTINCT orig_prov AS p FROM tramos_activos WHERE modalidad = 'INTERPROVINCIAL'
         UNION
         SELECT DISTINCT dest_prov AS p FROM tramos_activos WHERE modalidad = 'INTERPROVINCIAL'
       ) s
     ), '[]'::jsonb),
     'cooperativas', coalesce((
       SELECT jsonb_agg(jsonb_build_object('id', id, 'nombre', nombre, 'provincia', NULL, 'ambito_operacion', 'INTERPROVINCIAL') ORDER BY nombre)
       FROM (
         SELECT DISTINCT cooperativa_id AS id, coop_nombre AS nombre
         FROM tramos_activos
         WHERE modalidad = 'INTERPROVINCIAL'
       ) s
     ), '[]'::jsonb),
     'ubicaciones', coalesce((
       SELECT jsonb_agg(
         jsonb_build_object(
           'terminal_id', pm.terminal_id,
           'nombre', pm.nombre,
           'tipo_punto', pm.tipo_punto,
           'ciudad_id', pm.ciudad_id,
           'ciudad', pm.ciudad,
           'provincia', pm.provincia,
           'permite_embarque', pm.permite_embarque,
           'permite_desembarque', pm.permite_desembarque,
           'tiene_viajes_futuros', pm.tiene_viajes_futuros,
           'destinos_terminal_ids', al.destinos_terminal_ids,
           'origenes_terminal_ids', al.origenes_terminal_ids
         )
         ORDER BY
           CASE pm.ciudad
             WHEN 'Quito' THEN 1
             WHEN 'Guayaquil' THEN 2
             WHEN 'Ambato' THEN 3
             WHEN 'Cuenca' THEN 4
             WHEN 'Esmeraldas' THEN 5
             ELSE 6
           END,
           pm.provincia,
           pm.ciudad,
           CASE WHEN pm.tipo_punto = 'TERMINAL' THEN 0 ELSE 1 END,
           pm.nombre
       )
       FROM puntos_por_modalidad pm
       JOIN alcances_por_terminal al ON al.modalidad = pm.modalidad AND al.terminal_id = pm.terminal_id
       WHERE pm.modalidad = 'INTERPROVINCIAL'
     ), '[]'::jsonb)
   ),
   'intraprovincial', jsonb_build_object(
     'provincias', coalesce((
       SELECT jsonb_agg(p ORDER BY p) FROM (
         SELECT DISTINCT orig_prov AS p FROM tramos_activos WHERE modalidad = 'INTRAPROVINCIAL'
         UNION
         SELECT DISTINCT co.provincia AS p FROM coops_intra co WHERE nullif(trim(co.provincia), '') IS NOT NULL
       ) s
     ), '[]'::jsonb),
     'cooperativas', coalesce((
       SELECT jsonb_agg(jsonb_build_object('id', id, 'nombre', nombre, 'provincia', provincia, 'ambito_operacion', ambito_operacion) ORDER BY nombre)
       FROM coops_intra
     ), '[]'::jsonb),
     'ubicaciones', coalesce((
       SELECT jsonb_agg(
         jsonb_build_object(
           'terminal_id', pm.terminal_id,
           'nombre', pm.nombre,
           'tipo_punto', pm.tipo_punto,
           'ciudad_id', pm.ciudad_id,
           'ciudad', pm.ciudad,
           'provincia', pm.provincia,
           'permite_embarque', pm.permite_embarque,
           'permite_desembarque', pm.permite_desembarque,
           'tiene_viajes_futuros', pm.tiene_viajes_futuros,
           'destinos_terminal_ids', al.destinos_terminal_ids,
           'origenes_terminal_ids', al.origenes_terminal_ids
         )
         ORDER BY
           CASE pm.ciudad
             WHEN 'Quito' THEN 1
             WHEN 'Guayaquil' THEN 2
             WHEN 'Ambato' THEN 3
             WHEN 'Cuenca' THEN 4
             WHEN 'Esmeraldas' THEN 5
             ELSE 6
           END,
           pm.provincia,
           pm.ciudad,
           CASE WHEN pm.tipo_punto = 'TERMINAL' THEN 0 ELSE 1 END,
           pm.nombre
       )
       FROM puntos_por_modalidad pm
       JOIN alcances_por_terminal al ON al.modalidad = pm.modalidad AND al.terminal_id = pm.terminal_id
       WHERE pm.modalidad = 'INTRAPROVINCIAL'
     ), '[]'::jsonb)
   )
 )
);
$function$;

CREATE OR REPLACE FUNCTION transporte.compra_buscar(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'transporte', 'pg_catalog'
AS $function$
DECLARE
  v_modalidad text := upper(coalesce(nullif(trim(p->>'modalidad'), ''), 'INTERPROVINCIAL'));
  v_origen uuid := nullif(trim(coalesce(p->>'origen', '')), '')::uuid;
  v_destino uuid := nullif(trim(coalesce(p->>'destino', '')), '')::uuid;
  v_origen_term uuid := nullif(trim(coalesce(p->>'origen_terminal', '')), '')::uuid;
  v_destino_term uuid := nullif(trim(coalesce(p->>'destino_terminal', '')), '')::uuid;
  v_provincia text := nullif(trim(coalesce(p->>'provincia', '')), '');
  v_fecha date := nullif(trim(coalesce(p->>'fecha', '')), '')::date;
  v_cant_raw integer := nullif(trim(coalesce(p->>'cantidad', '')), '')::integer;
  v_min_plazas integer := CASE WHEN v_cant_raw IS NULL THEN 1 ELSE greatest(1, least(v_cant_raw, 10)) END;
  v_cursor integer := greatest(0, coalesce(nullif(trim(coalesce(p->>'cursor', '')), '')::integer, 0));
  v_hoy date := (now() AT TIME ZONE 'America/Guayaquil')::date;
  v_desde date;
  v_hasta date;
  v_ventana text;
  v_res jsonb;
BEGIN
  IF v_fecha IS NOT NULL THEN
    v_desde := v_fecha;
    v_hasta := v_fecha;
    v_ventana := 'EXACTA';
  ELSE
    v_desde := v_hoy;
    v_hasta := v_hoy + 14;
    v_ventana := 'PROXIMOS';
  END IF;

  WITH route_prov AS (
    SELECT rp.ruta_id,
           min(rp.orden) AS min_orden,
           max(rp.orden) AS max_orden,
           count(DISTINCT ct.provincia) AS num_provs
    FROM transporte.ruta_paradas rp
    JOIN transporte.terminales te ON te.id = rp.terminal_id
    JOIN transporte.ciudades ct ON ct.id = te.ciudad_id
    GROUP BY rp.ruta_id
  ),
  candidatos AS (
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
    JOIN transporte.rutas r ON r.id = f.ruta_id
    JOIN route_prov bounds ON bounds.ruta_id = f.ruta_id
    JOIN transporte.buses b ON b.id = v.bus_id
    JOIN transporte.ruta_paradas po ON po.ruta_id = f.ruta_id
    JOIN transporte.terminales tor ON tor.id = po.terminal_id
    JOIN transporte.ciudades cio ON cio.id = tor.ciudad_id
    JOIN transporte.ruta_paradas pd ON pd.ruta_id = f.ruta_id
    JOIN transporte.terminales tde ON tde.id = pd.terminal_id
    JOIN transporte.ciudades cid ON cid.id = tde.ciudad_id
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
      AND co.activa AND f.activa AND r.activa AND b.activo
      AND tor.activa AND cio.activa AND (tor.cooperativa_id IS NULL OR tor.cooperativa_id = v.cooperativa_id)
      AND tde.activa AND cid.activa AND (tde.cooperativa_id IS NULL OR tde.cooperativa_id = v.cooperativa_id)
      AND (
        CASE
          WHEN v_modalidad = 'INTRAPROVINCIAL' THEN
            bounds.num_provs = 1
            AND cio.provincia = cid.provincia
            AND (
              v_provincia IS NULL
              OR (lower(cio.provincia) = lower(v_provincia) AND lower(cid.provincia) = lower(v_provincia))
            )
          ELSE
            co.ambito_operacion = 'INTERPROVINCIAL'
            AND bounds.num_provs > 1
            AND cio.provincia <> cid.provincia
        END
      )
      AND v.salida >= ((v_desde - interval '1 day')::timestamp AT TIME ZONE 'America/Guayaquil')
      AND v.salida < ((v_hasta + interval '2 days')::timestamp AT TIME ZONE 'America/Guayaquil')
      AND (v.salida + po.minutos_desde_origen * interval '1 minute') > now()
      AND ((v.salida + po.minutos_desde_origen * interval '1 minute') AT TIME ZONE 'America/Guayaquil')::date BETWEEN v_desde AND v_hasta
      AND (v_origen IS NULL OR tor.ciudad_id = v_origen)
      AND (v_destino IS NULL OR tde.ciudad_id = v_destino)
      AND (v_origen_term IS NULL OR tor.id = v_origen_term)
      AND (v_destino_term IS NULL OR tde.id = v_destino_term)
      AND po.orden < pd.orden
      AND (
        CASE
          WHEN v_origen IS NULL AND v_origen_term IS NULL AND v_destino IS NULL AND v_destino_term IS NULL THEN
            po.orden = bounds.min_orden AND pd.orden = bounds.max_orden
          WHEN (v_origen IS NOT NULL OR v_origen_term IS NOT NULL) AND v_destino IS NULL AND v_destino_term IS NULL THEN
            (f.tipo_viaje = 'CON_PARADAS' OR po.orden = bounds.min_orden) AND pd.orden = bounds.max_orden
          WHEN v_origen IS NULL AND v_origen_term IS NULL AND (v_destino IS NOT NULL OR v_destino_term IS NOT NULL) THEN
            po.orden = bounds.min_orden AND (f.tipo_viaje = 'CON_PARADAS' OR pd.orden = bounds.max_orden)
          ELSE
            f.tipo_viaje = 'CON_PARADAS' OR (po.orden = bounds.min_orden AND pd.orden = bounds.max_orden)
        END
      )
      AND (nullif(p->>'cooperativa', '') IS NULL OR co.id = (p->>'cooperativa')::uuid)
      AND (nullif(p->>'tipo_viaje', '') IS NULL OR f.tipo_viaje = p->>'tipo_viaje')
      AND (nullif(p->>'chasis', '') IS NULL OR b.chasis ILIKE '%' || (p->>'chasis') || '%')
      AND (nullif(p->>'carroceria', '') IS NULL OR b.carroceria ILIKE '%' || (p->>'carroceria') || '%')
      AND x.libres >= v_min_plazas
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
    SELECT * FROM filtrados WHERE rn > v_cursor ORDER BY rn LIMIT 12
  )
  SELECT jsonb_build_object(
    'data', coalesce((
      SELECT jsonb_agg(
        transporte.compra_viaje_datos(id, o, d) || jsonb_build_object('plazas_disponibles', libres, 'tarifa_desde_centavos', precio)
        ORDER BY rn
      ) FROM pagina
    ), '[]'::jsonb),
    'next_cursor', CASE WHEN (SELECT max(rn) FROM filtrados) > (SELECT max(rn) FROM pagina) THEN (SELECT max(rn)::text FROM pagina) ELSE NULL END,
    'ventana_fecha', v_ventana,
    'fecha_referencia', v_desde::text
  ) INTO v_res;

  RETURN v_res;
END
$function$;

CREATE OR REPLACE FUNCTION transporte.compra_rutas_activas(p jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'transporte', 'pg_catalog'
AS $function$
WITH params AS (
  SELECT
    upper(coalesce(nullif(trim(p->>'modalidad'), ''), 'INTERPROVINCIAL')) AS modalidad,
    nullif(trim(coalesce(p->>'origen', '')), '')::uuid AS origen,
    nullif(trim(coalesce(p->>'destino', '')), '')::uuid AS destino,
    nullif(trim(coalesce(p->>'origen_terminal', '')), '')::uuid AS origen_term,
    nullif(trim(coalesce(p->>'destino_terminal', '')), '')::uuid AS destino_term,
    nullif(trim(coalesce(p->>'provincia', '')), '') AS provincia,
    nullif(trim(coalesce(p->>'cooperativa', '')), '')::uuid AS cooperativa,
    nullif(trim(coalesce(p->>'tipo_viaje', '')), '') AS tipo_viaje
),
route_prov AS (
  SELECT rp.ruta_id,
         min(rp.orden) AS min_orden,
         max(rp.orden) AS max_orden,
         count(DISTINCT ct.provincia) AS num_provs
  FROM transporte.ruta_paradas rp
  JOIN transporte.terminales te ON te.id = rp.terminal_id
  JOIN transporte.ciudades ct ON ct.id = te.ciudad_id
  GROUP BY rp.ruta_id
),
coincidencias AS (
  SELECT DISTINCT ON (f.id)
    f.id AS frecuencia_id,
    f.ruta_id,
    f.codigo,
    r.nombre AS ruta,
    co.id AS cooperativa_id,
    co.nombre AS cooperativa,
    f.tipo_viaje,
    to_char(f.hora_salida, 'HH24:MI') AS hora_salida,
    CASE WHEN rp_stat.num_provs = 1 OR co.ambito_operacion IN ('URBANA', 'RURAL') THEN 'INTRAPROVINCIAL' ELSE 'INTERPROVINCIAL' END AS modalidad,
    CASE WHEN rp_stat.num_provs = 1 OR co.ambito_operacion IN ('URBANA', 'RURAL') THEN coalesce(co.provincia, cio.provincia) ELSE NULL END AS provincia,
    jsonb_build_object(
      'orden', po.orden,
      'ciudad_id', cio.id,
      'ciudad', cio.nombre,
      'provincia', cio.provincia,
      'terminal_id', tor.id,
      'terminal', tor.nombre,
      'tipo_punto', coalesce(tor.tipo_punto, 'TERMINAL')
    ) AS origen,
    jsonb_build_object(
      'orden', pd.orden,
      'ciudad_id', cid.id,
      'ciudad', cid.nombre,
      'provincia', cid.provincia,
      'terminal_id', tde.id,
      'terminal', tde.nombre,
      'tipo_punto', coalesce(tde.tipo_punto, 'TERMINAL')
    ) AS destino,
    (
      SELECT jsonb_agg(
        jsonb_build_object(
          'orden', rp.orden,
          'terminal_id', te.id,
          'terminal', te.nombre,
          'tipo_punto', coalesce(te.tipo_punto, 'TERMINAL'),
          'ciudad', ct.nombre,
          'provincia', ct.provincia,
          'minutos', rp.minutos_desde_origen
        ) ORDER BY rp.orden
      )
      FROM transporte.ruta_paradas rp
      JOIN transporte.terminales te ON te.id = rp.terminal_id
      JOIN transporte.ciudades ct ON ct.id = te.ciudad_id
      WHERE rp.ruta_id = f.ruta_id
    ) AS paradas,
    (
      SELECT count(*)::int
      FROM transporte.viajes v
      WHERE v.frecuencia_id = f.id
        AND v.estado = 'PUBLICADO'
        AND (v.salida + po.minutos_desde_origen * interval '1 minute') > now()
    ) AS viajes_proximos,
    (
      SELECT min(v.salida + po.minutos_desde_origen * interval '1 minute')
      FROM transporte.viajes v
      WHERE v.frecuencia_id = f.id
        AND v.estado = 'PUBLICADO'
        AND (v.salida + po.minutos_desde_origen * interval '1 minute') > now()
    ) AS proxima_salida
  FROM params pr
  JOIN transporte.frecuencias f ON f.activa
  JOIN transporte.rutas r ON r.id = f.ruta_id AND r.activa
  JOIN transporte.cooperativas co ON co.id = f.cooperativa_id AND co.activa
  JOIN route_prov rp_stat ON rp_stat.ruta_id = f.ruta_id
  JOIN transporte.ruta_paradas po ON po.ruta_id = f.ruta_id
  JOIN transporte.terminales tor ON tor.id = po.terminal_id AND tor.activa
  JOIN transporte.ciudades cio ON cio.id = tor.ciudad_id AND cio.activa
  JOIN transporte.ruta_paradas pd ON pd.ruta_id = f.ruta_id
  JOIN transporte.terminales tde ON tde.id = pd.terminal_id AND tde.activa
  JOIN transporte.ciudades cid ON cid.id = tde.ciudad_id AND cid.activa
  WHERE (tor.cooperativa_id IS NULL OR tor.cooperativa_id = co.id)
    AND (tde.cooperativa_id IS NULL OR tde.cooperativa_id = co.id)
    AND po.orden < pd.orden
    AND (
      CASE
        WHEN pr.modalidad = 'INTRAPROVINCIAL' THEN
          rp_stat.num_provs = 1
          AND cio.provincia = cid.provincia
          AND (
            pr.provincia IS NULL
            OR (lower(cio.provincia) = lower(pr.provincia) AND lower(cid.provincia) = lower(pr.provincia))
          )
        ELSE
          co.ambito_operacion = 'INTERPROVINCIAL'
          AND rp_stat.num_provs > 1
          AND cio.provincia <> cid.provincia
      END
    )
    AND (pr.origen IS NULL OR tor.ciudad_id = pr.origen)
    AND (pr.destino IS NULL OR tde.ciudad_id = pr.destino)
    AND (pr.origen_term IS NULL OR tor.id = pr.origen_term)
    AND (pr.destino_term IS NULL OR tde.id = pr.destino_term)
    AND (pr.cooperativa IS NULL OR co.id = pr.cooperativa)
    AND (pr.tipo_viaje IS NULL OR f.tipo_viaje = pr.tipo_viaje)
    AND (
      CASE
        WHEN pr.origen IS NULL AND pr.origen_term IS NULL AND pr.destino IS NULL AND pr.destino_term IS NULL THEN
          po.orden = rp_stat.min_orden AND pd.orden = rp_stat.max_orden
        WHEN (pr.origen IS NOT NULL OR pr.origen_term IS NOT NULL) AND pr.destino IS NULL AND pr.destino_term IS NULL THEN
          (f.tipo_viaje = 'CON_PARADAS' OR po.orden = rp_stat.min_orden) AND pd.orden = rp_stat.max_orden
        WHEN pr.origen IS NULL AND pr.origen_term IS NULL AND (pr.destino IS NOT NULL OR pr.destino_term IS NOT NULL) THEN
          po.orden = rp_stat.min_orden AND (f.tipo_viaje = 'CON_PARADAS' OR pd.orden = rp_stat.max_orden)
        ELSE
          f.tipo_viaje = 'CON_PARADAS' OR (po.orden = rp_stat.min_orden AND pd.orden = rp_stat.max_orden)
      END
    )
  ORDER BY f.id, po.orden, pd.orden DESC
)
SELECT coalesce((
  SELECT jsonb_agg(row_to_json(c) ORDER BY c.viajes_proximos DESC, c.hora_salida ASC, c.cooperativa, c.codigo)
  FROM (
    SELECT * FROM coincidencias
    LIMIT 24
  ) c
), '[]'::jsonb);
$function$;

GRANT EXECUTE ON FUNCTION transporte.compra_rutas_activas(jsonb) TO transporte_runtime;
