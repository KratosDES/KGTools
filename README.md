# KGTools

Userscripts para Grepolis. Se instalan con [Tampermonkey](https://www.tampermonkey.net/). Ninguna herramienta automatiza acciones del juego.

## Herramientas

| Herramienta | Qué hace | Estado |
|---|---|---|
| **[grepo-alerts](grepo-alerts/)** | Avisos de movimientos, construcciones, reclutamientos y temporizadores propios, con alarma sonora; alarma de ataque entrante. | Publicada (canales estable y beta) |
| **[grepo-alliance](grepo-alliance/)** | Seguimiento de miembros y participación de una alianza. | Prototipo, aún sin probar dentro del juego |

## Instalación de grepo-alerts

1. Instala Tampermonkey en tu navegador.
2. Abre el enlace de un canal; Tampermonkey ofrecerá instalarlo:
   - **Estable** (recomendado): [grepo-alerts.user.js](https://raw.githubusercontent.com/KratosDES/KGTools/main/grepo-alerts/grepo-alerts.user.js)
   - **Beta** (prueba de novedades, puede tener errores): [grepo-alerts.user.js](https://raw.githubusercontent.com/KratosDES/KGTools/beta/grepo-alerts/grepo-alerts.user.js)
3. Las actualizaciones se aplican solas. Instala **un solo canal**: si están los dos, el segundo en cargar se detiene.

Los pasos y las funciones de cada herramienta están en su propio README.

## Ramas y versiones

- `main`: versión estable. `beta`: versión en prueba, que pasa a `main` cuando se da por buena.
- Versión `X.Y.Z` es una publicada. Una letra (`X.Y.Za`, `X.Y.Zb`…) es una versión de prueba de la beta.
- El número de versión de cada herramienta está en el `@version` de su script.

## Privacidad

Las estadísticas anónimas de uso de grepo-alerts están descritas en la [política de privacidad](https://kratosdes.github.io/KGTools/privacy/). En Europa solo se envían si las aceptas, y se pueden apagar en la configuración.

## Licencia

Software libre bajo la [GNU General Public License v3.0 o posterior](LICENSE) (GPL-3.0-or-later). Puedes usarlo, estudiarlo, modificarlo y redistribuirlo. Las versiones derivadas deben seguir bajo la misma licencia y publicar su código fuente.

Copyright (C) 2026 KratosDES.
