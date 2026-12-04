const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { DateTime } = require('luxon');

function cargarFiltro() {
  function element(value = '') {
    return {
      value, checked: false, min: '', max: '', dataset: {}, listeners: {},
      addEventListener(event, callback) { this.listeners[event] = callback; },
      trigger(event) { this.listeners[event]({ target: this }); },
    };
  }
  const elements = {
    planifFechaInicio: element('2027-03-27'),
    planifFechaFin: element('2027-03-29'),
    planifFechasContinuas: element(),
    planifFechasContinuasLabel: element(),
    planifActividadBuscar: element(),
    planifActividadList: element(),
    planifActividadesSelCount: element(),
    planifBtnAplicarRango: element(),
    planifBtnLimpiarFiltro: element(),
  };
  elements.planifFechaInicio.min = '2027-03-27';
  elements.planifFechaFin.max = '2027-04-02';
  const app = { escapeHtml: String };
  const filename = path.join(__dirname, '..', 'public', 'js', 'dashboard-planificacion.js');
  const source = fs.readFileSync(filename, 'utf8').replace(
    /\}\)\(\);\s*$/,
    'app.testHooks = { state, bindEvents, resetPlanificacionStateData }; renderGrid = function () { app.renders++; }; showAlert = function (message) { app.alert = message; }; })();'
  );
  app.renders = 0;
  vm.runInNewContext(source, {
    window: { GRS1Dashboard: app, luxon: { DateTime } },
    document: { getElementById: (id) => elements[id] || null, addEventListener() {} },
  }, { filename });
  const state = app.testHooks.state;
  state.activeVersionId = 1;
  state.agentes = [1, 2, 3, 4, 5].map((id) => ({ id }));
  state.actividades = [{ id_actividad: 1, nombre: 'Uno' }, { id_actividad: 2, nombre: 'Dos' }];
  const add = (agent, date, activity) => state.asignaciones.push({
    agente_id: agent, fecha: date, actividad_id: activity,
  });
  for (const date of ['2027-03-27', '2027-03-28', '2027-03-29']) {
    add(1, date, 1);
    add(5, date, 2);
  }
  add(2, '2027-03-27', 1);
  add(2, '2027-03-28', 2);
  add(2, '2027-03-29', 1);
  add(3, '2027-03-27', 1);
  add(3, '2027-03-29', 1);
  app.testHooks.bindEvents();
  return {
    app, state, elements,
    search(selected, dias = 3) {
      state.selectedActividadIds = new Set(selected);
      elements.planifFechasContinuas.value = String(dias);
      elements.planifBtnAplicarRango.trigger('click');
      return state.gridFilterAgentes && Array.from(state.gridFilterAgentes).sort();
    },
  };
}

test('exige una misma actividad seleccionada todos los días y conserva el modo normal', () => {
  const ui = cargarFiltro();
  assert.deepEqual(ui.search(['1', '2']), ['1', '5']);
  assert.deepEqual(ui.search(['1', '2'], 0), ['1', '2', '3', '5']);
  ui.elements.planifFechaInicio.value = '2027-03-28';
  ui.elements.planifFechaFin.value = '2027-03-28';
  assert.deepEqual(ui.search(['2'], 1), ['2', '5']);
  assert.deepEqual(ui.search(['2']), []);
});

test('las opciones especiales y el filtro sin selección se aplican cada día con OR', () => {
  const ui = cargarFiltro();
  assert.deepEqual(ui.search(['__ANY__']), ['1', '2', '5']);
  assert.deepEqual(ui.search(['__EMPTY__']), ['4']);
  assert.deepEqual(ui.search(['__EMPTY__', '1']), ['1', '4']);
  assert.deepEqual(ui.search([]), ['1', '2', '5']);
  assert.deepEqual(ui.search(['__EMPTY__'], 0), ['3', '4']);
  assert.deepEqual(ui.search(['__EMPTY__', '1'], 0), ['1', '2', '3', '4']);
  assert.deepEqual(ui.search([], 0), ['1', '2', '3', '4']);
  assert.match(ui.app.alert, /Marca al menos una actividad/);
});

test('incluye ambos extremos al cambiar de mes y rechaza fechas fuera de la vista', () => {
  const ui = cargarFiltro();
  ui.elements.planifFechaInicio.value = '2027-03-31';
  ui.elements.planifFechaFin.value = '2027-04-02';
  ui.state.asignaciones.push(
    { agente_id: 1, actividad_id: 1, fecha: '2027-03-31' },
    { agente_id: 1, actividad_id: 1, fecha: '2027-04-01' },
    { agente_id: 1, actividad_id: 1, fecha: '2027-04-02' },
    { agente_id: 2, actividad_id: 1, fecha: '2027-03-31' },
    { agente_id: 2, actividad_id: 1, fecha: '2027-04-02' },
  );
  assert.deepEqual(ui.search(['1']), ['1']);
  const renders = ui.app.renders;
  ui.elements.planifFechaFin.value = '2027-04-03';
  assert.deepEqual(ui.search(['__EMPTY__']), ['1']);
  assert.equal(ui.app.renders, renders);
  assert.match(ui.app.alert, /dentro de la vista/);
});

test('el campo numérico actualiza la lista y limpiar lo pone a 0', () => {
  const ui = cargarFiltro();
  ui.search(['1']);
  const input = ui.elements.planifFechasContinuas;
  input.trigger('change');
  assert.match(ui.elements.planifActividadList.innerHTML, /Sin Actividad \(3 días seguidos\)/);
  ui.elements.planifBtnLimpiarFiltro.trigger('click');
  assert.equal(input.value, '0');
  assert.equal(ui.state.gridFilterAgentes, null);
  assert.equal(ui.state.selectedActividadIds.size, 0);
  assert.match(ui.elements.planifActividadList.innerHTML, /Sin Actividad \(algún día\)/);
  input.value = '2';
  ui.app.testHooks.resetPlanificacionStateData();
  assert.equal(input.value, '0');
});

test('N días consecutivos exige una racha de al menos N días, no el rango completo', () => {
  const ui = cargarFiltro();
  assert.deepEqual(ui.search(['1'], 2), ['1']);
  assert.deepEqual(ui.search(['1'], 1), ['1', '2', '3']);
  assert.deepEqual(ui.search(['1', '2'], 2), ['1', '5']);
});
