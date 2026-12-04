# grs1-js

## Proyecto de Asignacion de Servicios

En desarrollo, `npm run dev` ignora `data/backups/` en nodemon para evitar
reinicios durante la exportacion de copias. Si `BACKUP_BASE_DIR` apunta a otra
carpeta dentro del proyecto, añadela tambien a `nodemonConfig.ignore`.

## Festivos en cuadrantes

Se usan todos los calendarios activos de la ARS. Si coinciden varios festivos,
el de fecha exacta prevalece sobre los recurrentes; entre festivos del mismo
tipo, la prioridad es PERSONALIZADO, LOCAL, PROVINCIAL, AUTONOMICO y NACIONAL.
Otros ámbitos quedan después; los empates se resuelven por ID de calendario y
de festivo, de menor a mayor. Esta regla se aplica tanto a la vista previa como
al guardar o regenerar los días de un cuadrante. Los cuadrantes ya guardados no
se actualizan automáticamente al modificar los calendarios.

## Planificador y traspaso

Las cabeceras del planificador muestran un punto rojo para los festivos de los
calendarios activos y fondo verde para las fechas de cualquier cuadrante activo.
Ambas marcas pueden coincidir. El título de cada fecha incluye los nombres de
todos los cuadrantes activos que la contienen.

El traspaso copia las celdas con actividad que pasan los filtros de filas y
fechas, incluso fuera del área visible por desplazamiento, y que pertenecen al
cuadrante activo seleccionado. El destino es el borrador de asignaciones del
periodo de ese cuadrante. Por defecto se respetan las asignaciones existentes
del mismo agente y fecha, aunque no tengan servicios; el switch permite
sobrescribirlas. El resultado informa de las omitidas.

El cliente envía lotes de hasta 1000 pares agente/fecha y el servidor vuelve a
comprobar la pertenencia al cuadrante en cada lote. Para compatibilidad, la API
sin selección explícita conserva la sobrescritura anterior, pero exige offset
y límite explícitos al procesar cada lote.

## Importación de asignaciones

En **Asignación de Servicios**, seleccione un cuadrante activo y un borrador
del mismo periodo y use **Importar CSV**. El fichero debe estar en UTF-8, no
superar 5 MB y tener cuatro columnas separadas por `;`, con cabecera opcional:

```csv
TIP;fecha;actividad;pernocta
Z99999Z;21/06/2026;AC;Sí
```

La fecha debe pertenecer al cuadrante y la pernocta admite `Sí`, `Si` o `No`.
El TIP debe identificar a un agente activo de la ARS seleccionada y el código
de actividad debe ser inequívoco. Una actividad configurada como pernocta la
activa incluso si el fichero indica `No`. Si ya existe la celda, se sustituyen
sus actividades y se conservan sus observaciones. No se admiten filas con el
mismo TIP y fecha. Cualquier error rechaza el fichero completo; los devengos
quedan pendientes de cálculo, como en la edición de pantalla.
