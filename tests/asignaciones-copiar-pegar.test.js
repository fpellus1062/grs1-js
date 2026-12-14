const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createHarness(optionsForTest = {}) {
  const fields = Array.from({ length: 10 }, (_, i) =>
    'dia_2026-01-' + String(i + 1).padStart(2, '0'));
  const columns = fields.map((field) => ({ getField: () => field, isVisible: () => true }));
  const rows = Array.from({ length: 11 }, (_, i) => {
    const data = { agente_id: i + 1 };
    const row = { getData: () => data, getPosition: () => active.indexOf(row) + 1 };
    const cells = columns.map((col) => {
      let value = { turno_id: 1, actividad_ids: [1000 + i], observaciones: null, revision: 1 };
      return {
        getRow: () => row, getColumn: () => col, getField: col.getField,
        getValue: () => value, setValue: (next) => { value = next; },
      };
    });
    row.getCell = (field) => cells[fields.indexOf(field)];
    row.cells = cells;
    return row;
  });
  const active = [rows[4], rows[2], rows[0], rows[3], rows[1], rows[9], rows[7], rows[5], rows[8], rows[6]];
  let selection = active.slice(0, 5).map((row) => row.cells.slice(0, 5));
  const calls = [];
  const pending = [];
  const borrador = [];
  const borradorServicios = [];
  const app = {
    globalState: { token: 'test' },
    asignacionesState: { anio: 2026, mes: 1, cuadrante: { borrador, borradorServicios } },
    applyAsignacionesDevengosPendingState(json) { pending.push(json); },
    markAsignacionesDevengosPending(id) { pending.push(id); },
  };
  const asig = {
    getSelectedBorradorId: () => 7,
    ASIG_FE_VERSION: 'test',
    refreshMetaResumenFromState() {},
    tabulator: {
      getRows: (type) => type === 'active' ? active : rows,
      getColumns: () => columns,
      getRanges: () => [{ getCells: () => selection }],
    },
    updateCell(asignacion) {
      const row = rows.find((item) => item.getData().agente_id === asignacion.agente_id);
      row.getCell('dia_' + asignacion.fecha).setValue({
        turno_id: asignacion.turno_id, actividad_ids: asignacion.actividad_ids,
        observaciones: asignacion.observaciones, revision: 2,
      });
    },
  };
  const file = path.join(__dirname, '..', 'public', 'js', 'dashboard-asignaciones-grid.js');
  const source = fs.readFileSync(file, 'utf8');
  const start = source.indexOf('    function isDayCellSelectable(cell) {');
  const end = source.indexOf('    function createContextMenuItem(label) {', start);
  assert.ok(start !== -1 && end !== -1);
  const api = vm.runInNewContext('(function () {\n' + source.slice(start, end) +
    '\nreturn { captureSelectedCellsToClipboard, buildPasteTargets, persistPastedTargets, getSelectedDayCells, deleteExactCells };\n})()', {
    app, _: asig, Set, Map, JSON, Number, String, Array, Infinity,
    fetch: async (url, options) => {
      const body = JSON.parse(options.body);
      calls.push({ url, body });
      if (calls.length === optionsForTest.failAt) {
        return { ok: false, status: 409, json: async () => ({ message: 'Conflicto' }) };
      }
      if (options.method === 'DELETE') {
        const deleted = optionsForTest.deleteCount === undefined ? body.fechas.length : optionsForTest.deleteCount;
        return { ok: true, json: async () => ({ ok: true, deleted }) };
      }
      return { ok: true, json: async () => ({ ok: true, asignacion: { ...body, id: 100, borrador_id: 7 }, devengos: { pending: true } }) };
    },
  });
  return { api, rows, active, fields, calls, pending, app, setSelection: (value) => { selection = value; } };
}

