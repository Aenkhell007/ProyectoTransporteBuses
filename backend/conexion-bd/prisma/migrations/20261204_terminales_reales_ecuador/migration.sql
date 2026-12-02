BEGIN;

-- 1. Reemplazar en sitio las terminales demo/prueba existentes conservando integridad referencial
UPDATE transporte.terminales t
SET nombre = 'Terminal Terrestre Ingahurco',
    tipo_punto = 'TERMINAL',
    direccion = 'Av. Las Américas y Nicaragua',
    cooperativa_id = NULL,
    activa = true,
    updated_at = now()
FROM transporte.ciudades c
WHERE t.ciudad_id = c.id
  AND c.nombre = 'Ambato'
  AND t.nombre = 'DEMO Oficina Ambato'
  AND NOT EXISTS (
    SELECT 1 FROM transporte.terminales x
    WHERE x.ciudad_id = t.ciudad_id AND x.nombre = 'Terminal Terrestre Ingahurco' AND x.id <> t.id
  );

UPDATE transporte.terminales t
SET nombre = 'Terminal Terrestre Quitumbe',
    tipo_punto = 'TERMINAL',
    direccion = 'Av. Cóndor Ñan y Av. Mariscal Sucre',
    cooperativa_id = NULL,
    activa = true,
    updated_at = now()
FROM transporte.ciudades c
WHERE t.ciudad_id = c.id
  AND c.nombre = 'Quito'
  AND t.nombre = 'DEMO Oficina Quito'
  AND NOT EXISTS (
    SELECT 1 FROM transporte.terminales x
    WHERE x.ciudad_id = t.ciudad_id AND x.nombre = 'Terminal Terrestre Quitumbe' AND x.id <> t.id
  );

UPDATE transporte.terminales t
SET nombre = 'Terminal Terrestre Carcelén',
    tipo_punto = 'TERMINAL',
    direccion = 'Av. Eloy Alfaro y Jaime Roldós Aguilera',
    cooperativa_id = NULL,
    activa = true,
    updated_at = now()
FROM transporte.ciudades c
WHERE t.ciudad_id = c.id
  AND c.nombre = 'Quito'
  AND t.nombre = 'Terminal de prueba Quito'
  AND NOT EXISTS (
    SELECT 1 FROM transporte.terminales x
    WHERE x.ciudad_id = t.ciudad_id AND x.nombre = 'Terminal Terrestre Carcelén' AND x.id <> t.id
  );

UPDATE transporte.terminales t
SET nombre = 'Terminal Terrestre de Guayaquil',
    tipo_punto = 'TERMINAL',
    direccion = 'Av. Benjamín Rosales Aspiazu',
    cooperativa_id = NULL,
    activa = true,
    updated_at = now()
FROM transporte.ciudades c
WHERE t.ciudad_id = c.id
  AND c.nombre = 'Guayaquil'
  AND t.nombre = 'Terminal de prueba Guayaquil'
  AND NOT EXISTS (
    SELECT 1 FROM transporte.terminales x
    WHERE x.ciudad_id = t.ciudad_id AND x.nombre = 'Terminal Terrestre de Guayaquil' AND x.id <> t.id
  );

-- 2. Eliminar cualquier otra terminal ficticia (demo/prueba) sin uso y desactivar si tuviera histórico
DELETE FROM transporte.terminales t
WHERE (t.nombre ILIKE '%demo%' OR t.nombre ILIKE '%prueba%')
  AND NOT EXISTS (SELECT 1 FROM transporte.ruta_paradas rp WHERE rp.terminal_id = t.id);

UPDATE transporte.terminales t
SET activa = false, updated_at = now()
WHERE (t.nombre ILIKE '%demo%' OR t.nombre ILIKE '%prueba%')
  AND t.activa = true;

