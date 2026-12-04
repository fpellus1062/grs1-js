const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function cargarGrid(state) {
  let filter = null;
  const asig = {
    tabulatorReady: true,
    normalizeSearchText: (value) => String(value).toLowerCase(),
    tabulator: {
      setFilter(fn) { filter = fn; },
      clearFilter() { filter = null; },
    },
  };
  const app = { _asig: asig, asignacionesState: state };
  const file = path.join(__dirname, '..', 'public', 'js', 'dashboard-asignaciones-grid.js');
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    window: { GRS1Dashboard: app },
    document: { addEventListener() {} },
  });
  return {
    matches(row) {
      asig.applyAsigAdvancedFilters();
      return filter ? filter(row) : true;
    },
  };
}

const row = (days) => Object.fromEntries(days.map((value, i) => [
  'dia_2027-03-' + String(27 + i).padStart(2, '0'),
  value,
]));
const activity = (...ids) => ({ actividad_ids: ids });

test('exige una misma actividad seleccionada todos los días, sin afectar al modo anterior', () => {
  const state = {
    selectedActividadIds: [1, 2],
    actividadFechaInicio: '2027-03-27',
    actividadFechaFin: '2027-03-29',
    actividadFechasContinuas: 3,
  };
  const grid = cargarGrid(state);
  assert.equal(grid.matches(row([activity(1), activity(1, 2), activity(1)])), true);
  assert.equal(grid.matches(row([activity(1), activity(2), activity(1)])), false);
  assert.equal(grid.matches(row([activity(1), null, activity(1)])), false);
  assert.equal(grid.matches(row([activity(2), { servicios: [{ id: 2 }] }, activity(2)])), true);
  state.actividadFechasContinuas = 0;
  assert.equal(grid.matches(row([activity(1), activity(2), null])), true);
});

test('N días exige una racha de al menos N días naturales consecutivos dentro del rango', () => {
  const state = {
    selectedActividadIds: [1],
    actividadFechaInicio: '2027-03-31',
    actividadFechaFin: '2027-04-04',
    actividadFechasContinuas: 3,
  };
  const grid = cargarGrid(state);
  const data = {
    'dia_2027-03-31': activity(1),
    'dia_2027-04-01': activity(1),
    'dia_2027-04-02': activity(1),
    'dia_2027-04-03': null,
    'dia_2027-04-04': activity(1),
  };
  assert.equal(grid.matches(data), true);
  state.actividadFechasContinuas = 4;
  assert.equal(grid.matches(data), false);
  const { 'dia_2027-04-01': ignored, ...missing } = data;
  state.actividadFechasContinuas = 3;
  assert.equal(grid.matches(missing), false);
  state.actividadFechasContinuas = 1;
  assert.equal(grid.matches(missing), true);
});

test('con y sin actividad se comprueban por separado en todos los días', () => {
  const state = {
    selectedActividadIds: [-2],
    actividadFechasContinuas: 3,
  };
  const grid = cargarGrid(state);
  assert.equal(grid.matches(row([activity(1), activity(2), activity(3)])), true);
  assert.equal(grid.matches(row([activity(1), null, activity(3)])), false);
  state.selectedActividadIds = [-1];
  assert.equal(grid.matches(row([null, { actividad_ids: [] }, null])), true);
  assert.equal(grid.matches(row([null, activity(1), null])), false);
  state.selectedActividadIds = [-1, 1];
  assert.equal(grid.matches(row([activity(1), activity(1), activity(1)])), true);
  assert.equal(grid.matches(row([null, null, null])), true);
  assert.equal(grid.matches(row([activity(1), null, activity(1)])), false);
});

test('un rango sin actividades seleccionadas exige actividad cada día en modo continuo', () => {
  const state = {
    selectedActividadIds: [],
    actividadFechaInicio: '2027-03-27',
    actividadFechaFin: '2027-03-29',
    actividadFechasContinuas: 3,
  };
  const grid = cargarGrid(state);
  assert.equal(grid.matches(row([activity(1), activity(2), activity(3)])), true);
  assert.equal(grid.matches(row([activity(1), null, activity(3)])), false);
  state.actividadFechasContinuas = 0;
  assert.equal(grid.matches(row([activity(1), null, activity(3)])), true);
});

test('el campo numérico se aplica al filtrar y ambos botones de limpieza lo ponen a 0', () => {
  class Input {
    constructor() {
      this.dataset = {};
      this.listeners = {};
      this.value = '';
      this.checked = false;
    }
    addEventListener(event, callback) { this.listeners[event] = callback; }
    trigger(event) { this.listeners[event]({ target: this }); }
  }
  const ids = [
    'asigActividadFilterFechasContinuas', 'asigActividadFilterFechasContinuasLabel', 'asigActividadFilterFechaInicio',
    'asigActividadFilterFechaFin', 'asigActividadFilterApply',
    'asigActividadFilterClear', 'asigClearAllFilters',
  ];
  const elements = Object.fromEntries(ids.map((id) => [id, new Input()]));
  const document = {
    getElementById: (id) => elements[id] || null,
    addEventListener() {},
    querySelector() { return null; },
  };
  let applied = 0;
  const app = {
    _asig: {
      tabulator: { clearHeaderFilter() {} },
      applyAsigAdvancedFilters() { applied++; },
      showAlert(message) { app.alert = message; },
    },
    asignacionesState: {
      selectedActividadIds: [1], actividadFechasContinuas: 0,
      cuadranteDays: ['2027-03-27', '2027-03-28', '2027-03-29', '2027-03-30', '2027-03-31', '2027-04-01', '2027-04-02']
        .map((key) => ({ key })),
    },
  };
  const file = path.join(__dirname, '..', 'public', 'js', 'dashboard-asignaciones.js');
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    window: { GRS1Dashboard: app },
    document,
    HTMLInputElement: Input,
    setInterval() { return 1; },
  });
  app.setupAsignacionesEventListeners();
  const input = elements.asigActividadFilterFechasContinuas;
  input.value = '3';
  input.trigger('change');
  assert.equal(app.asignacionesState.actividadFechasContinuas, 0);
  elements.asigActividadFilterApply.trigger('click');
  assert.equal(app.asignacionesState.actividadFechasContinuas, 3);
  assert.equal(applied, 1);
  input.value = '-2';
  elements.asigActividadFilterApply.trigger('click');
  assert.equal(app.asignacionesState.actividadFechasContinuas, 0);
  input.value = '2';
  elements.asigActividadFilterFechaInicio.value = '2027-03-31';
  elements.asigActividadFilterFechaFin.value = '2027-03-30';
  elements.asigActividadFilterApply.trigger('click');
  assert.match(app.alert, /fecha de inicio/);
  assert.equal(app.asignacionesState.actividadFechasContinuas, 0);
  elements.asigActividadFilterFechaFin.value = '';
  elements.asigActividadFilterApply.trigger('click');
  assert.equal(app.asignacionesState.actividadFechasContinuas, 2);
  elements.asigActividadFilterClear.trigger('click');
  assert.equal(app.asignacionesState.actividadFechasContinuas, 0);
  assert.equal(input.value, '0');
  input.value = '4';
  elements.asigActividadFilterApply.trigger('click');
  elements.asigClearAllFilters.trigger('click');
  assert.equal(app.asignacionesState.actividadFechasContinuas, 0);
  assert.equal(input.value, '0');
});
