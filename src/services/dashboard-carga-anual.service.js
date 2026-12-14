const db = require('../config/db');

exports.getCargaAnual = async (arsUnidadId, anio) => {
  const { rows } = await db.query(
    `WITH cuadrantes AS (
       SELECT id, nombre, mes_referencia, fecha_inicio, fecha_fin
         FROM cuadrantes_planificacion
        WHERE ars_unidad_id = $1 AND anio_referencia = $2
          AND estado <> 'archivado'
     ),
     asignadas AS (
       SELECT c.id AS cuadrante_id, a.id AS asignacion_id, a.agente_id,
              a.fecha, ag.peloton_id
         FROM cuadrantes c
         JOIN cuadrantes_planificacion_dias d ON d.cuadrante_id = c.id
         JOIN asignaciones a ON a.ars_unidad_id = $1 AND a.fecha = d.fecha
         JOIN agentes ag ON ag.id = a.agente_id AND ag.ars_unidad_id = $1
     ),
     personal AS (
       SELECT cuadrante_id, peloton_id, COUNT(DISTINCT agente_id)::int AS agentes
         FROM asignadas
        GROUP BY cuadrante_id, peloton_id
     ),
     cargas AS (
       SELECT a.cuadrante_id, a.peloton_id, act.grupo_id,
              COUNT(DISTINCT (a.agente_id, a.fecha, s.actividad_id))::int AS total
         FROM asignadas a
         JOIN asignaciones_servicios s ON s.asignacion_id = a.asignacion_id
           AND s.ars_unidad_id = $1
         JOIN actividades act ON act.id_actividad = s.actividad_id
        GROUP BY a.cuadrante_id, a.peloton_id, act.grupo_id
     )
     SELECT c.id AS cuadrante_id, c.nombre AS cuadrante_nombre, c.mes_referencia,
            c.fecha_inicio::text, c.fecha_fin::text,
            p.peloton_id, COALESCE(ap.descripcion, 'Sin pelotón') AS peloton_nombre,
            p.agentes, car.grupo_id, COALESCE(g.nombre, 'Sin grupo') AS grupo_nombre,
            car.total
       FROM cuadrantes c
       LEFT JOIN personal p ON p.cuadrante_id = c.id
       LEFT JOIN agentes_peloton ap ON ap.id_peloton = p.peloton_id
       LEFT JOIN cargas car ON car.cuadrante_id = p.cuadrante_id
         AND car.peloton_id IS NOT DISTINCT FROM p.peloton_id
       LEFT JOIN grupos_actividad g ON g.id_grupo = car.grupo_id
      ORDER BY c.mes_referencia, c.fecha_inicio, c.id, peloton_nombre, grupo_nombre`,
    [arsUnidadId, anio]
  );

  const cuadrantes = new Map();
  const pelotones = new Map();
  const grupos = new Map();
  for (const row of rows) {
    const cuadranteId = Number(row.cuadrante_id);
    if (!cuadrantes.has(cuadranteId)) {
      cuadrantes.set(cuadranteId, {
        id: cuadranteId, nombre: row.cuadrante_nombre,
        mes: Number(row.mes_referencia),
        fecha_inicio: row.fecha_inicio, fecha_fin: row.fecha_fin,
        personal: {}, cargas: {},
      });
    }
    if (row.agentes == null) continue;
    const pelotonId = row.peloton_id == null ? 'sin-peloton' : String(row.peloton_id);
    const cuadrante = cuadrantes.get(cuadranteId);
    pelotones.set(pelotonId, { id: pelotonId, nombre: row.peloton_nombre });
    cuadrante.personal[pelotonId] = Number(row.agentes);
    if (row.total == null) continue;
    const grupoId = row.grupo_id == null ? 'sin-grupo' : String(row.grupo_id);
    grupos.set(grupoId, { id: grupoId, nombre: row.grupo_nombre });
    if (!cuadrante.cargas[pelotonId]) cuadrante.cargas[pelotonId] = {};
    cuadrante.cargas[pelotonId][grupoId] = Number(row.total);
  }
  const porNombre = (a, b) => a.nombre.localeCompare(b.nombre, 'es');
  return {
    cuadrantes: Array.from(cuadrantes.values()),
    pelotones: Array.from(pelotones.values()).sort(porNombre),
    grupos: Array.from(grupos.values()).sort(porNombre),
  };
};
