const test = require('node:test');
const assert = require('node:assert/strict');
const motor = require('../src/services/reglas-motor.service');
const reglas = require('../src/services/asignaciones-reglas.service');
const db = require('../src/config/db');

test('la consolidación calcula las reglas normales y especiales independientemente', async (t) => {
  const inserts = [];
  const queries = [];
  const group = {
    agente_id: 3699, empleo_id: 'TTEG', actividad_id: 91,
    dias_trabajados: 2, fecha_min: '2027-01-11',
    fecha_max: '2027-01-12', fechas: ['2027-01-11', '2027-01-12'],
  };
  const rule = {
    id: 10, actividad_id: 91, tipo_movimiento: 'disfrute',
    valor: 1, condicion_dias: 1, condicion_tipo: 'en_periodo',
    condicion_alcance: 'actividad', categoria_regla: 'Regla_Especial',
  };
  t.mock.method(reglas, 'getDiasBorrador', async () => group.fechas);
  t.mock.method(reglas, 'actualizarSaldosMensualesConClient', async () => {});
  const client = {
    async query(sql, params = []) {
      queries.push(sql);
      if (sql.includes('AS existen')) return { rows: [{ existen: true }] };
      if (sql.includes('FROM asignaciones_borrador ab')) return { rows: [group] };
      if (sql.includes('FROM asignaciones_reglas r')) {
        return { rows: [sql.includes("r.categoria_regla = 'Regla_Especial'")
          ? rule : { ...rule, id: 5, categoria_regla: 'Regla_Normal' }] };
      }
      if (sql.includes('AS saldo')) return { rows: [{ saldo: 8 }] };
      if (sql.includes('INSERT INTO asignaciones_ledger_movimientos')) {
        inserts.push(params);
      }
      return { rows: [] };
    },
  };

  assert.equal(await motor.procesarBorradorCompleto(client, 5, 'GRS1', 1, 2027, 1), 4);
  assert.deepEqual(inserts.map((p) => [p[4], p[8], p[10], p[11], p[16]]), [
    [5, '2027-01-11', -1, 1, 'normal'],
    [5, '2027-01-12', -1, 1, 'normal'],
    [10, '2027-01-11', -1, 1, 'especial'],
    [10, '2027-01-12', -1, 1, 'especial'],
  ]);
  assert.ok(queries.some((sql) => sql.includes("origen = 'borrador'")));
});

test('se aplican las reglas de festivos y no festivos sin duplicar movimientos', async (t) => {
  const fechas = ['2026-12-07', '2026-12-09'];
  const groups = [8, 9].map((actividad_id) => ({
    agente_id: 1, empleo_id: 'TTEG', actividad_id,
    dias_trabajados: 2, fecha_min: fechas[0], fecha_max: fechas[1], fechas,
  }));
  const common = {
    grupo_id: 1, tipo_movimiento: 'devengo', valor: 1,
    condicion_dias: 1, condicion_tipo: 'en_periodo',
    condicion_alcance: 'grupo', categoria_regla: null, tipo_dia: 'periodo',
  };
  const rules = [
    { ...common, id: 6, excluir_festivos: true },
    { ...common, id: 1, aplica_cruce_festivo: true },
    { ...common, id: 3, aplica_cruce_festivo: true },
  ];
  const inserts = [];
  t.mock.method(reglas, 'getDiasBorrador', async (options) => {
    assert.ok(options.client);
    if (options.soloFestivos) return [fechas[0]];
    if (options.excluirFestivos) return [fechas[1]];
    return fechas;
  });
  t.mock.method(reglas, 'actualizarSaldosMensualesConClient', async () => {});
  const client = {
    async query(sql, params = []) {
      if (sql.includes('AS existen')) return { rows: [{ existen: true }] };
      if (sql.includes('FROM asignaciones_borrador ab')) return { rows: groups };
      if (sql.includes('FROM asignaciones_reglas r')) {
        return { rows: sql.includes("r.categoria_regla = 'Regla_Especial'") ? [] : rules };
      }
      if (sql.includes('AS saldo')) return { rows: [{ saldo: 0 }] };
      if (sql.includes('INSERT INTO asignaciones_ledger_movimientos')) inserts.push(params);
      return { rows: [] };
    },
  };
  assert.equal(await motor.procesarBorradorCompleto(client, 5, 'GRS1', 1, 2026, 12), 2);
  assert.deepEqual(inserts.map((p) => [p[4], p[8], p[11], p[16]]), [
    [6, '2026-12-09', 1, 'normal'],
    [1, '2026-12-07', 1, 'normal'],
  ]);
});

