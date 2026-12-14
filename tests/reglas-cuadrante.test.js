const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const db = require('../src/config/db');
const motor = require('../src/services/reglas-motor.service');
const reglas = require('../src/services/asignaciones-reglas.service');
const cuadrantes = require('../src/services/cuadrantes.service');
const asignaciones = require('../src/services/asignaciones.service');
const { persistirMovimientoManualBulkSchema } = require('../src/validators/asignaciones-reglas.validator');

const rule = {
  id: 20, categoria_regla: 'Regla_Cuadrante', empleo_id: 'TTEG',
  actividad_id: null, tipo_movimiento: 'descanso', valor: 1,
  condicion_dias: 1, condicion_tipo: 'en_periodo',
  vigencia_desde: '2027-01-15', vigencia_hasta: '2027-01-31',
};
const item = (agenteId) => ({
  agente_id: agenteId, actividad_id: null, fecha: '2027-01-11',
  fecha_hasta: '2027-02-07', regla_override: {
    _regla_id: 20, tipo_movimiento: 'descanso', valor: 1,
    categoria_regla: 'Regla_Cuadrante',
  },
});

test('reglas de cuadrante se registran en la bolsa especial y respetan el empleo', async (t) => {
  const commands = [];
  const inserts = [];
  const client = {
    release() {},
    async query(sql, params = []) {
      commands.push(sql);
      if (sql.includes('information_schema.columns')) return { rows: [{ exists: true }] };
      if (sql.includes('FROM cuadrantes_planificacion') && sql.includes('FOR UPDATE')) {
        return { rows: [{ id: 7, fecha_inicio: '2027-01-11', fecha_fin: '2027-02-07', anio_referencia: 2027, mes_referencia: 1 }] };
      }
      if (sql.includes("metadata->>'origen' = 'regla_cuadrante'")) return { rows: [] };
      if (sql.includes('SELECT * FROM asignaciones_reglas')) return { rows: [rule] };
      if (sql.includes('SELECT id, tip, empleo_id FROM agentes')) {
        return { rows: [{ id: params[0], empleo_id: params[0] === 1 ? 'TTEG' : 'OTRO' }] };
      }
      if (sql.includes('AS saldo')) return { rows: [{ saldo: 4 }] };
      if (sql.includes('INSERT INTO asignaciones_ledger_movimientos')) {
        inserts.push(params);
        return { rows: [{ id: 1 }] };
      }
      return { rows: [] };
    },
  };
  t.mock.method(db, 'connect', async () => client);
  t.mock.method(motor, 'calcularPreviewImpacto', async (input) => {
    assert.equal(input.fecha, '2027-01-15');
    assert.equal(input.fecha_hasta, '2027-01-31');
    return {
      aplica: true, regla: input.regla_override, fecha: input.fecha,
      cantidad: 2, bolsa: 'especial',
    };
  });
  const input = {
    cuadrante_id: 7, items: [item(1), item(2)], observaciones: 'Regla de cuadrante',
  };
  assert.equal(persistirMovimientoManualBulkSchema.validate(input).error, undefined);
  const result = await reglas.persistirMovimientoManualBulk(input, { id: 3 }, 'GRS1');
  assert.equal(result.count, 1);
  assert.equal(inserts[0][9], -1);
  assert.equal(inserts[0][15], 'especial');
  assert.equal(inserts[0][16], 'cuadrante');
  assert.equal(inserts[0][17], 'Regla de cuadrante');
  assert.match(commands.find((sql) => sql.includes('INSERT INTO asignaciones_ledger_movimientos')), /\$8::date,\$17,\$9/);
  const metadata = JSON.parse(inserts[0][13]);
  assert.equal(metadata.cuadrante_id, 7);
  assert.equal(metadata.regla.id, 20);
  assert.equal(inserts[0][4], metadata.regla.id);
  assert.equal(commands.at(-1), 'COMMIT');
});