test('copia y pega una matriz 5x5 en el orden filtrado y mantiene celdas vacías exactas', async () => {
  const h = createHarness();
  h.active[0].cells[1].setValue(null);
  h.active[1].cells[0].setValue(null);
  h.app.asignacionesState.cuadrante.borrador.push(
    { id: 11, agente_id: 10, fecha: '2026-01-07' },
    { id: 12, agente_id: 8, fecha: '2026-01-06' },
    { id: 13, agente_id: 10, fecha: '2026-01-06' }
  );
  h.app.asignacionesState.cuadrante.borradorServicios.push(
    { asignacion_borrador_id: 11 }, { asignacion_borrador_id: 12 }, { asignacion_borrador_id: 13 }
  );
  const matrix = h.api.captureSelectedCellsToClipboard(h.active[0].cells[0]);
  assert.equal(matrix.length, 5);
  assert.equal(matrix[0].length, 5);
  const targets = h.api.buildPasteTargets(h.active[5].cells[5], matrix);
  assert.equal(targets.length, 25);
  const result = await h.api.persistPastedTargets(targets);
  assert.equal(result.upserts, 23);
  assert.equal(result.deletes, 2);
  const posts = h.calls.filter((call) => call.url.endsWith('/upsert'));
  const deletes = h.calls.filter((call) => call.url.endsWith('/borrador'));
  assert.equal(posts.length, 23);
  assert.deepEqual(deletes.map((call) => [call.body.agente_ids[0], call.body.fechas[0]]),
    [[10, '2026-01-07'], [8, '2026-01-06']]);
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 5; c++) {
      const source = h.active[r].cells[c].getValue();
      const target = h.active[r + 5].cells[c + 5].getValue();
      assert.equal(target && target.actividad_ids[0], source && source.actividad_ids[0]);
    }
  }
  assert.deepEqual(h.app.asignacionesState.cuadrante.borrador.map((row) => row.id), [13]);
  assert.deepEqual(h.app.asignacionesState.cuadrante.borradorServicios.map((row) => row.asignacion_borrador_id), [13]);
  assert.equal(h.pending.length, 25);
  assert.equal(h.rows[10].cells[5].getValue().actividad_ids[0], 1010);
});

test('una selección discontinua no modifica las celdas intermedias', () => {
  const h = createHarness();
  h.setSelection([[h.active[0].cells[0]], [h.active[1].cells[1]]]);
  const matrix = h.api.captureSelectedCellsToClipboard(h.active[0].cells[0]);
  assert.equal(matrix[0][1], null);
  assert.equal(matrix[1][0], null);
  const targets = h.api.buildPasteTargets(h.active[5].cells[5], matrix);
  assert.equal(targets.length, 2);
  assert.equal(targets[0].cell, h.active[5].cells[5]);
  assert.equal(targets[1].cell, h.active[6].cells[6]);
});

test('no pega parcialmente si la matriz no cabe y el clic fuera de la selección copia esa celda', () => {
  const h = createHarness();
  const selected = h.api.getSelectedDayCells(h.active[6].cells[6]);
  assert.equal(selected.length, 1);
  assert.equal(selected[0], h.active[6].cells[6]);
  const matrix = h.api.captureSelectedCellsToClipboard(h.active[0].cells[0]);
  assert.throws(() => h.api.buildPasteTargets(h.active[8].cells[8], matrix), /no cabe/);
  assert.equal(h.calls.length, 0);
});

test('solo marca devengos pendientes cuando el borrado afecta asignaciones', async () => {
  const h = createHarness({ deleteCount: 0 });
  await h.api.deleteExactCells([h.active[0].cells[0]], 7);
  assert.equal(h.pending.length, 0);
});

test('un fallo parcial al pegar avisa y recarga sin anunciar éxito', async () => {
  const h = createHarness({ failAt: 2 });
  const matrix = h.api.captureSelectedCellsToClipboard(h.active[0].cells[0]);
  const alerts = [];
  let reloaded = 0;
  let handler;
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'dashboard-asignaciones-grid.js'), 'utf8');
  const start = source.indexOf("      pegar.addEventListener('click'");
  const end = source.indexOf('      const limpiar =', start);
  assert.ok(start !== -1 && end !== -1);
  vm.runInNewContext(source.slice(start, end), {
    pegar: { addEventListener(_event, fn) { handler = fn; } },
    asigClipboardMatrix: matrix,
    cell: h.active[5].cells[5],
    isDayCellSelectable: () => true,
    buildPasteTargets: h.api.buildPasteTargets,
    persistPastedTargets: h.api.persistPastedTargets,
    menu: { remove() {} },
    _: { showAlert(message, type) { alerts.push({ message, type }); } },
    app: { async loadAsignacionesCuadrante() { reloaded++; } },
  });
  await handler({ stopPropagation() {} });
  assert.equal(h.calls.length, 2);
  assert.equal(h.active[5].cells[5].getValue().actividad_ids[0], h.active[0].cells[0].getValue().actividad_ids[0]);
  assert.equal(h.active[5].cells[6].getValue().actividad_ids[0], 1009);
  assert.equal(reloaded, 1);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].type, 'danger');
  assert.match(alerts[0].message, /Algunas celdas podrían haberse guardado/);
});