-- 3. Estandarizar terminales interprovinciales principales en las 24 provincias del Ecuador
INSERT INTO transporte.terminales (ciudad_id, nombre, direccion, tipo_punto, cooperativa_id, activa)
SELECT c.id, v.terminal, v.direccion, 'TERMINAL', NULL, true
FROM (
  VALUES
    -- Pichincha
    ('Pichincha', 'Quito', 'Terminal Terrestre Quitumbe', 'Av. Cóndor Ñan y Av. Mariscal Sucre'),
    ('Pichincha', 'Quito', 'Terminal Terrestre Carcelén', 'Av. Eloy Alfaro y Jaime Roldós Aguilera'),
    -- Tungurahua
    ('Tungurahua', 'Ambato', 'Terminal Terrestre Ingahurco', 'Av. Las Américas y Nicaragua'),
    ('Tungurahua', 'Ambato', 'Terminal Terrestre Sur Ambato', 'Av. Bolivariana y Panamericana Sur, Huachi Grande'),
    ('Tungurahua', 'Baños de Agua Santa', 'Terminal Terrestre Baños de Agua Santa', 'Av. Amazonas y Eloy Alfaro'),
    -- Guayas
    ('Guayas', 'Guayaquil', 'Terminal Terrestre de Guayaquil', 'Av. Benjamín Rosales Aspiazu'),
    ('Guayas', 'Guayaquil', 'Terminal Terrestre Municipal Pascuales', 'Vía a Daule km 14.5'),
    -- Azuay
    ('Azuay', 'Cuenca', 'Terminal Terrestre Cuenca', 'Av. España y Gil Ramírez Dávalos'),
    -- Bolívar
    ('Bolívar', 'Guaranda', 'Terminal Terrestre Guaranda', 'Av. Ernesto Che Guevara'),
    -- Cañar
    ('Cañar', 'Azogues', 'Terminal Terrestre Azogues', 'Av. 16 de Abril'),
    ('Cañar', 'La Troncal', 'Terminal Terrestre La Troncal', 'Av. 4 de Noviembre'),
    -- Carchi
    ('Carchi', 'Tulcán', 'Terminal Terrestre Tulcán', 'Av. Veintimilla'),
    -- Chimborazo
    ('Chimborazo', 'Riobamba', 'Terminal Terrestre Riobamba', 'Av. La Prensa y Daniel León Borja'),
    -- Cotopaxi
    ('Cotopaxi', 'Latacunga', 'Terminal Terrestre Latacunga', 'Panamericana Sur y Luis Fernando Ruiz'),
    -- El Oro
    ('El Oro', 'Machala', 'Terminal Terrestre Machala', 'Av. Ferroviaria y Circunvalación Norte'),
    ('El Oro', 'Huaquillas', 'Terminal Terrestre Huaquillas', 'Av. Teniente Cordovez'),
    -- Esmeraldas
    ('Esmeraldas', 'Esmeraldas', 'Terminal Terrestre Esmeraldas', 'Av. Jaime Roldós Aguilera, Las Palmas'),
    ('Esmeraldas', 'Quinindé', 'Terminal Terrestre Quinindé', 'Av. 6 de Diciembre'),
    -- Galápagos
    ('Galápagos', 'San Cristóbal', 'Terminal Terrestre San Cristóbal', 'Puerto Baquerizo Moreno'),
    ('Galápagos', 'Santa Cruz', 'Terminal Terrestre Santa Cruz', 'Puerto Ayora'),
    -- Imbabura
    ('Imbabura', 'Ibarra', 'Terminal Terrestre Ibarra', 'Av. Eugenio Espejo y Aurelio Espinosa Pólit'),
    ('Imbabura', 'Otavalo', 'Terminal Terrestre Otavalo', 'Panamericana Norte y Av. de los Corazas'),
    -- Loja
    ('Loja', 'Loja', 'Terminal Terrestre Reina del Cisne (Loja)', 'Av. 8 de Diciembre y Isidro Ayora'),
    -- Los Ríos
    ('Los Ríos', 'Babahoyo', 'Terminal Terrestre Babahoyo', 'Av. Enrique Ponce Luque'),
    ('Los Ríos', 'Quevedo', 'Terminal Terrestre Quevedo', 'Av. Walter Andrade Fajardo'),
    -- Manabí
    ('Manabí', 'Portoviejo', 'Terminal Terrestre Portoviejo', 'Av. 15 de Abril y Paso Lateral'),
    ('Manabí', 'Manta', 'Terminal Terrestre Manta', 'Vía Circunvalación (Luis Valdivieso Morán)'),
    -- Morona Santiago
    ('Morona Santiago', 'Morona (Macas)', 'Terminal Terrestre Macas', 'Av. Simón Bolívar y 29 de Mayo'),
    -- Napo
    ('Napo', 'Tena', 'Terminal Terrestre Tena', 'Av. 15 de Noviembre y Vía a Archidona'),
    -- Orellana
    ('Orellana', 'Francisco de Orellana', 'Terminal Terrestre El Coca (Francisco de Orellana)', 'Vía a Lago Agrio km 1.5'),
    -- Pastaza
    ('Pastaza', 'Pastaza (Puyo)', 'Terminal Terrestre Pastaza (Puyo)', 'Av. Alberto Zambrano Palacios'),
    -- Santa Elena
    ('Santa Elena', 'Santa Elena', 'Terminal Terrestre Sumpa (Santa Elena)', 'Vía a Ballenita km 1.5'),
    -- Santo Domingo de los Tsáchilas
    ('Santo Domingo de los Tsáchilas', 'Santo Domingo', 'Terminal Terrestre Santo Domingo', 'Av. Abraham Calazacón y Río Toachi'),
    -- Sucumbíos
    ('Sucumbíos', 'Nueva Loja (Lago Agrio)', 'Terminal Terrestre Nueva Loja (Lago Agrio)', 'Av. Quito y Circunvalación'),
    -- Zamora Chinchipe
    ('Zamora Chinchipe', 'Zamora', 'Terminal Terrestre Zamora', 'Av. del Maestro')
) AS v(provincia, ciudad, terminal, direccion)
JOIN transporte.ciudades c
  ON lower(trim(c.provincia)) = lower(trim(v.provincia))
 AND lower(trim(c.nombre)) = lower(trim(v.ciudad))
ON CONFLICT (ciudad_id, nombre) DO UPDATE
SET tipo_punto = 'TERMINAL',
    cooperativa_id = NULL,
    activa = true,
    direccion = COALESCE(EXCLUDED.direccion, transporte.terminales.direccion),
    updated_at = now();

-- Remover nombres genéricos redundantes cuando se creó el nombre oficial de ciudad/terminal (solo si no están referenciados)
DELETE FROM transporte.terminales t
USING transporte.ciudades c
WHERE t.ciudad_id = c.id
  AND t.tipo_punto = 'TERMINAL'
  AND t.cooperativa_id IS NULL
  AND (
    (c.nombre = 'Loja' AND t.nombre = 'Terminal Terrestre Loja') OR
    (c.nombre = 'Morona (Macas)' AND t.nombre = 'Terminal Terrestre Morona (Macas)') OR
    (c.nombre = 'Francisco de Orellana' AND t.nombre = 'Terminal Terrestre Francisco de Orellana') OR
    (c.nombre = 'Santa Elena' AND t.nombre = 'Terminal Terrestre Santa Elena')
  )
  AND NOT EXISTS (SELECT 1 FROM transporte.ruta_paradas rp WHERE rp.terminal_id = t.id);

COMMIT;