test('cada movimiento de cuadrante conserva el ID de la regla validada', async (t) => {
  const inserts = [];
  const reglasValidas = [rule, { ...rule, id: 21 }];
  const client = {
    release() {},
    async query(sql, params = []) {
      if (sql.includes('information_schema.columns')) return { rows: [{ exists: true }] };
      if (sql.includes('FROM cuadrantes_planificacion') && sql.includes('FOR UPDATE')) {
        return { rows: [{ id: 7, fecha_inicio: '2027-01-11', fecha_fin: '2027-02-07', anio_referencia: 2027, mes_referencia: 1 }] };
      }
      if (sql.includes("metadata->>'origen' = 'regla_cuadrante'")) return { rows: [] };
      if (sql.includes('SELECT * FROM asignaciones_reglas')) return { rows: reglasValidas };
      if (sql.includes('SELECT id, tip, empleo_id FROM agentes')) return { rows: [{ id: 1, empleo_id: 'TTEG' }] };
      if (sql.includes('AS saldo')) return { rows: [{ saldo: 4 }] };
      if (sql.includes('INSERT INTO asignaciones_ledger_movimientos')) {
        inserts.push(params);
        return { rows: [{ id: inserts.length }] };
      }
      return { rows: [] };
    },
  };
  t.mock.method(db, 'connect', async () => client);
  t.mock.method(motor, 'calcularPreviewImpacto', async (input) => ({
    aplica: true, regla: { ...input.regla_override, id: 0 }, fecha: input.fecha,
    cantidad: 1, bolsa: 'especial',
  }));
  const second = item(1);
  second.regla_override._regla_id = 21;
  const result = await reglas.persistirMovimientoManualBulk({
    cuadrante_id: 7, items: [item(1), second], observaciones: 'Regla de cuadrante',
  }, { id: 3 }, 'GRS1');
  assert.equal(result.count, 2);
  assert.deepEqual(inserts.map((params) => [params[4], JSON.parse(params[13]).regla.id]), [
    [20, 20], [21, 21],
  ]);
});

test('un movimiento manual en lote conserva su origen y sus observaciones', async (t) => {
  let insert;
  const client = {
    release() {},
    async query(sql, params = []) {
      if (sql.includes('information_schema.columns')) return { rows: [{ exists: true }] };
      if (sql.includes('SELECT id, tip, empleo_id FROM agentes')) return { rows: [{ id: 1, empleo_id: 'TTEG' }] };
      if (sql.includes('AS saldo')) return { rows: [{ saldo: 4 }] };
      if (sql.includes('INSERT INTO asignaciones_ledger_movimientos')) {
        insert = { sql, params };
        return { rows: [{ id: 1 }] };
      }
      return { rows: [] };
    },
  };
  t.mock.method(db, 'connect', async () => client);
  t.mock.method(motor, 'calcularPreviewImpacto', async () => ({
    aplica: true, regla: { id: 20, tipo_movimiento: 'devengo' },
    fecha: '2027-01-11', cantidad: 2, bolsa: 'normal',
  }));
  await reglas.persistirMovimientoManualBulk({
    items: [{ agente_id: 1, actividad_id: 91, fecha: '2027-01-11' }],
    observaciones: 'Ajuste',
  }, { id: 3 }, 'GRS1');
  assert.equal(insert.params[16], 'manual');
  assert.equal(insert.params[17], 'Ajuste');
  assert.equal(insert.params[4], 20);
  assert.equal(JSON.parse(insert.params[13]).regla, undefined);
  assert.match(insert.sql, /\$8::date,\$17,\$9/);
  assert.match(insert.sql, /\$16,\$18/);
});

