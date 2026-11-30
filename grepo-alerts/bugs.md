# Bugs y pendientes — grepo-alerts

Última revisión: 2026-11-27 (estable 0.3.4, beta 0.3.4a).

## Pendientes

- [ ] **Verificar en el juego.** Lo siguiente está corregido en el código y cubierto por pruebas, pero no se ha probado en el juego:
  - Hora exacta en la zona horaria del juego (GA-003).
  - Registro del mismo movimiento desde la vista normal y la premium sin duplicados (GA-001).
  - Nombres Ataque, Espionaje y Conquista; recurso «plata» en los transportes.
  - Sonido tras recargar la página y botón «Limpiar historial» (GA-008).
  - Ventana de consentimiento europeo (GA-007).
  - Alarma de ataque entrante: suena al subir el contador y se detiene en cero; la consulta propia al servidor solo corre sin GRCRT (GA-005, 0.3.4c). Ataques dentro de 5 s suenan una sola vez; el resto solo actualiza el aviso.
  - Sonido propio de la alarma de ataque entrante, repetido hasta durar al menos 3 s (0.3.4d y 0.3.4e). Si no suena, revisar la consola: el juego podría bloquear audio incrustado (`data:`); la alternativa es alojar el mp3 en un enlace.
  - Panel arrastrable desde la cabecera, con la posición recordada (GA-012 y GA-013, 0.3.4b).
- [ ] **Etiqueta «(retorno)» en transportes.** Depende de la clase `returning` del icono de la lista de comercio. Falta confirmar con filas reales qué significa en un transporte entre ciudades propias.
- [ ] **Retornos de tropas entre vistas.** La vista premium los llama `return_own_units` y la normal los ve como apoyo o ataque con `returning`, así que registrar el mismo retorno desde ambas vistas aún lo duplica.
- [ ] **Alarma de ataque con GRCRT o DIO-Tools instalados.** Cada script tiene su propia alarma, así que un ataque hace sonar varias. Se puede apagar la nuestra en Configuración; falta decidir si debe apagarse sola cuando detecta otra.
- [ ] **Filas sin icono reconocido.** Caen en el registro genérico con id aleatorio: se etiquetan «Transporte» y no se deduplican.

## Cerrados

- [x] **Alarma personalizada 02:00 se mostraba como 14:00** (0.3.3a). La hora exacta se interpreta en la zona horaria del juego. Prueba: `test/custom-time-harness.js`.
- [x] **Campana de la lista de comercio sin «Ya registrado»** (0.3.3d). Id estable por transporte y tramo. Prueba: `test/trade-row-harness.js`.
- [x] **Ataque y espionaje etiquetados «Transporte»; «hierro» en vez de «plata»** (0.3.3e). Tipo leído de las clases del icono. Pruebas: `test/movement-icon-harness.js`, `test/trade-resources-harness.js`.
- [x] **Conquista con colono duplicada entre la vista normal y la premium** (0.3.3f y 0.3.3g). Etiqueta «Conquista» y coincidencia por hora (±3 s) y ciudad. Prueba: `test/cross-view-dedup-harness.js`.
- [x] **Mute (GA-004).** Decisión del dueño: 🔇 solo corta la alarma que suena y la configuración «Sonido» es el silencio permanente. Sin cambios de código; el botón 🔊❌ del toast ya no existe.
