const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/config/db');
const service = require('../src/services/asignaciones.service');
const { parseAsignacionesCsv } = require('../src/utils/asignacionesImportCsv');

test('interpreta cabecera opcional, comillas y pernoctas sin alterar el TIP', () => {
  const csv = Buffer.from("\uFEFFTIP;fecha;actividad;pernocta\nZ99999Z;21/06/2026;'AC';Sí\nA00001B;22/06/2026;\"EX\";No");
  assert.deepEqual(parseAsignacionesCsv(csv), [
    { fila: 2, tip: 'Z99999Z', fecha: '2026-06-21', actividad: 'AC', pernocta: true },
    { fila: 3, tip: 'A00001B', fecha: '2026-06-22', actividad: 'EX', pernocta: false },
  ]);
  assert.equal(parseAsignacionesCsv(Buffer.from('Z99999Z;21/06/2026;AC;No'))[0].fila, 1);
});

test('rechaza fechas, pernoctas y celdas duplicadas antes de importar', () => {
  const csv = Buffer.from('Z99999Z;31/02/2026;AC;No\nZ99999Z;21/06/2026;AC;Sí\nZ99999Z;21/06/2026;EX;No\nA00001B;22/06/2026;AC;quizá');
  assert.throws(() => parseAsignacionesCsv(csv), (error) => {
    assert.deepEqual(error.details.errores.map((item) => item.fila), [1, 3, 4]);
    return true;
  });
  assert.throws(() => parseAsignacionesCsv(Buffer.from([0xff, 0xfe])), /UTF-8/);
});

function mockImport(t, options = {}) {
  const commands = [];
  const writes = [];
  const services = [];
  const logs = [];
  const borrador = { id: 8, anio: 2026, mes: 6, propietario_id: 4, estado: 'borrador', nombre: 'Junio', version: 1, ...options.borrador };
  const previous = {
    id: 12, agente_id: 11, fecha: '2026-06-21', revision: 3,
    turno_id: 1, observaciones: 'Mantener', prev_actividades: [99],
  };
  const client = {
    release() {},
    async query(sql, params = []) {
      commands.push(sql.trim());
      if (sql.includes('FROM cuadrantes_planificacion\n')) {
        return { rows: options.cuadrantes || [{ id: 5, anio_referencia: 2026, mes_referencia: 6, estado: 'activo' }] };
      }
      if (sql.includes('SELECT * FROM asignaciones_borradores WHERE id')) return { rows: [borrador] };
      if (sql.includes("estado IN ('validado', 'modificado')") && sql.includes('LIMIT 1')) {
        return { rows: options.canonico ? [options.canonico] : [] };
      }
      if (sql.includes('FROM agentes\n')) return { rows: options.agentes || [{ id: 11, tip: 'Z99999Z' }, { id: 12, tip: 'A00001B' }] };
      if (sql.includes('FROM actividades\n')) return { rows: options.actividades || [
        { id_actividad: 21, codigo: 'AC', disponible: 'Normal' },
        { id_actividad: 22, codigo: 'EX', disponible: 'Pernocta' },
      ] };
      if (sql.includes('FROM cuadrantes_planificacion_dias')) return { rows: [{ fecha: '2026-06-21' }, { fecha: '2026-06-22' }] };
      if (sql.includes('SELECT id_turno FROM turnos')) return { rows: options.turnos || [{ id_turno: 1 }, { id_turno: 99999 }] };
      if (sql.includes('SELECT revision, observaciones')) {
        return { rows: params[1] === 11 ? [previous] : [] };
      }
      if (sql.includes('array_remove(array_agg(bs.actividad_id)')) {
        return { rows: params[1] === 11 ? [previous] : [] };
      }
      if (sql.includes('UPDATE asignaciones_borrador\n')) {
        writes.push({ kind: 'update', params });
        return { rows: params[7] === 11 ? [{ id: 12 }] : [] };
      }
      if (sql.startsWith('SELECT id FROM asignaciones_borrador WHERE')) return { rows: [] };
      if (sql.includes('INSERT INTO asignaciones_borrador\n')) {
        writes.push({ kind: 'insert', params });
        if (options.conflictOnInsert) {
          const error = new Error('conflicto concurrente');
          error.code = '23505';
          error.constraint = 'uq_borrador_agente_fecha';
          throw error;
        }
        return { rows: [{ id: 13 }] };
      }
      if (sql.includes('INSERT INTO asignaciones_borrador_servicios')) {
        services.push(params);
        if (options.failSecondService && services.length === 2) throw new Error('fallo de escritura');
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO asignaciones_log')) {
        logs.push(params);
        return { rows: [] };
      }
      if (sql.includes('SELECT ab.id, ab.borrador_id')) return { rows: [{ id: params[0] }] };
      if (sql.includes('SELECT bs.actividad_id')) return { rows: [] };
      return { rows: [] };
    },
  };
  t.mock.method(db, 'connect', async () => client);
  return { commands, writes, services, logs };
}

