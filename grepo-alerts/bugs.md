# Bugs y pendientes — grepo-alerts

Última revisión: 2026-12-12 (estable 0.3.4, beta 0.3.4l).

## Pendientes

- [ ] **Verificar en el juego.** Lo siguiente está corregido en el código y cubierto por pruebas, pero no se ha probado en el juego:
  - Campana de héroes en el resumen del Consejo, nombre del héroe en la alerta y un solo registro entre paneles (0.3.4k), retrato del héroe en la alerta y campana del Consejo antes de la barra para que no quede tapada (0.3.4l). La llegada desde la vista de ciudad ya se vio en el juego (2026-12-12). Prueba: `test/hero-arrival-harness.js`.
  - El panel sube al hacer clic en él y queda debajo al hacer clic en otra ventana del juego (0.3.4i). Prueba: `test/panel-focus-harness.js`.
  - Nombre «Conquista» para el colono (los de Ataque, Espionaje y el recurso «plata» ya se vieron en el juego).
- [ ] **Retornos de tropas entre vistas.** La vista premium los llama `return_own_units` y la normal los ve como apoyo o ataque con `returning`, así que registrar el mismo retorno desde ambas vistas aún lo duplica.
- [ ] **Filas sin icono reconocido.** Caen en el registro genérico con id aleatorio: se etiquetan «Transporte» y no se deduplican.

## Cerrados

- [x] **Etiqueta «(retorno)» en transportes** (0.3.4h). Decisión del dueño: no debe existir, porque al cancelar un envío los recursos vuelven al instante. El transporte se rotula solo «Transporte: ciudad». Los retornos de tropas conservan su etiqueta. Prueba: `test/trade-row-harness.js`.

- [x] **Hora exacta en la zona horaria del juego** (GA-003). Verificado por el dueño (2026-11-30): parece funcionar. Una captura muestra las horas «Llega» coherentes con las cuentas regresivas y con 2 horas de diferencia respecto al reloj del equipo.
- [x] **Aviso de la campana de comercio** (GA-001, 0.3.4g). Verificado por el dueño (2026-11-30): ahora se ve. Prueba: `test/bell-tip-harness.js`.
- [x] **Sonido de las alarmas tras recargar la página** (GA-008) y **ventana de consentimiento europeo** (GA-007). Verificados por el dueño (2026-11-30).
- [x] **Nombres Ataque, Espionaje y recurso «plata»** (0.3.3e). Vistos en el juego en una captura del panel (2026-11-30): «Ataque entrante», «Espionaje», «Transporte → … [pla…».

- [x] **Registro del mismo movimiento desde la vista normal y la premium** (GA-001). Verificado en el juego por el dueño (2026-11-30): los duplicados se manejan bien. Quedan aparte los retornos de tropas entre vistas.
- [x] **Botón «Limpiar historial»** (GA-008). Verificado en el juego por el dueño (2026-11-30).
- [x] **Alarma de ataque entrante (GA-005)**, con sonido propio repetido 3 veces y sin superponerse en 5 s (0.3.4c a 0.3.4f). Verificada en el juego por el dueño. La consulta propia al servidor solo corre sin GRCRT. Pruebas: `test/attack-alarm-harness.js`, `test/attack-sound-harness.js`.
- [x] **Panel arrastrable (GA-012)** con la posición recordada, y **capa del panel por debajo de las ventanas del juego (GA-013)** (0.3.4b). Verificados en el juego por el dueño. Prueba: `test/panel-drag-harness.js`.
- [x] **Varias alarmas a la vez con GRCRT o DIO-Tools.** Decisión del dueño (2026-11-30): se deja así; cada script suena por su cuenta y la nuestra se apaga en Configuración.
- [x] **Alarma personalizada 02:00 se mostraba como 14:00** (0.3.3a). La hora exacta se interpreta en la zona horaria del juego. Prueba: `test/custom-time-harness.js`.
- [x] **Campana de la lista de comercio sin «Ya registrado»** (0.3.3d). Id estable por transporte y tramo. Prueba: `test/trade-row-harness.js`.
- [x] **Ataque y espionaje etiquetados «Transporte»; «hierro» en vez de «plata»** (0.3.3e). Tipo leído de las clases del icono. Pruebas: `test/movement-icon-harness.js`, `test/trade-resources-harness.js`.
- [x] **Conquista con colono duplicada entre la vista normal y la premium** (0.3.3f y 0.3.3g). Etiqueta «Conquista» y coincidencia por hora (±3 s) y ciudad. Prueba: `test/cross-view-dedup-harness.js`.
- [x] **Mute (GA-004).** Decisión del dueño: 🔇 solo corta la alarma que suena y la configuración «Sonido» es el silencio permanente. Sin cambios de código; el botón 🔊❌ del toast ya no existe.