test('el filtro de cruces festivos selecciona solo festivos del borrador', async () => {
  let query;
  const client = {
    async query(sql) {
      query = sql;
      return { rows: [{ fecha: '2026-12-07' }] };
    },
  };
  const dates = await reglas.getDiasBorrador({
    arsUnidadId: 'GRS1', borradorId: 5, agenteId: 1,
    condicionAlcance: 'actividad', actividadIdFiltro: 8,
    tipoDia: 'periodo', excluirFestivos: true, soloFestivos: true, client,
  });
  assert.deepEqual(dates, ['2026-12-07']);
  assert.match(query, /AND EXISTS\s*\(\s*SELECT 1\s+FROM festivos/);
  assert.doesNotMatch(query, /NOT EXISTS/);
});

test('recalcular un borrador sin servicios elimina su proyección anterior', async () => {
  const commands = [];
  const client = {
    async query(sql) {
      commands.push(sql);
      if (sql.includes('AS existen')) return { rows: [{ existen: true }] };
      return { rows: [] };
    },
  };
  assert.equal(await motor.procesarBorradorCompleto(client, 5, 'GRS1', 1, 2027, 1), 0);
  assert.match(commands[1], /DELETE FROM asignaciones_ledger_movimientos/);
  assert.match(commands[1], /origen = 'borrador'/);
});

test('al eliminar la última asignación se actualiza el saldo mensual anterior', async (t) => {
  const saldos = [];
  t.mock.method(reglas, 'actualizarSaldosMensualesConClient', async (_client, params) => {
    saldos.push(params);
  });
  const client = {
    async query(sql) {
      if (sql.includes('AS existen')) return { rows: [{ existen: true }] };
      if (sql.includes('DELETE FROM asignaciones_ledger_movimientos')) {
        return { rows: [{ agente_id: 1, empleo_id: 'TTEG', anio: 2026, mes: 12 }] };
      }
      return { rows: [] };
    },
  };
  assert.equal(await motor.procesarBorradorCompleto(client, 5, 'GRS1', 1, 2026, 12), 0);
  assert.deepEqual(saldos, [{ arsUnidadId: 'GRS1', agenteId: 1, empleoId: 'TTEG', anio: 2026, mes: 12 }]);
});

test('sin reglas la consolidación informa del error y conserva los movimientos existentes', async () => {
  const commands = [];
  const client = {
    async query(sql) {
      commands.push(sql);
      return { rows: [{ existen: false }] };
    },
  };
  await assert.rejects(
    motor.procesarBorradorCompleto(client, 5, 'GRS1', 1, 2027, 1),
    /No hay reglas de devengo/
  );
  assert.ok(!commands.some((sql) => /\bDELETE\b/i.test(sql)));
});

test('el preview de una regla de cuadrante con descanso resta de la bolsa especial', async (t) => {
  const helpers = reglas.__previewLegacy;
  t.mock.method(helpers, 'resolvePreviewRange', async () => ({ from: '2027-01-11', to: '2027-01-12' }));
  t.mock.method(helpers, 'getAgenteContext', async () => ({ agente_id: 3699, empleo_id: 'TTEG' }));
  t.mock.method(helpers, 'getDiasCuadranteEnRango', async () => ['2027-01-11', '2027-01-12']);
  t.mock.method(db, 'query', async (_sql, params) => {
    assert.equal(params[4], 'especial');
    return { rows: [{ saldo: 8 }] };
  });
  const result = await motor.calcularPreviewImpacto({
    agente_id: 3699, actividad_id: null,
    fecha: '2027-01-11', fecha_hasta: '2027-01-12',
    regla_override: {
      tipo_movimiento: 'descanso', valor: 1, condicion_dias: 1,
      condicion_tipo: 'en_periodo', categoria_regla: 'Regla_Cuadrante',
    },
  }, 'GRS1');
  assert.equal(result.bolsa, 'especial');
  assert.equal(result.cantidad, 2);
  assert.equal(result.impacto, -2);
  assert.equal(result.saldo_proyectado, 6);
});