test('importa de forma atómica altas y ediciones usando las reglas de pernocta', async (t) => {
  const { commands, writes, services, logs } = mockImport(t);
  const result = await service.importarCsv(
    Buffer.from('Z99999Z;21/06/2026;AC;Sí\nA00001B;22/06/2026;EX;No'),
    5, 8, { id: 4 }, 'GRS1'
  );
  assert.deepEqual(result, { creadas: 1, editadas: 1, total: 2, devengos: { pending: true } });
  const edit = writes.find((item) => item.kind === 'update' && item.params[7] === 11);
  const insert = writes.find((item) => item.kind === 'insert');
  assert.equal(edit.params[3], 99999);
  assert.equal(edit.params[4], 'Mantener');
  assert.equal(edit.params[9], 3);
  assert.equal(insert.params[6], 99999);
  assert.deepEqual(services.map((params) => params[2]), [[21], [22]]);
  assert.deepEqual(logs.map((params) => params[4]), ['BORRADOR_EDITAR', 'BORRADOR_CREAR']);
  const periodLockIndex = commands.findIndex((sql) => sql.includes('pg_advisory_xact_lock'));
  const rowLockIndex = commands.findIndex((sql) => sql.includes('SELECT * FROM asignaciones_borradores WHERE id') && sql.includes('FOR UPDATE'));
  assert.ok(periodLockIndex >= 0 && periodLockIndex < rowLockIndex);
  assert.ok(commands.some((sql) => sql.includes('devengos_pendientes = true')));
  assert.equal(commands.at(-1), 'COMMIT');
});

test('no importa en otro borrador cuando existe uno canónico', async (t) => {
  const { commands, writes } = mockImport(t, { canonico: { id: 9, estado: 'validado' } });
  await assert.rejects(
    service.importarCsv(Buffer.from('Z99999Z;21/06/2026;AC;No'), 5, 8, { id: 4 }, 'GRS1'),
    /solo de consulta/
  );
  assert.equal(writes.length, 0);
  assert.equal(commands.at(-1), 'ROLLBACK');
});

test('rechaza el fichero completo si un TIP o una fecha no son válidos', async (t) => {
  const { commands, writes } = mockImport(t, { agentes: [{ id: 11, tip: 'Z99999Z' }] });
  await assert.rejects(
    service.importarCsv(Buffer.from('Z99999Z;21/06/2026;AC;No\nX12345X;23/06/2026;AC;No'), 5, 8, { id: 4 }, 'GRS1'),
    (error) => error.details.errores[0].fila === 2 && /TIP.*fecha fuera/.test(error.details.errores[0].error)
  );
  assert.equal(writes.length, 0);
  assert.equal(commands.at(-1), 'ROLLBACK');
});

test('rechaza actividades ambiguas y turnos no disponibles antes de escribir', async (t) => {
  const { commands, writes } = mockImport(t, {
    actividades: [
      { id_actividad: 21, codigo: 'AC', disponible: 'Normal' },
      { id_actividad: 23, codigo: 'AC', disponible: 'Normal' },
      { id_actividad: 22, codigo: 'EX', disponible: 'Pernocta' },
    ],
    turnos: [{ id_turno: 1 }],
  });
  await assert.rejects(
    service.importarCsv(Buffer.from('Z99999Z;21/06/2026;AC;No\nA00001B;22/06/2026;EX;No'), 5, 8, { id: 4 }, 'GRS1'),
    (error) => error.details.errores.length === 2 &&
      /ambiguo/.test(error.details.errores[0].error) &&
      /turno requerido/.test(error.details.errores[1].error)
  );
  assert.equal(writes.length, 0);
  assert.equal(commands.at(-1), 'ROLLBACK');
});

test('rechaza un cuadrante inexistente o un borrador de otro periodo', async (t) => {
  for (const options of [{ cuadrantes: [] }, { borrador: { mes: 5 } }]) {
    await t.test(JSON.stringify(options), async (t) => {
      const { commands, writes } = mockImport(t, options);
      await assert.rejects(service.importarCsv(Buffer.from('Z99999Z;21/06/2026;AC;No'), 5, 8, { id: 4 }, 'GRS1'));
      assert.equal(writes.length, 0);
      assert.equal(commands.at(-1), 'ROLLBACK');
    });
  }
});

test('revierte todas las escrituras si falla una fila posterior o hay conflicto', async (t) => {
  for (const options of [{ failSecondService: true }, { conflictOnInsert: true }]) {
    await t.test(JSON.stringify(options), async (t) => {
      const { commands, writes } = mockImport(t, options);
      await assert.rejects(
        service.importarCsv(Buffer.from('Z99999Z;21/06/2026;AC;No\nA00001B;22/06/2026;EX;No'), 5, 8, { id: 4 }, 'GRS1'),
        (error) => options.conflictOnInsert ? error.statusCode === 409 : /fallo de escritura/.test(error.message)
      );
      assert.ok(writes.some((write) => write.kind === 'update'));
      assert.equal(commands.at(-1), 'ROLLBACK');
      assert.ok(!commands.includes('COMMIT'));
    });
  }
});
