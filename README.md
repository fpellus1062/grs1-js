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