test('los saldos en ventana incluyen movimientos de cuadrante con y sin borrador', async (t) => {
  for (const draftId of [null, 8]) {
    await t.test(draftId ? 'borrador' : 'definitivo', async (st) => {
      const client = {
        release() {},
        async query(sql) {
          if (sql.includes('SELECT * FROM asignaciones_borradores WHERE id')) {
            return { rows: [{ id: 8, propietario_id: 3 }] };
          }
          if (sql.includes('FROM asignaciones_ledger_movimientos') && sql.includes('fecha > $2::date')) {
            assert.match(sql, /origen IN \('manual', 'cuadrante'\)/);
            return { rows: [{ agente_id: 1, bolsa: 'especial', saldo_devengo: 2 }] };
          }
          return { rows: [] };
        },
      };
      st.mock.method(db, 'connect', async () => client);
      const result = await asignaciones.getCuadrante(2027, 1, draftId, { id: 3 }, 'GRS1', {
        ...(draftId ? {} : { source: 'definitivo' }),
        fecha_corte: '2027-01-10',
        fecha_fin: '2027-02-07',
      });
      assert.equal(result.saldosDevengoDeltaVentana[1], 2);
      assert.equal(result.saldosDevengoPorBolsa[1].especial, 2);
    });
  }
});

test('no se aplican dos veces reglas de un mismo cuadrante', async (t) => {
  const commands = [];
  const client = {
    release() {},
    async query(sql) {
      commands.push(sql);
      if (sql.includes('FROM cuadrantes_planificacion') && sql.includes('FOR UPDATE')) {
        return { rows: [{ id: 7 }] };
      }
      if (sql.includes("metadata->>'origen' = 'regla_cuadrante'")) return { rows: [{ '?column?': 1 }] };
      return { rows: [] };
    },
  };
  t.mock.method(db, 'connect', async () => client);
  await assert.rejects(reglas.persistirMovimientoManualBulk(
    { cuadrante_id: 7, items: [item(1)], observaciones: 'Regla de cuadrante' },
    { id: 3 }, 'GRS1'
  ), /ya tiene reglas aplicadas/);
  assert.equal(commands.at(-1), 'ROLLBACK');
});

test('se bloquea el cambio de fechas de un cuadrante con movimientos', async (t) => {
  const commands = [];
  const client = {
    release() {},
    async query(sql) {
      commands.push(sql);
      if (sql.includes('SELECT *') && sql.includes('FOR UPDATE')) {
        return { rows: [{
          id: 7, estado: 'borrador', fecha_inicio: '2027-01-11',
          fecha_fin: '2027-02-07', anio_referencia: 2027, mes_referencia: 1,
        }] };
      }
      if (sql.includes("metadata->>'origen' = 'regla_cuadrante'")) return { rows: [{ '?column?': 1 }] };
      return { rows: [] };
    },
  };
  t.mock.method(db, 'connect', async () => client);
  await assert.rejects(cuadrantes.update(7, {
    fecha_inicio: '2027-01-18', fecha_fin: '2027-02-14',
    anio_referencia: 2027, mes_referencia: 1,
  }, 'GRS1'), /No se pueden modificar las fechas/);
  assert.equal(commands.at(-1), 'ROLLBACK');
  assert.ok(!commands.some((sql) => sql.includes('UPDATE cuadrantes_planificacion')));
});

test('borrar un cuadrante no cambia sus movimientos del ledger', async (t) => {
  const commands = [];
  const client = {
    release() {},
    async query(sql) {
      commands.push(sql);
      if (sql.includes('FOR UPDATE')) return { rows: [{ id: 7, anio_referencia: 2027, mes_referencia: 1, estado: 'borrador' }] };
      if (sql.includes('COUNT(')) return { rows: [{ total: 0 }] };
      return { rows: [] };
    },
  };
  t.mock.method(db, 'connect', async () => client);
  await cuadrantes.remove(7, 'GRS1');
  assert.equal(commands.at(-1), 'COMMIT');
  assert.ok(!commands.some((sql) => /(?:DELETE|UPDATE|INSERT)[\s\S]*asignaciones_ledger_movimientos/i.test(sql)));
});

test('validar consolida ambas categorías sin copiar movimientos especiales', async (t) => {
  const commands = [];
  const draft = { id: 5, anio: 2027, mes: 1, estado: 'modificado', nombre: 'Enero', version: 1 };
  const client = {
    release() {},
    async query(sql) {
      commands.push(sql);
      if (sql.includes('SELECT * FROM asignaciones_borradores WHERE id')) return { rows: [draft] };
      if (sql.includes("estado IN ('validado', 'modificado')") && sql.includes('LIMIT 1')) return { rows: [draft] };
      if (sql.includes('FROM cuadrantes_planificacion')) {
        return { rows: [{ id: 7, fecha_inicio: '2027-01-11', fecha_fin: '2027-02-07' }] };
      }
      if (sql.includes('COUNT(*)::int AS total FROM asignaciones_borrador')) return { rows: [{ total: 2 }] };
      if (sql.includes('COUNT(*)::int AS total FROM asignaciones')) return { rows: [{ total: 0 }] };
      if (sql.includes('INSERT INTO asignaciones\n')) return { rows: [], rowCount: 2 };
      if (sql.includes('SELECT anio, mes') && sql.includes('FROM asignaciones_borradores')) {
        return { rows: [{ anio: 2027, mes: 1 }] };
      }
      return { rows: [] };
    },
  };
  t.mock.method(db, 'connect', async () => client);
  const calls = [];
  t.mock.method(motor, 'procesarBorradorCompleto', async (...args) => { calls.push(args); return 2; });
  const result = await asignaciones.validar({ borrador_id: 5 }, { id: 3 }, 'GRS1');
  assert.equal(result.validated, 2);
  assert.equal(calls.length, 1);
  assert.ok(commands.some((sql) => sql.includes('devengos_pendientes = false')));
  assert.ok(!commands.some((sql) => sql.includes('INSERT INTO asignaciones_ledger_movimientos')));
  assert.equal(commands.at(-1), 'COMMIT');
});

test('al crear un cuadrante se abre la selección para el cuadrante creado', async () => {
  const elements = {
    planCuadNombre: { value: 'Enero' },
    planCuadDescripcion: { value: '' },
    planCuadSemanas: { value: '4' },
    planCuadFechaInicio: { value: '2027-01-11' },
    planCuadFechaFin: { value: '2027-02-07' },
    planCuadMesRef: { value: '1' },
    planCuadAnioRef: { value: '2027' },
    planCuadFormAlert: { innerHTML: '' },
  };
  let hidden;
  elements.planCuadFormModal = {
    addEventListener(name, callback) {
      assert.equal(name, 'hidden.bs.modal');
      hidden = callback;
    },
  };
  const opened = [];
  const app = {
    getHeaders: () => ({}), escapeHtml: String,
    openAsignacionesValidarModal: async (options) => { opened.push(options); },
  };
  const filename = path.join(__dirname, '..', 'public', 'js', 'dashboard-planificacion-cuadrantes.js');
  const source = fs.readFileSync(filename, 'utf8').replace(
    /\}\)\(\);\s*$/,
    `fetchJson = async function () { return { data: { id: 7, anio_referencia: 2027, mes_referencia: 1 } }; };
     updateHeaderInputs = function () {};
     loadCuadrantes = async function () {};
     showAlert = function () {};
     app.testHooks = { state, saveForm }; })();`
  );
  vm.runInNewContext(source, {
    window: { GRS1Dashboard: app },
    document: { getElementById: (id) => elements[id] || null },
    bootstrap: { Modal: { getOrCreateInstance: () => ({ hide() { hidden(); } }) } },
  }, { filename });
  app.testHooks.state.preview = { dias: [{ es_del_mes_ref: true }] };
  await app.testHooks.saveForm();
  assert.equal(opened.length, 1);
  assert.equal(opened[0].mode, 'onboarding');
  assert.equal(opened[0].cuadranteId, 7);
  assert.equal(opened[0].anio, 2027);
  assert.equal(opened[0].mes, 1);
});
