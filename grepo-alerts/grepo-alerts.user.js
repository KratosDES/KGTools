// ==UserScript==
// @name         GrepoAlerts (Beta) — Alertas para Grepolis
// @namespace    grepo-alerts-beta
// @version      0.3.4c
// @description  Alertas de movimientos, construcciones y eventos personalizados. Sin automatización.
// @author       KratosDES
// @icon         data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2064%2064%27%3E%3Crect%20width%3D%2764%27%20height%3D%2764%27%20rx%3D%2714%27%20fill%3D%27%232b1d10%27%2F%3E%3Cpath%20d%3D%27M32%2012c-9%200-15%207-15%2016v8l-5%208h40l-5-8v-8c0-9-6-16-15-16z%27%20fill%3D%27%23f0b429%27%2F%3E%3Ccircle%20cx%3D%2732%27%20cy%3D%2752%27%20r%3D%275%27%20fill%3D%27%23f0b429%27%2F%3E%3Ccircle%20cx%3D%2748%27%20cy%3D%2716%27%20r%3D%279%27%20fill%3D%27%23e5533d%27%2F%3E%3C%2Fsvg%3E
// @match        *://*.grepolis.com/game/*
// @exclude      *://forum.*.grepolis.com/*
// @exclude      *://wiki.*.grepolis.com/*
// @updateURL    https://raw.githubusercontent.com/KratosDES/KGTools/beta/grepo-alerts/grepo-alerts.user.js
// @downloadURL  https://raw.githubusercontent.com/KratosDES/KGTools/beta/grepo-alerts/grepo-alerts.user.js
// @grant        unsafeWindow
// @run-at       document-end
// @noframes
// ==/UserScript==

/**
 * GrepoAlerts v0.1.0
 *
 * Arquitectura modular en IIFE (single-file para TamperMonkey).
 * Módulos internos: Utils → EventBus → Storage → GameAccess →
 *                   Parser → Tracker → Notifications → UI → Bootstrap
 *
 * Estrategia de acceso al juego:
 *   1. uw.MM.getCollectionType('Commands') — modelos Backbone del juego (timestamps exactos)
 *   2. DOM fallback — parsea [data-end-at] o texto HH:MM:SS cuando el modelo no está
 *
 * Persistencia: localStorage con key grepo_alerts_{world}_{player}
 * Timer recovery: al recargar, restaura setTimeout desde timestamps guardados
 */

;(function (win) {
  'use strict';

  // ════════════════════════════════════════════════════════════════
  // CANAL + GUARDA CONTRA DOBLE INSTALACIÓN
  // La versión estable y la beta son dos scripts independientes (distinto @name y @namespace) que
  // comparten @match. Si están activos a la vez se pisarían win.GrepoAlerts, las campanas, el botón
  // flotante y las alertas. La primera que carga se queda con la página; la segunda no se inicializa
  // y avisa una vez por sesión. CHANNEL es lo único del cuerpo que cambia entre canales.
  // ════════════════════════════════════════════════════════════════
  // GUARD START
  const CHANNEL = 'beta';   // 'beta' | 'stable'
  const CHANNEL_NAME = { beta: 'GrepoAlerts (Beta)', stable: 'GrepoAlerts' };

  if (win.__GrepoAlertsLoaded) {
    const running = win.__GrepoAlertsLoaded;
    try {
      if (!sessionStorage.getItem('grepo_alerts_conflict_shown')) {
        sessionStorage.setItem('grepo_alerts_conflict_shown', '1');
        const box = document.createElement('div');
        box.setAttribute('role', 'alert');
        box.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:100000;max-width:320px;padding:12px 14px;'
          + 'background:#2b2418;color:#f1e6c8;border:1px solid #c8a96e;border-radius:6px;'
          + 'font:12px/1.4 sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.5)';
        box.textContent = `Tienes instaladas ${CHANNEL_NAME.stable} y ${CHANNEL_NAME.beta} al mismo tiempo. `
          + `Ahora funciona ${CHANNEL_NAME[running] ?? running}. Desactiva o elimina una de las dos en Tampermonkey `
          + 'para evitar conflictos.';
        const close = document.createElement('button');
        close.textContent = 'Entendido';
        close.style.cssText = 'display:block;margin:8px 0 0 auto;padding:3px 10px;cursor:pointer';
        close.onclick = () => box.remove();
        box.appendChild(close);
        document.body.appendChild(box);
      }
    } catch { /* sin sessionStorage ni DOM no hay aviso, pero tampoco conflicto */ }
    return;
  }
  win.__GrepoAlertsLoaded = CHANNEL;
  // GUARD END

  // ════════════════════════════════════════════════════════════════
  // NAMESPACE
  // ════════════════════════════════════════════════════════════════
  const GA = win.GrepoAlerts = {};

  // ════════════════════════════════════════════════════════════════
  // CONFIG
  // ════════════════════════════════════════════════════════════════
  GA.CHANNEL        = CHANNEL;
  GA.VERSION        = '0.3.4c';
  GA.VERSION_LABEL  = GA.VERSION + (CHANNEL === 'beta' ? ' (Beta)' : '');   // lo que se muestra; el payload y @version llevan solo el número
  GA.STORAGE_PREFIX = 'grepo_alerts';
  GA.POLL_INTERVAL  = 500;    // ms — intervalo de polling para init
  GA.MAX_RETRIES    = 60;     // 30 segundos máximo de espera
  GA.MAX_HISTORY    = 100;    // alertas máximas en storage
  GA.STALE_HOURS    = 24;     // horas hasta que una alerta expira
  GA.DEBUG          = false;

  const log  = (...a) => GA.DEBUG && console.log('%c[GrepoAlerts]', 'color:#c8a96e', ...a);
  const warn = (...a) => console.warn('[GrepoAlerts]', ...a);

  // ════════════════════════════════════════════════════════════════
  // MODULE: Utils
  // ════════════════════════════════════════════════════════════════
  GA.utils = {

    /**
     * Extrae un timestamp Unix (ms) de un elemento timer del DOM.
     * Soporta: [data-end-at], [data-time-until], texto HH:MM:SS, MM:SS.
     */
    parseTimer(el) {
      if (!el) return null;

      // Atributos de timestamp absoluto (segundos Unix → ms)
      const raw = el.getAttribute('data-end-at')
               || el.getAttribute('data-time-until')
               || el.getAttribute('data-countdown')
               || el.getAttribute('data-time');
      if (raw) {
        const n = parseInt(raw, 10);
        // Si el número tiene < 13 dígitos, probablemente es Unix segundos
        return n < 9999999999 ? n * 1000 : n;
      }

      // Fallback: parsear texto HH:MM:SS o MM:SS → tiempo relativo desde ahora
      const text = el.textContent.trim();
      const hms  = text.match(/^(\d+):(\d{2}):(\d{2})$/);
      const ms   = text.match(/^(\d+):(\d{2})$/);
      if (hms) {
        const secs = (+hms[1]) * 3600 + (+hms[2]) * 60 + (+hms[3]);
        return Date.now() + secs * 1000;
      }
      if (ms) {
        const secs = (+ms[1]) * 60 + (+ms[2]);
        return Date.now() + secs * 1000;
      }
      return null;
    },

    /** Formatea ms restantes en "2h 15m", "45m 3s", "12s" */
    formatRelative(tsMs) {
      const diff = tsMs - Date.now();
      if (diff <= 0) return 'Ahora';
      const s = Math.floor(diff / 1000);
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      const sec = s % 60;
      if (h > 0)   return `${h}h ${m}m`;
      if (m > 0)   return `${m}m ${sec}s`;
      return `${sec}s`;
    },

    /** Formatea timestamp como "HH:MM" usando la timezone del servidor del juego */
    formatTime(tsMs, tz) {
      try {
        const zone = tz ?? (win.uw || win).Game?.player_timezone;
        return new Intl.DateTimeFormat('en-GB', {
          timeZone: zone,
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
          hourCycle: 'h23',
        }).format(new Date(tsMs));
      } catch {
        return new Date(tsMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
      }
    },

    /**
     * Wall-clock HH:MM:SS in an IANA zone (game `player_timezone`) → epoch ms.
     * Uses the offset at the target instant (DST-safe). If that instant is not
     * in the future, rolls to the next civil day in that zone.
     */
    gameWallTimeToMs(hh, mm, ss, nowMs, tz) {
      hh = Number(hh) || 0;
      mm = Number(mm) || 0;
      ss = Number(ss) || 0;
      const now = nowMs ?? Date.now();
      if (!tz) {
        const d = new Date(now);
        d.setHours(hh, mm, ss, 0);
        if (d.getTime() <= now) d.setDate(d.getDate() + 1);
        return d.getTime();
      }

      const partsOf = (ms) => {
        const parts = new Intl.DateTimeFormat('en-GB', {
          timeZone: tz,
          year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit',
          hour12: false,
          hourCycle: 'h23',
        }).formatToParts(new Date(ms));
        const get = (type) => parseInt(parts.find(p => p.type === type).value, 10);
        let hour = get('hour');
        if (hour === 24) hour = 0;
        return { y: get('year'), mo: get('month'), d: get('day'), h: hour, mi: get('minute'), s: get('second') };
      };

      const wallToUtc = (y, mo, d, h, mi, s) => {
        let guess = Date.UTC(y, mo - 1, d, h, mi, s);
        for (let i = 0; i < 3; i++) {
          const p = partsOf(guess);
          const offset = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - guess;
          const next = Date.UTC(y, mo - 1, d, h, mi, s) - offset;
          if (next === guess) break;
          guess = next;
        }
        return guess;
      };

      const today = partsOf(now);
      let ts = wallToUtc(today.y, today.mo, today.d, hh, mm, ss);
      if (ts <= now) {
        const nxt = new Date(Date.UTC(today.y, today.mo - 1, today.d + 1));
        ts = wallToUtc(nxt.getUTCFullYear(), nxt.getUTCMonth() + 1, nxt.getUTCDate(), hh, mm, ss);
      }
      return ts;
    },

    /** ID único corto */
    uid() {
      return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    },

    /** Escapa HTML básico */
    esc(str) {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }
  };

  // ════════════════════════════════════════════════════════════════
  // MODULE: EventBus
  // pub/sub desacoplado para comunicación entre módulos
  // ════════════════════════════════════════════════════════════════
  GA.events = {
    _h: {},

    on(event, fn)  { (this._h[event] = this._h[event] || []).push(fn); },
    off(event, fn) { if (this._h[event]) this._h[event] = this._h[event].filter(h => h !== fn); },

    emit(event, ...args) {
      (this._h[event] || []).forEach(fn => {
        try { fn(...args); } catch (e) { warn('EventBus:', event, e); }
      });
    }
  };

  // ════════════════════════════════════════════════════════════════
  // MODULE: Storage
  // localStorage con key por world+player, expiración automática
  // ════════════════════════════════════════════════════════════════
  GA.storage = {

    _key() {
      return `${GA.STORAGE_PREFIX}_${GA._worldId()}_${GA._playerId()}`;
    },

    _read() {
      try   { return JSON.parse(localStorage.getItem(this._key()) || '{}'); }
      catch { return {}; }
    },

    _write(data) {
      try   { localStorage.setItem(this._key(), JSON.stringify(data)); }
      catch (e) { warn('Storage write:', e); }
    },

    /** Devuelve alertas no expiradas (< 24h pasado su timestamp) */
    getAlerts() {
      const cutoff = Date.now() - GA.STALE_HOURS * 3600 * 1000;
      return (this._read().alerts || []).filter(a => a.tsMs > cutoff);
    },

    /** Guarda alerta. Retorna false si ya existía (dedup por id). */
    saveAlert(alert) {
      const data = this._read();
      data.alerts = data.alerts || [];
      if (data.alerts.some(a => a.id === alert.id)) return false;
      data.alerts.push(alert);
      // Trim al máximo
      if (data.alerts.length > GA.MAX_HISTORY)
        data.alerts = data.alerts.slice(-GA.MAX_HISTORY);
      this._write(data);
      return true;
    },

    /**
     * Alerta pendiente equivalente a `alert`: misma hora (±toleranceMs) y alguna ciudad en común.
     * Une el registro desde la vista normal y desde la premium, que arman ids distintos y leen la hora
     * de una cuenta regresiva en el momento del clic. Si se equivoca, la alerta omitida habría sonado
     * a menos de toleranceMs de otra ya registrada contra la misma ciudad.
     */
    findEquivalent(alert, toleranceMs = 3000) {
      if (!alert.towns?.length) return null;
      return (this._read().alerts || []).find(a =>
        a.id !== alert.id
        && a.status === 'pending'
        && a.towns?.length
        && Math.abs(a.tsMs - alert.tsMs) <= toleranceMs
        && a.towns.some(t => alert.towns.includes(t))
      ) || null;
    },

    removeAlert(id) {
      const data = this._read();
      data.alerts = (data.alerts || []).filter(a => a.id !== id);
      this._write(data);
    },

    updateStatus(id, status) {
      const data = this._read();
      const a = (data.alerts || []).find(a => a.id === id);
      if (a) { a.status = status; this._write(data); }
    },

    getSettings() {
      return {
        soundEnabled:    true,
        visualEnabled:   true,
        browserEnabled:  false,
        autoplayEnabled: false,
        attackAlarmEnabled: true,
        volume:          0.6,
        earlyMs:         3000,
        ...(this._read().settings || {})
      };
    },

    saveSettings(patch) {
      const data = this._read();
      data.settings = { ...this.getSettings(), ...patch };
      this._write(data);
    }
  };

  // ════════════════════════════════════════════════════════════════
  // Helpers de contexto del juego
  // ════════════════════════════════════════════════════════════════

  /** Extrae world ID del dominio (ej: "ar102" de ar102.grepolis.com) */
  GA._worldId = () => {
    const m = location.hostname.match(/^([a-z]{2}\d+)\./);
    return m ? m[1] : 'unknown';
  };

  /** Player ID desde el game namespace */
  GA._playerId = () => {
    try { return (win.uw || win).Game?.player_id ?? 'unknown'; }
    catch { return 'unknown'; }
  };

  // ════════════════════════════════════════════════════════════════
  // MODULE: GameAccess
  // Wrapper sobre uw.MM — accede a colecciones Backbone del juego
  // ════════════════════════════════════════════════════════════════
  GA.game = {

    _uw() { return (win.uw || win); },

    /**
     * Accede a una colección Backbone por nombre.
     * API real de Grepolis: MM.getOnlyCollectionByName(name)
     * (distinto a la convención uw.MM.getCollectionType usada en bots externos)
     */
    _collection(name) {
      try { return this._uw().MM?.getOnlyCollectionByName?.(name) ?? null; }
      catch { return null; }
    },

    // Movimientos salientes/entrantes — Grepolis usa colecciones separadas
    getAttacks()       { return this._collection('Attack')?.models          || []; },
    getSupports()      { return this._collection('Support')?.models         || []; },
    getTrades()        { return this._collection('Trade')?.models           || []; },
    // Movimientos de tropas con hora de llegada. 'Attack' solo trae un contador
    // ({ town_id, incoming }), sin arrival_at; los ataques reales viven aquí.
    getMovements()     { return this._collection('MovementsUnits')?.models  || []; },
    getBuildingOrders(){ return this._collection('BuildingBuildData')?.models || []; },
    getUnitOrders()    { return this._collection('UnitOrder')?.models        || []; },

    /** Todos los modelos de tipo "comando" (ataque/apoyo/transporte) */
    getCommands() {
      return [
        ...this.getAttacks(),
        ...this.getSupports(),
        ...this.getTrades(),
      ];
    },

    /** true/false si el id es una ciudad mía; null si el juego no expone ITowns. */
    isOwnTown(id) {
      try {
        const t = this._uw().ITowns;
        if (!t) return null;
        return !!(t.towns?.[id] ?? t.getTown?.(id));
      } catch { return null; }
    },

    getCurrentTownId() {
      try { return this._uw().Game?.townId ?? null; }
      catch { return null; }
    },

    /**
     * Registra listeners en las colecciones Backbone.
     * add    = nuevo movimiento detectado → schedular alerta
     * remove = movimiento completado/cancelado → notificar
     * Se llama una sola vez — guarda flag _gaHooked para evitar duplicados.
     * También se puede re-llamar al detectar cambios en la toolbar (re-hook seguro).
     */
    hookCollections() {
      // Nombres reales de colecciones en Grepolis (verificado via MM.getCollections())
      ['Attack', 'Support', 'Trade', 'MovementsUnits', 'BuildingBuildData', 'UnitOrder'].forEach(name => {
        const col = this._collection(name);
        if (!col || col._gaHooked) return;
        col._gaHooked = true;

        // Nuevo modelo detectado → crear alerta con timer hasta arrival_at
        col.on('add', model => {
          GA.events.emit('model:added', { model, source: name });
          log(`Model added to ${name}:`, model.id);
        });

        // Modelo removido → movimiento completado, disparar notificación
        col.on('remove', model => {
          GA.events.emit('model:removed', { id: String(model.id), source: name });
          log(`Model removed from ${name}:`, model.id);
        });

        log(`Hooked Backbone collection: ${name}`);
      });

      // Escanear modelos ya existentes en la colección (cargados antes del hook)
      ['Attack', 'Support', 'Trade', 'MovementsUnits'].forEach(name => {
        const col = this._collection(name);
        if (!col?.models?.length) return;
        col.models.forEach(model => {
          GA.events.emit('model:added', { model, source: name });
        });
      });
    }
  };

  // ════════════════════════════════════════════════════════════════
  // MODULE: Parser
  // Transforma modelos Backbone o filas DOM en objetos Alert normalizados
  // ════════════════════════════════════════════════════════════════
  GA.parser = {

    TYPES: {
      attack:            { label: 'Ataque',         icon: '⚔️'  },
      support:           { label: 'Apoyo',           icon: '🛡️'  },
      return_own_units:  { label: 'Retorno',         icon: '↩️'  },
      colonization:      { label: 'Colonización',    icon: '🏛️'  },
      attack_takeover:   { label: 'Conquista',       icon: '🏛️'  },
      spy:               { label: 'Espionaje',       icon: '👁️'  },
      transport:         { label: 'Transporte',      icon: '📦'  },
      building:          { label: 'Construcción',    icon: '🏗️'  },
      unit:              { label: 'Reclutamiento',   icon: '🗡️'  },
      farm:              { label: 'Farm',            icon: '🌾'  },
      custom:            { label: 'Personalizada',   icon: '📝'  },
    },

    _meta(type) {
      return this.TYPES[type] || { label: type || 'Movimiento', icon: '📌' };
    },

    _base(id, type, tsMs, townId, extra) {
      const meta = this._meta(type);
      return {
        id,
        type,
        icon:      meta.icon,
        label:     extra?.label ?? meta.label,
        townId,
        tsMs,
        status:    'pending',
        trackedAt: Date.now(),
        ...extra
      };
    },

    /**
     * Tipo y sentido de una fila de la barra a partir de las clases de su icono
     * (p. ej. "attack_type32x32 attack_sea outgoing", "attack_spy", "support returning").
     * "attack_type32x32" es solo un tamaño, no un tipo. type es null si el icono no dice nada.
     */
    _fromIconClasses(icon) {
      const classes = icon ? [...icon.classList] : [];
      const has = re => classes.some(c => re.test(c));
      let type = null;
      if (has(/^attack_spy$|^spy$/))           type = 'spy';
      else if (has(/^attack_takeover$/))       type = 'attack_takeover';
      else if (has(/^attack(_land|_sea)?$/))   type = 'attack';
      else if (has(/^support$/))               type = 'support';
      else if (has(/^colonization$/))          type = 'colonization';
      return { type, returning: classes.includes('returning') };
    },

    /**
     * @param {Object} model  — modelo Backbone
     * @param {string} source — nombre real de la colección ('Attack'|'Support'|'Trade')
     */
    fromCommand(model, source = 'Attack') {
      const a = model.attributes ?? model;
      // Campo real verificado en consola: arrival_at (no arrive_at)
      const tsMs = a.arrival_at ? a.arrival_at * 1000 : null;
      if (!tsMs) return null;

      // destination_town_name no existe en Trade — extraer del link HTML (title="nombre")
      const dest = a.destination_town_name
        ?? (a.destination_town_link?.match(/title="([^"]+)"/)?.[1])
        ?? a.destination_town_id
        ?? '?';

      // Para trades: armar resumen de recursos
      const resources = source === 'Trade'
        ? [
            a.wood  > 0 ? `madera:${a.wood}`  : null,
            a.stone > 0 ? `piedra:${a.stone}` : null,
            a.iron  > 0 ? `plata:${a.iron}`   : null,
            a.gold  > 0 ? `oro:${a.gold}`     : null,
          ].filter(Boolean).join(' ')
        : null;

      const type = a.type ?? (source === 'Trade' ? 'transport' : 'attack');
      const meta = this._meta(type);
      const label = resources
        ? `${meta.label} → ${dest} [${resources}]`
        : `${meta.label} → ${dest}`;

      return this._base(
        `cmd_${model.id}`,
        type,
        tsMs,
        a.origin_town_id,
        {
          modelId: model.id,
          source,
          label,
          resources: resources ?? null,
        }
      );
    },

    /**
     * Movimiento de tropas de la colección 'MovementsUnits' (campos verificados en consola).
     * Solo los ataques generan alerta; apoyos y retornos se ignoran.
     * Distinto de fromCommand: aquí el origen/destino vienen como nombres de ciudad.
     */
    fromMovement(model) {
      const a = model.attributes ?? model;
      if (a.type !== 'attack' && a.type !== 'support') return null;
      const tsMs = a.arrival_at ? a.arrival_at * 1000 : null;
      if (!tsMs) return null;

      // Defensa entrante = apoyo que viene de una ciudad que no es mía.
      // Si el juego no expone mis ciudades (null) no se filtra nada.
      if (a.type === 'support' && GA.game.isOwnTown(a.home_town_id) === true) return null;

      const origin = a.town_name_origin ?? a.home_town_id ?? '?';
      const dest   = a.town_name_destination ?? a.target_town_id ?? '?';

      return this._base(
        `mov_${model.id}`,
        a.type,
        tsMs,
        a.target_town_id,
        {
          modelId: model.id,
          source:  'MovementsUnits',
          label:   `${this._meta(a.type).label}: ${origin} → ${dest}`,
          // Solo nombres (no los ids de reserva) para poder cotejar con las filas de las vistas
          towns:   [a.town_name_origin, a.town_name_destination].filter(n => typeof n === 'string')
        }
      );
    },

    /**
     * Fila de la lista de movimientos de la barra (div#movement_<id>).
     * Misma id que fromMovement para que el registro manual y el automático no se dupliquen.
     */
    fromMovementRow(wrap) {
      const idNum = wrap.id?.match(/^movement_(\d+)$/)?.[1];
      const ts    = Number(wrap.dataset.timestamp);
      if (!idNum || !ts) return null;

      const { type, returning } = this._fromIconClasses(wrap.querySelector('.icon'));
      if (!type) return null;

      const isUnits = wrap.dataset.commandtype === 'unit_movements';
      const town    = wrap.querySelector('.town_link a')?.textContent?.trim();
      const label   = `${this._meta(type).label}${returning ? ' (retorno)' : ''}`
                    + (town ? `: ${town}` : '');

      return this._base(
        isUnits ? `mov_${idNum}` : `dom_mov_${idNum}`,
        type,
        ts * 1000,
        GA.game.getCurrentTownId(),
        { modelId: Number(idNum), source: isUnits ? 'MovementsUnits' : 'DOM', label,
          ...(town ? { towns: [town] } : {}) }
      );
    },

    /**
     * Fila del visor de órdenes (Resumen → Órdenes): li.js-command-row con id command_<n>
     * o command_espionage_<n>. Todo sale del DOM: el tipo de data-command_type, la hora de
     * .countdown (tiempo restante) y las ciudades de .cmd_span.
     * El id es estable (cmdrow_…), así que pulsar la campana dos veces no duplica la alerta.
     */
    fromCommandRow(li) {
      const m = li.id?.match(/^command_(?:([a-z]+)_)?(\d+)$/);
      if (!m) return null;

      const tsMs = GA.utils.parseTimer(li.querySelector('.countdown'));
      if (!tsMs || tsMs <= Date.now()) return null;

      const TYPE_BY_CMD = {
        attack_land: 'attack', attack_sea: 'attack', revolt: 'attack',
        attack_spy: 'spy', support: 'support', farm_attack: 'farm', abort: 'return_own_units',
      };
      const cmdType  = li.dataset.command_type;
      const type     = TYPE_BY_CMD[cmdType] ?? cmdType ?? 'attack';
      const incoming = !!li.querySelector('.overview_incoming');
      // El visor siempre lista primero mi ciudad y después la otra; en una orden entrante la flecha va hacia mí
      const towns = [...li.querySelectorAll('.cmd_span .gp_town_link')].map(a => a.textContent.trim());
      const [origin, dest] = incoming ? [towns[1], towns[0]] : towns;

      const meta  = this._meta(type);
      const label = `${meta.label}${incoming ? ' entrante' : ''}`
                  + (origin && dest ? `: ${origin} → ${dest}` : '');

      return this._base(
        `cmdrow_${m[1] ? m[1] + '_' : ''}${m[2]}`,
        type,
        tsMs,
        GA.game.getCurrentTownId(),
        { modelId: Number(m[2]), source: 'DOM', label, towns: towns.filter(Boolean) }
      );
    },

    fromBuildingOrder(model) {
      const a = model.attributes ?? model;
      const tsMs = a.finished_at ? a.finished_at * 1000 : null;
      if (!tsMs) return null;

      return this._base(
        `bld_${model.id}`,
        'building',
        tsMs,
        a.town_id,
        {
          modelId: model.id,
          source:  'BuildingBuildData',
          label:   `Construcción: ${a.building_type ?? a.name ?? '?'}`
        }
      );
    },

    fromUnitOrder(model) {
      const a = model.attributes ?? model;
      const tsMs = (a.finish_time ?? a.finished_at);
      if (!tsMs) return null;
      const ts = tsMs < 9999999999 ? tsMs * 1000 : tsMs;

      return this._base(
        `unit_${model.id}`,
        'unit',
        ts,
        a.town_id,
        {
          modelId: model.id,
          source:  'UnitOrder',
          label:   `Reclutamiento: ${a.unit_name ?? '?'}`
        }
      );
    },

    /**
     * Fila de la lista de comercio de la barra (#toolbar_activity_trades_list .item.trade[data-id]).
     * Trae el id del trade pero ningún timestamp: la hora sale de .time (tiempo restante).
     * El id es estable por trade y por tramo (ida o retorno), así la campana detecta "Ya registrado".
     */
    fromTradeRow(row) {
      const idNum = row.dataset?.id;
      if (!idNum || !row.classList.contains('trade')) return null;

      const tsMs = GA.utils.parseTimer(row.querySelector('.time'));
      if (!tsMs || tsMs <= Date.now()) return null;

      const returning = !!row.querySelector('.icon.returning');
      const town      = row.querySelector('.town_link a')?.textContent?.trim();
      const label     = `${this._meta('transport').label}${returning ? ' (retorno)' : ''}`
                      + (town ? `: ${town}` : '');

      return this._base(
        `dom_trade_${idNum}${returning ? '_ret' : ''}`,
        'transport',
        tsMs,
        GA.game.getCurrentTownId(),
        { modelId: Number(idNum), source: 'DOM', label }
      );
    },

    /**
     * Fallback DOM: extrae datos desde una fila HTML que contiene un timer.
     * Infiere el tipo de movimiento por keywords en el texto de la fila.
     */
    fromRow(row) {
      const timerEl = row.querySelector(
        '[data-end-at], [data-time-until], [data-countdown], .timer_watch, .countdown, .eta, .time'
      );
      const tsMs = GA.utils.parseTimer(timerEl);
      if (!tsMs || tsMs <= Date.now()) return null;

      // Inferir tipo por texto del row
      const text = (row.textContent ?? '').toLowerCase();
      const typeMap = [
        ['attack',   ['attack', 'ataque']],
        ['support',  ['support', 'apoyo']],
        ['transport',['transport', 'transporte', 'recurso']],
        ['building', ['building', 'construcc', 'edificio']],
        ['unit',     ['unit', 'recruit', 'reclutam']],
      ];
      let type = 'transport';
      for (const [t, keys] of typeMap) {
        if (keys.some(k => text.includes(k))) { type = t; break; }
      }

      // Las filas de la barra no traen texto con el tipo: el icono sí (attack_sea, attack_spy, support…)
      const fromIcon = this._fromIconClasses(row.querySelector('.icon'));
      const extra = { source: 'DOM' };
      if (fromIcon.type) {
        type = fromIcon.type;
        const town = row.querySelector('.town_link a')?.textContent?.trim();
        extra.label = `${this._meta(type).label}${fromIcon.returning ? ' (retorno)' : ''}`
                    + (town ? `: ${town}` : '');
        if (town) extra.towns = [town];
      }

      return this._base(
        `dom_${GA.utils.uid()}`,
        type,
        tsMs,
        GA.game.getCurrentTownId(),
        extra
      );
    }
  };

  // ════════════════════════════════════════════════════════════════
  // MODULE: Tracker
  // Gestiona el ciclo de vida de las alertas: track → schedule → complete
  // ════════════════════════════════════════════════════════════════
  GA.tracker = {

    _timers: new Map(),   // alert.id → setTimeout handle

    /** Registra una nueva alerta y schedula su notificación */
    track(alert) {
      if (!alert) return false;

      const saved = GA.storage.saveAlert(alert);
      if (!saved) {
        log('Already tracked:', alert.id);
        return false;
      }

      this._schedule(alert);
      GA.events.emit('alert:added', alert);
      log(`Tracked [${alert.type}] "${alert.label}" @ ${GA.utils.formatTime(alert.tsMs)}`);
      return true;
    },

    /** Cancela y elimina una alerta */
    untrack(id) {
      const h = this._timers.get(id);
      if (h) { clearTimeout(h); this._timers.delete(id); }
      GA.storage.removeAlert(id);
      GA.events.emit('alert:removed', id);
    },

    /** Schedula el setTimeout para la notificación */
    _schedule(alert) {
      const settings = GA.storage.getSettings();
      const delay = alert.tsMs - Date.now() - (settings.earlyMs ?? 0);

      if (delay <= 0) {
        // Pasó o está ocurriendo ahora
        this._notify(alert);
        return;
      }

      const handle = setTimeout(() => {
        this._notify(alert);
        this._timers.delete(alert.id);
      }, delay);

      this._timers.set(alert.id, handle);
    },

    _notify(alert) {
      GA.notifications.fire(alert);
      GA.storage.updateStatus(alert.id, 'notified');
      GA.events.emit('alert:notified', alert);
    },

    /**
     * Al recargar la página: restaura alertas pending del storage
     * y reschedula sus timers. Las alertas ya notificadas se dejan en historial.
     */
    restore() {
      const alerts = GA.storage.getAlerts();
      let count = 0;
      for (const a of alerts) {
        if (a.status === 'pending') {
          this._schedule(a);
          count++;
        }
      }
      log(`Restored ${count} pending alerts`);
    },

    /**
     * Cuando Backbone emite 'remove' en una colección,
     * busca si alguna alerta pendiente corresponde a ese modelo.
     */
    onModelRemoved({ id, source }) {
      const alerts = GA.storage.getAlerts();
      for (const a of alerts) {
        if (a.status === 'pending'
            && a.source === source
            && String(a.modelId) === String(id)) {
          const h = this._timers.get(a.id);
          if (h) { clearTimeout(h); this._timers.delete(a.id); }
          this._notify(a);
        }
      }
    },

    /**
     * Cuando Backbone emite 'add' en una colección,
     * parsea el modelo y schedula la alerta automáticamente.
     */
    onModelAdded({ model, source }) {
      let alert = null;

      if (source === 'BuildingBuildData') {
        alert = GA.parser.fromBuildingOrder(model);
      } else if (source === 'UnitOrder') {
        alert = GA.parser.fromUnitOrder(model);
      } else if (source === 'MovementsUnits') {
        alert = GA.parser.fromMovement(model);
      } else {
        // Attack, Support, Trade
        alert = GA.parser.fromCommand(model, source);
      }

      if (alert && GA.tracker.track(alert)) {
        GA.telemetry.count('alerts_auto_created');
      }
    }
  };

  // ════════════════════════════════════════════════════════════════
  // MODULE: Notifications
  // Tres canales: sonido (Web Audio) + visual (toast in-game) + browser
  // ════════════════════════════════════════════════════════════════
  GA.notifications = {

    _ctx: null,
    _oscillators: [],

    _audioCtx() {
      if (!this._ctx)
        this._ctx = new (window.AudioContext || window.webkitAudioContext)();
      return this._ctx;
    },

    /** opts.silent: muestra el aviso sin sonido (para no superponer alarmas). */
    fire(alert, opts = {}) {
      const s = GA.storage.getSettings();
      log('Firing notification:', alert.label);
      if (s.soundEnabled && !opts.silent) {
        this.sound();
        GA.ui.showMuteIndicator(true);
      }
      if (s.visualEnabled)  this.toast(alert);
      if (s.browserEnabled) this.browser(alert);
    },

    /** Crea el AudioContext bajo demanda y lo reanuda si el navegador lo dejó suspendido */
    _unlockAudio() {
      try {
        const ctx = this._audioCtx();
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        return ctx;
      } catch (e) {
        log('Audio unlock error:', e);
        return null;
      }
    },

    /** Desbloquea el audio en el primer gesto del usuario (click, tecla o toque) */
    armAudioUnlock() {
      const events = ['pointerdown', 'keydown', 'touchstart'];
      const unlock = () => {
        events.forEach(ev => document.removeEventListener(ev, unlock, true));
        this._unlockAudio();
      };
      events.forEach(ev => document.addEventListener(ev, unlock, true));
    },

    /** Alarma tipo despertador — repite la secuencia 3 veces */
    sound() {
      try {
        const ctx = this._unlockAudio();
        if (!ctx) return;
        const vol     = Math.min(1, Math.max(0, GA.storage.getSettings().volume ?? 0.6));
        const now     = ctx.currentTime;
        this._oscillators = [];
        const BEEPS   = 8;
        const ON      = 0.14;
        const OFF     = 0.07;
        const REPEATS = 3;
        const PAUSE   = 0.8;
        const seqDur  = BEEPS * (ON + OFF);
        this._soundEndsAt = Date.now() + (REPEATS * (seqDur + PAUSE) - PAUSE) * 1000;

        for (let r = 0; r < REPEATS; r++) {
          const base = now + r * (seqDur + PAUSE);
          for (let i = 0; i < BEEPS; i++) {
            const t    = base + i * (ON + OFF);
            const freq = i % 2 === 0 ? 1050 : 880;
            const osc  = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.type = 'square';
            osc.frequency.value = freq;
            gain.gain.setValueAtTime(vol, t);
            gain.gain.exponentialRampToValueAtTime(0.001, t + ON);
            osc.start(t);
            osc.stop(t + ON);
            this._oscillators.push(osc);
          }
        }
      } catch (e) { log('Audio error:', e); }
    },

    /** true mientras la alarma sigue sonando */
    isSounding() {
      return Date.now() < (this._soundEndsAt || 0);
    },

    /** Detiene la alarma al instante — cancela todos los osciladores programados */
    stopSound() {
      this._soundEndsAt = 0;
      this._oscillators.forEach(osc => {
        try { osc.stop(); } catch (e) { /* ya detenido o nunca arrancó */ }
      });
      this._oscillators = [];
      GA.ui.showMuteIndicator(false);
    },

    /** Toast overlay dentro del juego */
    toast(alert) {
      let container = document.getElementById('ga_toast_container');
      if (!container) {
        container = document.createElement('div');
        container.id = 'ga_toast_container';
        document.body.appendChild(container);
      }

      const isCustom = alert.type === 'custom';
      const renewBtn = isCustom
        ? '<button class="ga_toast_renew" aria-label="Renovar" title="Renovar alarma">🔄</button>'
        : '';

      const el = document.createElement('div');
      el.className = 'ga_toast';
      el.innerHTML = `
        <span class="ga_toast_icon">${GA.utils.esc(alert.icon)}</span>
        <div class="ga_toast_body">
          <div class="ga_toast_title">${GA.utils.esc(alert.title || 'Movimiento completado')}</div>
          <div class="ga_toast_msg">${GA.utils.esc(alert.label)}</div>
        </div>
        ${renewBtn}
        <button class="ga_toast_close" aria-label="Cerrar">×</button>
      `;

      // Renovar: re-schedula la alerta con el mismo delay original
      if (isCustom) {
        el.querySelector('.ga_toast_renew').onclick = () => {
          const originalDelay = alert.tsMs - alert.trackedAt;
          alert.tsMs = Date.now() + originalDelay;
          alert.status = 'pending';
          GA.storage.updateStatus(alert.id, 'pending');
          GA.tracker._schedule(alert);
          GA.events.emit('alert:added', alert);
          el.remove();
        };
      }

      el.querySelector('.ga_toast_close').onclick = () => el.remove();
      container.appendChild(el);

      // Animación entrada
      requestAnimationFrame(() => el.classList.add('ga_show'));
      // Auto-dismiss después de 8s
      setTimeout(() => el.classList.remove('ga_show'), 7700);
      setTimeout(() => el.remove(), 8200);
    },

    /** Notificación nativa del SO */
    browser(alert) {
      if (!('Notification' in window)) return;
      if (Notification.permission === 'granted') {
        new Notification(`${alert.icon} GrepoAlerts`, {
          body: alert.label,
          icon: '/favicon.ico',
          tag:  `ga_${alert.id}`
        });
      } else if (Notification.permission !== 'denied') {
        // Solicitamos en el primer click (ver UI.requestBrowserPermission)
      }
    },

    requestBrowserPermission() {
      if ('Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission().then(p => {
          log('Browser notification permission:', p);
        });
      }
    }
  };

  // ════════════════════════════════════════════════════════════════
  // MODULE: AttackAlarm (GA-005)
  // Alarma de ataque entrante. Misma señal que GRCRT y DIO-Tools (y NaKamize en el lab): el contador del
  // indicador de ataques de la barra (div.activity.attack_indicator .count). Si sube, suena; si llega a 0,
  // se detiene. El juego pide notificaciones solo cada 5 min; GRCRT lo hace cada 10 s con
  // gpAjax.ajaxGet('notify','fetch'). Si GRCRT no está, lo hacemos nosotros con la misma llamada.
  // ════════════════════════════════════════════════════════════════
  GA.attackAlarm = {
    POLL_MS: 10000,
    SOUND_GAP_MS: 5000,   // ataques dentro de este lapso suenan una sola vez
    _last: 0,
    _ringing: false,
    _lastRingAt: 0,

    /** Ataques entrantes que muestra el indicador de la barra (0 si está apagado o no se puede leer). */
    readCount() {
      const ind = document.querySelector('div.activity.attack_indicator');
      if (!ind || !ind.classList.contains('active')) return 0;
      const n = parseInt(ind.querySelector('.count')?.textContent, 10);
      return Number.isFinite(n) ? n : 0;
    },

    /** true si GRCRT está en la página (hace su propia consulta cada 10 s). */
    grcrtPresent() {
      return !!(GA.game._uw().RepConv || document.getElementById('grcrt_mnu') || document.getElementById('grcrtSound'));
    },

    /** Reacciona al valor del contador: sube = ataque nuevo (suena); 0 = se acabó (corta). */
    onCount(n) {
      const prev = this._last;
      this._last = n;
      if (n > prev) {
        if (!GA.storage.getSettings().attackAlarmEnabled) return;
        // Sin superponer sonidos: si ya sonó hace menos de 5 s o sigue sonando, solo se actualiza el aviso.
        const now    = Date.now();
        const silent = now - this._lastRingAt < this.SOUND_GAP_MS || GA.notifications.isSounding();
        if (!silent) this._lastRingAt = now;
        this._ringing = true;
        GA.notifications.fire({
          id: `attack_in_${now}`, type: 'attack', icon: '⚔️',
          title: 'Ataque entrante', label: `Ataques entrantes: ${n}`, tsMs: now
        }, { silent });
      } else if (n === 0 && this._ringing) {
        this._ringing = false;
        this._lastRingAt = 0;
        GA.notifications.stopSound();
      }
    },

    /** Pide al juego las notificaciones nuevas (sin esto un ataque puede tardar hasta 5 min en aparecer). */
    _poll() {
      if (!GA.storage.getSettings().attackAlarmEnabled || this.grcrtPresent()) return;
      try { GA.game._uw().gpAjax?.ajaxGet('notify', 'fetch', { no_sysmsg: false }, false, () => {}); }
      catch (e) { log('notify/fetch error:', e); }
    },

    start() {
      let tries = 0;
      const attach = () => {
        const ind = document.querySelector('div.activity.attack_indicator');
        if (!ind) {
          if (tries++ < 120) setTimeout(attach, 500);
          else warn('Attack indicator not found — incoming attack alarm disabled');
          return;
        }
        new MutationObserver(() => this.onCount(this.readCount()))
          .observe(ind, { attributes: true, childList: true, characterData: true, subtree: true });
        this.onCount(this.readCount());   // ya hay ataques al cargar: también avisa
      };
      attach();
      setInterval(() => this._poll(), this.POLL_MS);
    }
  };

  // ════════════════════════════════════════════════════════════════
  // MODULE: Telemetry
  // Estadísticas de uso anónimas (nivel B): código de instalación aleatorio + mundo.
  // Nunca se envía el ID de jugador, nombres, ciudades ni el contenido de las alertas.
  // Política: GA.POLICY_URL. Spec: openspec/changes/usage-telemetry (repo Grepo-Smart).
  // ════════════════════════════════════════════════════════════════
  GA.TELEMETRY_URL  = 'https://grepo-smart.lingering-boat-c9b7.workers.dev/telemetry';   // URL del Worker. Vacío = no se envía nada ni se muestra la ventana
  GA.POLICY_URL     = 'https://kratosdes.github.io/KGTools/privacy/';
  GA.POLICY_VERSION = '2026-10-31';

  GA.telemetry = {

    TOOL:     'grepo-alerts',
    FEATURES: ['alerts_auto_created', 'bell_used', 'custom_alert_created', 'alert_notified'],
    STORE_KEY: 'grepo_alerts_telemetry',   // sin world/player: no se cruza con el ID de jugador

    EUROPE_TZ: ['Atlantic/Canary', 'Atlantic/Madeira', 'Atlantic/Azores', 'Atlantic/Reykjavik', 'Atlantic/Faroe'],
    EUROPE_REGIONS: ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT',
                     'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'IS', 'LI', 'NO', 'GB', 'CH'],

    /**
     * ¿Hay que pedir aceptación? Decide la zona horaria; el idioma solo desempata cuando no hay zona
     * horaria legible y nunca exime a una zona europea (UT-10). Sin ninguna señal legible: no.
     */
    regionNeedsConsent(timeZone, languages) {
      if (typeof timeZone === 'string' && timeZone) {
        return timeZone.startsWith('Europe/') || this.EUROPE_TZ.includes(timeZone);
      }
      for (const lang of languages || []) {
        const region = String(lang).split(/[-_]/).slice(1).find(p => /^[A-Za-z]{2}$/.test(p));
        if (region && this.EUROPE_REGIONS.includes(region.toUpperCase())) return true;
      }
      return false;
    },

    consentNeeded() {
      let tz;
      try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { /* sin zona horaria */ }
      const langs = navigator.languages?.length ? navigator.languages : (navigator.language ? [navigator.language] : []);
      return this.regionNeedsConsent(tz, langs);
    },

    _read() {
      try   { return JSON.parse(localStorage.getItem(this.STORE_KEY) || '{}'); }
      catch { return {}; }
    },

    _write(patch) {
      try   { localStorage.setItem(this.STORE_KEY, JSON.stringify({ ...this._read(), ...patch })); }
      catch (e) { warn('Telemetry storage write:', e); }
    },

    /** Código aleatorio por instalación. No se deriva de nada del jugador (UT-07). */
    getInstallId() {
      const st = this._read();
      if (st.installId) return st.installId;
      try {
        const id = crypto.randomUUID();
        this._write({ installId: id });
        return id;
      } catch { return null; }
    },

    isEnabled() { return this._read().enabled !== false; },
    setEnabled(on) { this._write({ enabled: !!on }); },

    /** Hay una elección guardada para la versión actual de la política */
    consentRecorded() {
      const c = this._read().consent;
      return !!c && c.policyVersion === GA.POLICY_VERSION;
    },

    consentAccepted() {
      const c = this._read().consent;
      return !!c && c.policyVersion === GA.POLICY_VERSION && c.choice === 'accepted';
    },

    setConsent(choice) {
      this._write({
        consent: { policyVersion: GA.POLICY_VERSION, choice, ts: Date.now() },
        enabled: choice === 'accepted',
      });
    },

    /** Suma un uso de función (solo las claves permitidas) */
    count(feature) {
      if (!GA.TELEMETRY_URL || !this.FEATURES.includes(feature) || !this.isEnabled()) return;
      // En Europa no se cuenta nada hasta que la persona acepta
      if (this.consentNeeded() && !this.consentAccepted()) return;
      const counters = { ...(this._read().counters || {}) };
      counters[feature] = Math.min((counters[feature] || 0) + 1, 10000);
      this._write({ counters });
    },

    /** Envía como máximo una vez por día UTC. Un fallo se ignora y se reintenta en la próxima carga (UT-08). */
    maybeSend(now = Date.now()) {
      if (!GA.TELEMETRY_URL || !this.isEnabled()) return false;
      if (this.consentNeeded() && !this.consentAccepted()) return false;

      const day = new Date(now).toISOString().slice(0, 10);
      if (this._read().lastDay === day) return false;

      const world = GA._worldId();
      if (!/^[a-z]{2,3}\d{1,4}$/.test(world)) return false;
      const installId = this.getInstallId();
      if (!installId) return false;

      const sent = { ...(this._read().counters || {}) };
      const payload = { install_id: installId, world, tool: this.TOOL, version: GA.VERSION, features: sent };

      fetch(GA.TELEMETRY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        credentials: 'omit',
        keepalive: true,
      }).then(res => {
        if (res.status !== 204) return;
        // Descontar lo enviado: lo contado mientras la petición estaba en vuelo se conserva
        const left = { ...(this._read().counters || {}) };
        for (const k of Object.keys(sent)) {
          left[k] = (left[k] || 0) - sent[k];
          if (left[k] <= 0) delete left[k];
        }
        this._write({ lastDay: day, counters: left });
      }).catch(() => { /* sin reintentos en bucle */ });
      return true;
    },

    /** Al iniciar: pide aceptación si corresponde (y hay a dónde enviar), si no intenta enviar */
    start() {
      if (!GA.TELEMETRY_URL) return;
      if (this.consentNeeded() && !this.consentRecorded()) this.showConsentWindow();
      else this.maybeSend();
    },

    /** Ventana flotante de aceptación (UT-11). Se puede reabrir desde los ajustes. */
    showConsentWindow() {
      if (document.getElementById('ga_consent')) return;
      const box = document.createElement('div');
      box.id = 'ga_consent';
      box.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:100001;'
        + 'max-width:340px;padding:14px 16px;border:1px solid #8b6914;border-radius:8px;'
        + 'background:linear-gradient(135deg,#2a1d0a,#1e1507);color:#d4b483;'
        + 'font:13px/1.45 "Trebuchet MS",Tahoma,sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.75)';
      box.innerHTML = `
        <div style="font-size:10px;letter-spacing:.5px;text-transform:uppercase;color:#8b7a52">GrepoAlerts · Privacidad</div>
        <div style="margin:6px 0 10px">Al usar nuestra extensión aceptas las
          <a href="${GA.POLICY_URL}" target="_blank" rel="noopener noreferrer" style="color:#e8c87a">políticas</a>.</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <button id="ga_consent_yes" style="cursor:pointer;padding:6px 14px;border:1px solid #c8a96e;border-radius:6px;background:#c8a96e;color:#1e1507;font-weight:700">Usar Alarma</button>
          <button id="ga_consent_no" style="cursor:pointer;padding:4px 8px;border:none;background:none;color:#8b7a52;text-decoration:underline;font-size:11px">No quiero ayudar</button>
        </div>`;
      document.body.appendChild(box);
      const close = choice => {
        this.setConsent(choice);
        box.remove();
        if (choice === 'accepted') this.maybeSend();
        GA.ui._buildSettings?.();
      };
      box.querySelector('#ga_consent_yes').onclick = () => close('accepted');
      box.querySelector('#ga_consent_no').onclick  = () => close('declined');
    }
  };

  // ════════════════════════════════════════════════════════════════
  // MODULE: UI
  // FAB + Panel + Bell buttons + MutationObserver
  // ════════════════════════════════════════════════════════════════
  GA.ui = {

    _observer:    null,
    _panelOpen:   false,
    _activeTab:   'active',
    _refreshTick: null,
    _injected:    new WeakSet(),   // rows ya procesados

    // ─── CSS ──────────────────────────────────────────────────────
    injectStyles() {
      if (document.getElementById('ga_styles')) return;
      const s = document.createElement('style');
      s.id = 'ga_styles';
      s.textContent = `
        /* ─ Tokens ─ */
        :root {
          --ga-gold:    #c8a96e;
          --ga-gold-lt: #e8c87a;
          --ga-bg:      #1e1507;
          --ga-bg2:     #2d1e08;
          --ga-bg3:     #3d2d11;
          --ga-border:  #5a3d12;
          --ga-text:    #d4b483;
          --ga-muted:   #8b7a52;
          --ga-green:   #27ae60;
          --ga-red:     #e74c3c;
        }

        /* ─ Bell button ─ */
        .ga_bell {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 22px;
          height: 22px;
          font-size: 13px;
          cursor: pointer;
          opacity: 0.4;
          transition: opacity .15s, transform .1s;
          user-select: none;
          margin: 0 3px;
          vertical-align: middle;
          flex-shrink: 0;
          position: relative;
        }
        /* Lista de movimientos: superpuesta junto a la hora, fuera del flujo para no mover el nombre de la ciudad */
        .ga_bell.ga_bell_mov {
          position: absolute;
          margin: 0;
          top: 0;
          left: 0;
          visibility: hidden;   /* se muestra cuando _placeMovBell calcula su posición */
        }
        .ga_bell:hover           { opacity: 1; transform: scale(1.2); }
        .ga_bell.ga_tracked      { opacity: 1; }
        .ga_bell.ga_tracked span { display: none; }
        .ga_bell.ga_ringing      { animation: ga_ring .35s ease; }
        @keyframes ga_ring {
          0%,100% { transform: rotate(0);    }
          25%     { transform: rotate(18deg); }
          75%     { transform: rotate(-18deg);}
        }

        /* Bell tooltip */
        .ga_bell_tip {
          position: absolute;
          bottom: 125%;
          left: 50%;
          transform: translateX(-50%);
          background: var(--ga-bg3);
          border: 1px solid var(--ga-border);
          color: var(--ga-text);
          padding: 3px 8px;
          border-radius: 4px;
          font-size: 11px;
          white-space: nowrap;
          pointer-events: none;
          z-index: 999999;
          opacity: 0;
          animation: ga_fadein .2s .1s forwards, ga_fadeout .2s 2.3s forwards;
        }
        @keyframes ga_fadein  { to { opacity: 1; } }
        @keyframes ga_fadeout { to { opacity: 0; } }

        /* ─ FAB ─ */
        #ga_fab {
          position: fixed;
          bottom: 76px;
          left: 14px;
          z-index: 99999;
          width: 46px;
          height: 46px;
          border-radius: 50%;
          background: linear-gradient(145deg, #c8a96e, #7a5510);
          border: 2px solid var(--ga-border);
          box-shadow: 0 4px 14px rgba(0,0,0,.65);
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 22px;
          user-select: none;
          transition: transform .15s;
        }
        #ga_fab:hover { transform: scale(1.08); }
        /* Docked: cuando el FAB vive dentro de #icons_container_left,
           fluye como un ícono más de la barra del juego (sin position:fixed). */
        #ga_fab.ga_fab_docked {
          position: relative;
          bottom: auto;
          left: auto;
          margin: 4px auto 0;
          width: 40px;
          height: 40px;
          font-size: 20px;
        }
        #ga_fab_badge {
          position: absolute;
          top: -5px;
          right: -5px;
          background: var(--ga-red);
          color: #fff;
          border-radius: 50%;
          min-width: 18px;
          height: 18px;
          font-size: 11px;
          font-weight: 700;
          display: none;
          align-items: center;
          justify-content: center;
          padding: 0 2px;
        }
        #ga_fab_badge.ga_visible { display: flex; }
        .ga_fab_mute {
          position: fixed;
          bottom: 30px;
          left: 155px;
          z-index: 99999;
          background: var(--ga-red);
          color: #fff;
          border: 2px solid #a33;
          border-radius: 50%;
          width: 32px;
          height: 32px;
          font-size: 16px;
          display: none;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          line-height: 1;
          box-shadow: 0 2px 8px rgba(0,0,0,.6);
          animation: ga_pulse 1s ease infinite;
        }
        .ga_fab_mute.ga_visible { display: flex; }
        @keyframes ga_pulse {
          0%,100% { transform: scale(1); }
          50% { transform: scale(1.1); }
        }

        /* ─ Panel ─ */
        #ga_panel {
          position: fixed;
          bottom: 132px;
          left: 14px;
          z-index: 900;
          width: 320px;
          max-height: 460px;
          background: linear-gradient(180deg, var(--ga-bg3) 0%, var(--ga-bg) 100%);
          border: 2px solid #8b6914;
          border-radius: 8px;
          box-shadow: 0 8px 28px rgba(0,0,0,.8);
          font-family: "Trebuchet MS", Tahoma, sans-serif;
          color: var(--ga-text);
          display: none;
          flex-direction: column;
          overflow: hidden;
        }
        #ga_panel.ga_open { display: flex; }

        /* Panel header */
        .ga_ph {
          padding: 10px 14px;
          background: linear-gradient(180deg, #5a3d12, #3a2508);
          border-bottom: 1px solid #7a5510;
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-shrink: 0;
          cursor: move;
          user-select: none;
        }
        .ga_ph_title {
          font-size: 13px;
          font-weight: 700;
          color: var(--ga-gold-lt);
          letter-spacing: .4px;
        }
        .ga_ph_btn {
          background: none;
          border: 1px solid var(--ga-border);
          color: var(--ga-gold);
          border-radius: 4px;
          padding: 2px 8px;
          font-size: 11px;
          cursor: pointer;
          font-family: inherit;
          transition: background .15s;
        }
        .ga_ph_btn:hover { background: rgba(200,169,110,.15); }
        .ga_ph_actions { display: flex; align-items: center; gap: 6px; }
        .ga_ph_close { padding: 2px 7px; font-weight: 700; line-height: 1; }

        /* Tabs */
        .ga_tabs {
          display: flex;
          border-bottom: 1px solid var(--ga-bg2);
          flex-shrink: 0;
          background: rgba(0,0,0,.2);
        }
        .ga_tab {
          flex: 1;
          padding: 7px 4px;
          text-align: center;
          font-size: 11px;
          cursor: pointer;
          color: var(--ga-muted);
          border-bottom: 2px solid transparent;
          transition: color .15s;
        }
        .ga_tab.ga_on {
          color: var(--ga-gold-lt);
          border-bottom-color: var(--ga-gold);
          background: rgba(200,169,110,.05);
        }

        /* Content area */
        .ga_content {
          flex: 1;
          overflow-y: auto;
          padding: 6px;
          scrollbar-width: thin;
          scrollbar-color: var(--ga-border) transparent;
        }
        .ga_content::-webkit-scrollbar { width: 4px; }
        .ga_content::-webkit-scrollbar-thumb { background: var(--ga-border); border-radius: 2px; }

        /* Alert row */
        .ga_row {
          display: flex;
          align-items: center;
          gap: 7px;
          padding: 7px 8px;
          border-radius: 5px;
          margin-bottom: 3px;
          background: rgba(255,255,255,.03);
          border: 1px solid transparent;
          border-left: 3px solid var(--ga-border);
          transition: border-color .15s;
        }
        .ga_row:hover { border-color: var(--ga-gold); }
        .ga_row.ga_done { border-left-color: var(--ga-green); opacity: .65; }

        .ga_row_icon { font-size: 16px; flex-shrink: 0; }
        .ga_row_info { flex: 1; min-width: 0; }
        .ga_row_label {
          font-size: 12px;
          font-weight: 700;
          color: var(--ga-text);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .ga_row_meta { font-size: 10px; color: var(--ga-muted); margin-top: 1px; }

        .ga_row_cd {
          font-size: 11px;
          font-weight: 700;
          color: var(--ga-gold-lt);
          text-align: right;
          flex-shrink: 0;
          min-width: 46px;
        }
        .ga_row_cd.ga_urgent { color: var(--ga-red); }

        .ga_row_del {
          background: none;
          border: none;
          color: var(--ga-border);
          cursor: pointer;
          font-size: 15px;
          line-height: 1;
          padding: 0 2px;
          flex-shrink: 0;
          transition: color .15s;
          font-family: inherit;
        }
        .ga_row_del:hover { color: var(--ga-red); }

        /* Empty state */
        .ga_empty {
          text-align: center;
          color: var(--ga-border);
          padding: 24px 16px;
          font-size: 12px;
          line-height: 1.6;
        }
        .ga_empty_hint {
          margin-top: 6px;
          font-size: 10px;
          color: var(--ga-muted);
          opacity: .7;
        }

        /* Settings */
        .ga_srow {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 9px 4px;
          border-bottom: 1px solid var(--ga-bg2);
          font-size: 12px;
        }
        .ga_toggle {
          width: 36px;
          height: 20px;
          border-radius: 10px;
          background: var(--ga-bg2);
          border: 1px solid var(--ga-border);
          cursor: pointer;
          position: relative;
          transition: background .2s;
          flex-shrink: 0;
        }
        .ga_toggle.ga_on { background: #7a5510; border-color: var(--ga-gold); }
        .ga_toggle::after {
          content: '';
          position: absolute;
          width: 14px;
          height: 14px;
          border-radius: 50%;
          background: var(--ga-gold);
          top: 2px;
          left: 2px;
          transition: left .2s;
        }
        .ga_toggle.ga_on::after { left: 18px; }

        /* ─ Toast ─ */
        #ga_toasts {
          position: fixed;
          top: 18px;
          right: 18px;
          z-index: 999999;
          display: flex;
          flex-direction: column;
          gap: 8px;
          pointer-events: none;
          max-width: 300px;
        }
        .ga_toast {
          background: linear-gradient(135deg, var(--ga-bg3), var(--ga-bg));
          border: 1px solid #8b6914;
          border-radius: 8px;
          padding: 10px 12px;
          display: flex;
          align-items: center;
          gap: 10px;
          box-shadow: 0 4px 18px rgba(0,0,0,.75);
          pointer-events: auto;
          font-family: "Trebuchet MS", Tahoma, sans-serif;
          color: var(--ga-text);
          opacity: 0;
          transform: translateX(16px);
          transition: opacity .28s, transform .28s;
        }
        .ga_toast.ga_show { opacity: 1; transform: translateX(0); }
        .ga_toast_icon { font-size: 22px; flex-shrink: 0; }
        .ga_toast_body { flex: 1; }
        .ga_toast_title { font-size: 10px; color: var(--ga-muted); text-transform: uppercase; letter-spacing: .5px; }
        .ga_toast_msg   { font-size: 13px; font-weight: 700; color: var(--ga-gold-lt); }
        .ga_toast_x {
          background: none; border: none; color: var(--ga-muted);
          cursor: pointer; font-size: 17px; line-height: 1; padding: 0;
        }
        .ga_toast_x:hover { color: var(--ga-red); }
        .ga_toast_renew {
          background: none;
          border: 1px solid var(--ga-gold);
          color: var(--ga-gold);
          cursor: pointer;
          font-size: 14px;
          line-height: 1;
          padding: 2px 4px;
          border-radius: 3px;
          flex-shrink: 0;
          transition: background .15s, transform .2s;
        }
        .ga_toast_renew:hover { background: rgba(200,169,110,.2); transform: rotate(180deg); }

        /* ─ Volume slider ─ */
        .ga_slider {
          width: 80px;
          accent-color: var(--ga-gold);
          cursor: pointer;
          vertical-align: middle;
        }

        /* ─ Time input (MM:SS) ─ */
        .ga_time_in {
          width: 28px;
          background: var(--ga-bg2);
          border: 1px solid var(--ga-border);
          color: var(--ga-text);
          border-radius: 3px;
          padding: 2px 3px;
          font-size: 11px;
          text-align: center;
          font-family: monospace;
        }
        .ga_time_in:focus { outline: 1px solid var(--ga-gold); }

        /* ─ Custom alert form ─ */
        .ga_input {
          width: 100%;
          box-sizing: border-box;
          background: var(--ga-bg2);
          border: 1px solid var(--ga-border);
          color: var(--ga-text);
          border-radius: 4px;
          padding: 5px 8px;
          font-size: 11px;
          font-family: inherit;
          margin-bottom: 6px;
        }
        .ga_input:focus { outline: 1px solid var(--ga-gold); }
        .ga_input::placeholder { color: var(--ga-muted); }
        .ga_custom_wrap {
          border-top: 1px solid var(--ga-border);
          padding: 8px 6px 4px;
          background: rgba(0,0,0,.15);
        }
        .ga_custom_title {
          font-size: 10px;
          color: var(--ga-gold);
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: .5px;
          margin-bottom: 6px;
        }
        .ga_radio_row {
          display: flex;
          gap: 12px;
          margin-bottom: 6px;
          font-size: 11px;
          color: var(--ga-muted);
        }
        .ga_radio_row label { display:flex; align-items:center; gap:4px; cursor:pointer; }
        .ga_form_row {
          display: flex;
          align-items: center;
          gap: 4px;
          margin-bottom: 6px;
          font-size: 11px;
          color: var(--ga-muted);
        }
        .ga_form_actions { display: flex; gap: 6px; margin-top: 4px; }
        .ga_btn_add {
          flex: 1;
          background: linear-gradient(180deg,#7a5510,#5a3d12);
          border: 1px solid var(--ga-gold);
          color: var(--ga-gold-lt);
          border-radius: 4px;
          padding: 4px 8px;
          font-size: 11px;
          cursor: pointer;
          font-family: inherit;
          font-weight: 700;
        }
        .ga_btn_add:hover { background: #8b6914; }
        .ga_btn_cancel {
          background: none;
          border: 1px solid var(--ga-border);
          color: var(--ga-muted);
          border-radius: 4px;
          padding: 4px 8px;
          font-size: 11px;
          cursor: pointer;
          font-family: inherit;
        }
      `;
      document.head.appendChild(s);
    },

    // ─── FAB ──────────────────────────────────────────────────────
    buildFAB() {
      if (document.getElementById('ga_fab')) return;
      const fab = document.createElement('div');
      fab.id    = 'ga_fab';
      fab.title = 'GrepoAlerts';
      fab.innerHTML = `🔔<span id="ga_fab_badge"></span>`;
      fab.onclick = () => {
        GA.notifications._unlockAudio();
        this.togglePanel();
      };
      this._fab = fab;

      // Botón de silenciar — elemento separado, flotante debajo de la campana
      const mute = document.createElement('div');
      mute.id = 'ga_fab_mute';
      mute.className = 'ga_fab_mute';
      mute.title = 'Silenciar alarma';
      mute.textContent = '🔇';
      mute.onclick = () => {
        GA.notifications.stopSound();
        this.showMuteIndicator(false);
      };
      this._muteBtn = mute;
      this._dockFAB();
    },

    // Ubica el FAB como último ícono dentro de #icons_container_left.
    // Si el contenedor del juego aún no existe, lo deja flotante (fallback)
    // y observa el DOM hasta que aparezca para re-ubicarlo. Patrón observer,
    // se autodesconecta tras el primer docking exitoso.
    _dockFAB() {
      const fab = this._fab;
      if (!fab) return;
      const host = document.getElementById('icons_container_left');
      if (host) {
        if (fab.parentNode !== host) host.appendChild(fab);
        fab.classList.add('ga_fab_docked');
        this._fabObserver?.disconnect();
        this._fabObserver = null;
        return;
      }
      if (!fab.parentNode) {
        fab.classList.remove('ga_fab_docked');
        document.body.appendChild(fab);
      }
      if (!this._fabObserver) {
        this._fabObserver = new MutationObserver(() => this._dockFAB());
        this._fabObserver.observe(document.body, { childList: true, subtree: true });
      }
    },

    /** Muestra/oculta el botón de silenciar (flotante) */
    showMuteIndicator(show) {
      const mute = this._muteBtn;
      if (!mute) return;
      if (show) {
        if (!mute.parentNode) document.body.appendChild(mute);
        mute.classList.add('ga_visible');
      } else {
        mute.classList.remove('ga_visible');
        if (mute.parentNode) mute.parentNode.removeChild(mute);
      }
    },

    updateBadge() {
      const badge = document.getElementById('ga_fab_badge');
      if (!badge) return;
      const n = GA.storage.getAlerts().filter(a => a.status === 'pending').length;
      badge.textContent = n > 9 ? '9+' : n;
      badge.classList.toggle('ga_visible', n > 0);
    },

    // ─── Panel ────────────────────────────────────────────────────
    buildPanel() {
      if (document.getElementById('ga_panel')) return;
      const p = document.createElement('div');
      p.id = 'ga_panel';
      p.innerHTML = `
        <div class="ga_ph">
          <span class="ga_ph_title">🔔 GrepoAlerts <span style="font-weight:400;font-size:10px;opacity:.6">v${GA.VERSION_LABEL}</span></span>
          <div class="ga_ph_actions">
            <button class="ga_ph_btn ga_ph_close" id="ga_close" title="Cerrar" aria-label="Cerrar">✕</button>
          </div>
        </div>
        <div class="ga_tabs">
          <div class="ga_tab ga_on" data-tab="active">Activas</div>
          <div class="ga_tab" data-tab="history">Historial</div>
          <div class="ga_tab" data-tab="settings">Config</div>
        </div>
        <div class="ga_content" id="ga_c_active"></div>
        <div id="ga_c_custom" style="display:none"></div>
        <div class="ga_content" id="ga_c_history" style="display:none"></div>
        <div class="ga_content" id="ga_c_settings" style="display:none"></div>
      `;

      p.querySelector('#ga_close').onclick = () => this.closePanel();
      p.addEventListener('mousedown', (e) => this._onDragStart(e));

      p.querySelectorAll('.ga_tab').forEach(tab => {
        tab.onclick = () => this._switchTab(tab.dataset.tab);
      });

      document.body.appendChild(p);
      this._buildSettings();
    },

    togglePanel() {
      this._panelOpen = !this._panelOpen;
      const p = document.getElementById('ga_panel');
      if (!p) return;
      p.classList.toggle('ga_open', this._panelOpen);
      if (this._panelOpen) {
        this._positionPanel(p);
        this._render();
        this._refreshTick = setInterval(() => this._renderList('active'), 1000);
      } else {
        clearInterval(this._refreshTick);
      }
    },

    // Posiciona el panel al abrir.
    // - FAB docked: ancla ARRIBA, a la DERECHA de la fila de íconos
    //   (#icons_container_left), y se despliega hacia abajo. Clamp de altura
    //   para que el fondo de la ventana nunca quede fuera del viewport.
    // - FAB flotante (fallback): posición original abajo-izquierda.
    _positionPanel(p) {
      const saved = this._savedPos();
      if (saved) {
        const at = this._placePanel(p, saved);
        p.style.maxHeight = (window.innerHeight - at.top - 12) + 'px';
        return;
      }
      const fab = this._fab;
      if (!fab || !fab.classList.contains('ga_fab_docked')) {
        p.style.top = '';
        p.style.left = '14px';
        p.style.bottom = '132px';
        p.style.maxHeight = '';
        return;
      }
      const host = document.getElementById('icons_container_left') || fab;
      const r    = host.getBoundingClientRect();
      const gap  = 8;
      const W    = 320;
      let left = r.right + gap;   // a la derecha de la fila de íconos
      let top  = r.top;           // alineado con la parte superior de la fila
      if (left + W > window.innerWidth - 8) left = window.innerWidth - W - 8;
      if (left < 8) left = 8;
      if (top  < 8) top  = 8;
      p.style.bottom    = 'auto';
      p.style.top       = top + 'px';
      p.style.left      = left + 'px';
      p.style.maxHeight = (window.innerHeight - top - 12) + 'px';
    },

    POS_KEY: 'grepo_alerts_panel_pos',

    // Posición guardada por el usuario, o null si no hay o está ilegible.
    _savedPos() {
      try {
        const pos = JSON.parse(localStorage.getItem(this.POS_KEY) || 'null');
        return pos && Number.isFinite(pos.left) && Number.isFinite(pos.top) ? pos : null;
      } catch (e) { return null; }
    },

    // Coloca el panel en {left, top} sin dejar que la cabecera salga de la pantalla.
    _placePanel(p, pos) {
      const left = Math.max(0, Math.min(pos.left, window.innerWidth - 80));
      const top  = Math.max(0, Math.min(pos.top,  window.innerHeight - 40));
      p.style.left   = left + 'px';
      p.style.top    = top + 'px';
      p.style.bottom = 'auto';
      return { left, top };
    },

    // Arrastre desde la cabecera (no desde el botón ✕). La posición se recuerda entre sesiones.
    _onDragStart(e) {
      if (e.button !== 0 || !e.target.closest('.ga_ph') || e.target.closest('.ga_ph_btn')) return;
      const p = document.getElementById('ga_panel');
      if (!p) return;
      e.preventDefault();
      const box = p.getBoundingClientRect();
      const dx = e.clientX - box.left;
      const dy = e.clientY - box.top;
      let last = null;
      const move = (ev) => {
        last = this._placePanel(p, { left: ev.clientX - dx, top: ev.clientY - dy });
        p.style.maxHeight = (window.innerHeight - last.top - 12) + 'px';
      };
      const stop = () => {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', stop);
        if (!last) return;
        try { localStorage.setItem(this.POS_KEY, JSON.stringify(last)); } catch (err) { /* sin espacio: no se recuerda */ }
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', stop);
    },

    // Cierra el panel explícitamente (botón ✕), sin importar el estado del toggle.
    closePanel() {
      this._panelOpen = false;
      const p = document.getElementById('ga_panel');
      if (p) p.classList.remove('ga_open');
      clearInterval(this._refreshTick);
    },

    _switchTab(tab) {
      this._activeTab = tab;
      document.querySelectorAll('#ga_panel .ga_tab').forEach(t =>
        t.classList.toggle('ga_on', t.dataset.tab === tab)
      );
      ['active', 'history', 'settings'].forEach(t => {
        const el = document.getElementById(`ga_c_${t}`);
        if (el) el.style.display = t === tab ? 'block' : 'none';
      });
      if (tab !== 'settings') this._renderList(tab);
    },

    _render() {
      this._renderList(this._activeTab === 'settings' ? 'active' : this._activeTab);
      this.updateBadge();
    },

    /** Borra del almacenamiento todas las alertas ya notificadas (las pendientes no se tocan) */
    _clearHistory() {
      GA.storage.getAlerts()
        .filter(a => a.status === 'notified')
        .forEach(a => GA.storage.removeAlert(a.id));
      this._render();
    },

    _renderList(tab) {
      const el = document.getElementById(`ga_c_${tab}`);
      if (!el || el.style.display === 'none') return;

      const all = GA.storage.getAlerts();
      const list = tab === 'active'
        ? all.filter(a => a.status === 'pending').sort((a, b) => a.tsMs - b.tsMs)
        : all.filter(a => a.status === 'notified').sort((a, b) => b.tsMs - a.tsMs).slice(0, 40);

      if (!list.length) {
        const hint = tab === 'active'
          ? 'Hacé click en el 🔔 junto<br>a cualquier movimiento del juego.'
          : 'Las alertas completadas<br>aparecen aquí.';
        el.innerHTML = `<div class="ga_empty">No hay alertas.<div class="ga_empty_hint">${hint}</div></div>`;
        if (tab === 'active') {
          const addBtn = document.createElement('div');
          addBtn.style.cssText = 'text-align:center;padding:6px 0';
          addBtn.innerHTML = `<button class="ga_ph_btn" id="ga_open_custom" style="font-size:11px">＋ Alerta personalizada</button>`;
          el.appendChild(addBtn);
          el.querySelector('#ga_open_custom').onclick = () => this._toggleCustomForm();
        }
        return;
      }

      const historyBar = tab === 'history'
        ? `<div style="text-align:right;padding:6px 0"><button class="ga_ph_btn" id="ga_clear" style="font-size:11px">Limpiar historial</button></div>`
        : '';

      el.innerHTML = historyBar + list.map(a => {
        const remaining = a.tsMs - Date.now();
        const cd  = a.status === 'pending'
          ? GA.utils.formatRelative(a.tsMs)
          : `✓ ${GA.utils.formatTime(a.tsMs)}`;
        const urgent = a.status === 'pending' && remaining > 0 && remaining < 60_000;

        const meta = a.status === 'pending'
          ? `Llega: ${GA.utils.formatTime(a.tsMs)}`
          : `Llegó: ${GA.utils.formatTime(a.tsMs)}`;

        return `
          <div class="ga_row ${a.status === 'notified' ? 'ga_done' : ''}">
            <span class="ga_row_icon">${GA.utils.esc(a.icon)}</span>
            <div class="ga_row_info">
              <div class="ga_row_label" title="${GA.utils.esc(a.label)}">${GA.utils.esc(a.label)}</div>
              <div class="ga_row_meta">${meta}</div>
            </div>
            <span class="ga_row_cd ${urgent ? 'ga_urgent' : ''}">${cd}</span>
            <button class="ga_row_del" data-id="${GA.utils.esc(a.id)}" title="Eliminar">×</button>
          </div>
        `;
      }).join('');

      el.querySelectorAll('.ga_row_del').forEach(btn => {
        btn.onclick = e => {
          e.stopPropagation();
          GA.tracker.untrack(btn.dataset.id);
          this._render();
          this.updateBadge();
        };
      });

      const clearBtn = el.querySelector('#ga_clear');
      if (clearBtn) clearBtn.onclick = () => this._clearHistory();

      if (tab === 'active') {
        const addBtn = document.createElement('div');
        addBtn.style.cssText = 'text-align:center;padding:6px 0';
        addBtn.innerHTML = `<button class="ga_ph_btn" id="ga_open_custom" style="font-size:11px">＋ Alerta personalizada</button>`;
        el.appendChild(addBtn);
        el.querySelector('#ga_open_custom').onclick = () => this._toggleCustomForm();
      }
    },

    _buildSettings() {
      const el = document.getElementById('ga_c_settings');
      if (!el) return;
      const s = GA.storage.getSettings();
      const toggles = [
        { key: 'soundEnabled',    label: '🔊 Sonido'                    },
        { key: 'visualEnabled',   label: '📋 Notificación visual'        },
        { key: 'browserEnabled',  label: '💬 Notificación del navegador' },
        { key: 'autoplayEnabled', label: '▶️ Autoplay (sin click previo)' },
        { key: 'attackAlarmEnabled', label: '⚔️ Alarma de ataque entrante' },
      ];

      el.innerHTML = toggles.map(r => `
        <div class="ga_srow">
          <span>${r.label}</span>
          <div class="ga_toggle ${s[r.key] ? 'ga_on' : ''}" data-key="${r.key}"></div>
        </div>
      `).join('') + `
        <div class="ga_srow">
          <span>⏰ Avisar antes (MM:SS)</span>
          <div style="display:flex;align-items:center;gap:3px">
            <input type="number" class="ga_time_in" min="0" max="59" id="ga_early_mm"
                   value="${String(Math.floor((s.earlyMs||0)/60000)).padStart(2,'0')}">
            <span style="color:var(--ga-muted);font-weight:700">:</span>
            <input type="number" class="ga_time_in" min="0" max="59" id="ga_early_ss"
                   value="${String(Math.floor(((s.earlyMs||0)%60000)/1000)).padStart(2,'0')}">
          </div>
        </div>
        <div class="ga_srow">
          <span>🎚️ Volumen</span>
          <input type="range" class="ga_slider" min="0" max="1" step="0.1"
                 value="${s.volume ?? 0.6}" id="ga_vol_slider">
        </div>
        ${GA.TELEMETRY_URL ? `
        <div class="ga_srow">
          <span>📊 Enviar estadísticas anónimas</span>
          <div class="ga_toggle ${GA.telemetry.isEnabled() && (!GA.telemetry.consentNeeded() || GA.telemetry.consentAccepted()) ? 'ga_on' : ''}" id="ga_tel_toggle"></div>
        </div>
        <div style="font-size:10px;color:var(--ga-muted);margin:2px 0 6px">
          <a href="${GA.POLICY_URL}" target="_blank" rel="noopener noreferrer" style="color:var(--ga-gold)">Políticas</a>
          · Código de instalación: <span style="user-select:all">${GA.telemetry._read().installId ?? 'se crea al primer envío'}</span>
          ${GA.telemetry.consentNeeded() ? ' · <a href="#" id="ga_tel_reopen" style="color:var(--ga-gold)">Ver aviso</a>' : ''}
        </div>` : ''}
        <div style="text-align:center;margin-top:12px;font-size:10px;color:var(--ga-border)">
          GrepoAlerts v${GA.VERSION_LABEL}<br>
          Solo monitoreo — sin automatización de acciones
        </div>
      `;

      el.querySelectorAll('.ga_toggle').forEach(t => {
        t.onclick = () => {
          t.classList.toggle('ga_on');
          const val = t.classList.contains('ga_on');
          GA.storage.saveSettings({ [t.dataset.key]: val });
          if (t.dataset.key === 'browserEnabled' && val)
            GA.notifications.requestBrowserPermission();
          if (t.dataset.key === 'autoplayEnabled' && val)
            GA.notifications._unlockAudio();
        };
      });

      // Las estadísticas tienen su propio almacén (sin world/player), por eso no pasan por saveSettings
      el.querySelector('#ga_tel_toggle')?.addEventListener('click', e => {
        const t = e.currentTarget;
        const turnOn = !t.classList.contains('ga_on');
        // En Europa no se activa sin haber aceptado: se muestra la ventana
        if (turnOn && GA.telemetry.consentNeeded() && !GA.telemetry.consentAccepted()) {
          GA.telemetry.showConsentWindow();
          return;
        }
        t.classList.toggle('ga_on', turnOn);
        GA.telemetry.setEnabled(turnOn);
        if (turnOn) GA.telemetry.maybeSend();
      });
      el.querySelector('#ga_tel_reopen')?.addEventListener('click', e => {
        e.preventDefault();
        GA.telemetry.showConsentWindow();
      });

      el.querySelector('#ga_vol_slider')?.addEventListener('input', e => {
        GA.storage.saveSettings({ volume: parseFloat(e.target.value) });
      });

      const saveEarly = () => {
        const mm = parseInt(el.querySelector('#ga_early_mm')?.value || 0);
        const ss = parseInt(el.querySelector('#ga_early_ss')?.value || 0);
        GA.storage.saveSettings({ earlyMs: (mm * 60 + ss) * 1000 });
      };
      el.querySelector('#ga_early_mm')?.addEventListener('change', saveEarly);
      el.querySelector('#ga_early_ss')?.addEventListener('change', saveEarly);
    },

    // ─── Toast container ─────────────────────────────────────────
    buildToastContainer() {
      if (!document.getElementById('ga_toasts')) {
        const c = document.createElement('div');
        c.id = 'ga_toasts';
        document.body.appendChild(c);
      }
    },

    // ─── Bell injection ──────────────────────────────────────────

    /**
     * Selectores de filas candidatas. Grepolis usa .trow1/.trow2 en tablas
     * y clases más específicas en ventanas de comandos.
     * El fallback es cualquier <tr> o <li> que contenga un timer.
     */
    CANDIDATE_SELECTORS: [
      'tr.trow1', 'tr.trow2',
      '.command_list_entry',
      '.movement_slot',
      '.command_row',
      '.js-command-item',
      '.building_order',
      '.order_item',
      '.unit_order',
      '.troop_slot',
      'div.item[data-id]',
      // Lista de movimientos de la barra: cada fila es div#movement_<id> con data-timestamp
      '#toolbar_activity_commands_list [id^="movement_"]',
    ].join(','),

    TIMER_SELECTOR: [
      '[data-end-at]',
      '[data-time-until]',
      '[data-countdown]',
      '.timer_watch',
      '.countdown',
      '.eta',
      '.slot_action_small_container',
      '.time',
    ].join(','),

    scanAndInject() {
      // Filas explícitas
      document.querySelectorAll(this.CANDIDATE_SELECTORS).forEach(row => {
        if (row.querySelector(this.TIMER_SELECTOR)) this._addBell(row);
      });

      // Fallback: cualquier <tr>/<li> con timer que no fue cubierto
      document.querySelectorAll(`tr, li`).forEach(row => {
        if (row.querySelector(this.TIMER_SELECTOR)) this._addBell(row);
      });

      // Reubicar las campanas de la lista de movimientos (la hora cambia de ancho o la lista se abre)
      document.querySelectorAll('.ga_bell_mov').forEach(bell => {
        const timeEl = bell.parentNode?.querySelector('.time');
        if (timeEl) this._placeMovBell(bell, timeEl);
      });
    },

    /**
     * Coloca la campana de una fila de movimientos a la derecha del texto de la hora.
     * Mide el texto (no el bloque, que ocupa todo el ancho). Si la lista está oculta no hay medidas:
     * la campana queda invisible y se reintenta en el siguiente escaneo.
     */
    _placeMovBell(bell, timeEl) {
      const wrap = bell.parentNode;
      if (!wrap || !timeEl.isConnected) return;
      const range = document.createRange();
      range.selectNodeContents(timeEl);
      const t = range.getBoundingClientRect();
      const w = wrap.getBoundingClientRect();
      if (!t.width || !w.width) return;
      bell.style.left = `${Math.round(t.right - w.left + 4)}px`;
      bell.style.top  = `${Math.round(t.top - w.top + (t.height - bell.offsetHeight) / 2)}px`;
      bell.style.visibility = 'visible';
    },

    _addBell(row) {
      // Evitar re-procesar y evitar insertar en rows que ya tienen campana
      if (this._injected.has(row)) return;
      if (row.querySelector('.ga_bell')) return;
      this._injected.add(row);

      const bell = document.createElement('span');
      bell.className = 'ga_bell';
      bell.title = 'Registrar alerta (GrepoAlerts)';
      bell.innerHTML = '🔔';

      bell.onclick = e => {
        e.stopPropagation();
        e.preventDefault();
        this._onBellClick(bell, row);
      };

      // Lista de movimientos (ataque, defensa, espionaje…): .time y .town_link son bloques apilados.
      // Insertar la campana entre ambos empuja el nombre de la ciudad, así que va superpuesta junto a la hora.
      const movTime = row.matches('[id^="movement_"]') ? row.querySelector('.details_wrapper .time') : null;
      if (movTime?.parentNode) {
        const wrap = movTime.parentNode;
        if (getComputedStyle(wrap).position === 'static') wrap.style.position = 'relative';
        bell.classList.add('ga_bell_mov');
        wrap.appendChild(bell);
        this._placeMovBell(bell, movTime);
        return;
      }

      // Insertar después del primer timer encontrado, o al final de la fila
      const timer = row.querySelector(this.TIMER_SELECTOR);
      if (timer?.parentNode) {
        timer.parentNode.insertBefore(bell, timer.nextSibling);
      } else {
        row.appendChild(bell);
      }
    },

    _onBellClick(bell, row) {
      let alert = null;

      // Lista de movimientos: la fila ya trae hora (data-timestamp) e id (movement_<id>)
      const movRow = row.closest('[id^="movement_"]');
      if (movRow) alert = GA.parser.fromMovementRow(movRow);

      // Visor de órdenes (Resumen → Órdenes): filas li#command_<id> sin data-id
      const cmdRow = row.closest('.js-command-row[id^="command_"]');
      if (!alert && cmdRow) alert = GA.parser.fromCommandRow(cmdRow);

      // Intentar encontrar el model ID en el DOM (el juego usa data-id en rows)
      const modelId = row.dataset.id
        ?? row.dataset.commandId
        ?? row.closest('[data-id]')?.dataset.id;

      if (!alert && modelId) {
        // Buscar en cada colección de comandos con su source real
        const cmdSources = [
          ['Attack',  GA.game.getAttacks()],
          ['Support', GA.game.getSupports()],
          ['Trade',   GA.game.getTrades()],
        ];
        for (const [src, models] of cmdSources) {
          const m = models.find(m => String(m.id) === modelId);
          if (m) { alert = GA.parser.fromCommand(m, src); break; }
        }

        if (!alert) {
          const mov = GA.game.getMovements().find(m => String(m.id) === modelId);
          if (mov) alert = GA.parser.fromMovement(mov);
        }

        // Buscar en Buildings
        if (!alert) {
          const bld = GA.game.getBuildingOrders().find(m => String(m.id) === modelId);
          if (bld) alert = GA.parser.fromBuildingOrder(bld);
        }

        // Buscar en Units
        if (!alert) {
          const unit = GA.game.getUnitOrders().find(m => String(m.id) === modelId);
          if (unit) alert = GA.parser.fromUnitOrder(unit);
        }
      }

      // Lista de comercio de la barra: id estable por trade (el fallback genérico usa un id aleatorio)
      if (!alert) alert = GA.parser.fromTradeRow(row);

      // Fallback: parsear desde DOM
      if (!alert) alert = GA.parser.fromRow(row);

      if (!alert) {
        this._bellTip(bell, '❌ No se pudo leer el timer', 'error');
        return;
      }

      // El mismo movimiento visto desde la otra vista (normal o premium) ya está registrado
      const tracked = GA.storage.findEquivalent(alert) ? false : GA.tracker.track(alert);
      if (!tracked) {
        this._bellTip(bell, '✓ Ya registrado', 'info');
        return;
      }
      GA.telemetry.count('bell_used');

      bell.classList.add('ga_tracked', 'ga_ringing');
      setTimeout(() => bell.classList.remove('ga_ringing'), 400);
      this._bellTip(bell, `✓ ${GA.utils.formatRelative(alert.tsMs)}`, 'ok');
    },

    _toggleCustomForm() {
      const wrap = document.getElementById('ga_c_custom');
      if (!wrap) return;
      const visible = wrap.style.display !== 'none';
      if (visible) { wrap.style.display = 'none'; return; }

      wrap.style.display = 'block';
      wrap.innerHTML = `
        <div class="ga_custom_wrap">
          <div class="ga_custom_title">Nueva alerta personalizada</div>
          <input type="text" class="ga_input" id="ga_ct" placeholder="Texto de la notificación" maxlength="80">
          <div class="ga_radio_row">
            <label><input type="radio" name="ga_ctype" value="countdown" checked> Cuenta regresiva</label>
            <label><input type="radio" name="ga_ctype" value="exact"> Hora exacta</label>
          </div>
          <div class="ga_form_row" id="ga_row_cd">
            HH <input type="number" class="ga_time_in" id="ga_c_chh" min="0" max="99" value="00">
            : MM <input type="number" class="ga_time_in" id="ga_c_cmm" min="0" max="59" value="00">
            : SS <input type="number" class="ga_time_in" id="ga_c_css" min="0" max="59" value="00">
          </div>
          <div class="ga_form_row" id="ga_row_exact" style="display:none">
            HH <input type="number" class="ga_time_in" id="ga_c_hh" min="0" max="23" value="00">
            : MM <input type="number" class="ga_time_in" id="ga_c_mm" min="0" max="59" value="00">
            : SS <input type="number" class="ga_time_in" id="ga_c_ss" min="0" max="59" value="00">
          </div>
          <div class="ga_form_actions">
            <button class="ga_btn_add" id="ga_ct_add">Agregar</button>
            <button class="ga_btn_cancel" id="ga_ct_cancel">Cancelar</button>
          </div>
        </div>
      `;

      wrap.querySelectorAll('input[name="ga_ctype"]').forEach(r => {
        r.onchange = () => {
          const isExact = wrap.querySelector('input[name="ga_ctype"]:checked').value === 'exact';
          wrap.querySelector('#ga_row_exact').style.display = isExact ? 'flex' : 'none';
          wrap.querySelector('#ga_row_cd').style.display    = isExact ? 'none' : 'flex';
        };
      });

      wrap.querySelector('#ga_ct_cancel').onclick = () => { wrap.style.display = 'none'; };
      wrap.querySelector('#ga_ct_add').onclick    = () => this._addCustomAlert(wrap);
    },

    _addCustomAlert(wrap) {
      const label = wrap.querySelector('#ga_ct')?.value?.trim();
      if (!label) { wrap.querySelector('#ga_ct').focus(); return; }

      const type  = wrap.querySelector('input[name="ga_ctype"]:checked').value;
      let tsMs;

      if (type === 'exact') {
        const hh = parseInt(wrap.querySelector('#ga_c_hh').value || 0);
        const mm = parseInt(wrap.querySelector('#ga_c_mm').value || 0);
        const ss = parseInt(wrap.querySelector('#ga_c_ss').value || 0);
        tsMs = GA.utils.gameWallTimeToMs(
          hh, mm, ss, Date.now(), (win.uw || win).Game?.player_timezone);
      } else {
        const hh = parseInt(wrap.querySelector('#ga_c_chh').value || 0);
        const mm = parseInt(wrap.querySelector('#ga_c_cmm').value || 0);
        const ss = parseInt(wrap.querySelector('#ga_c_css').value || 0);
        tsMs = Date.now() + (hh * 3600 + mm * 60 + ss) * 1000;
      }

      if (!tsMs || tsMs <= Date.now()) {
        wrap.querySelector('#ga_ct').style.outline = '1px solid var(--ga-red)';
        return;
      }

      const alert = {
        id:        `custom_${GA.utils.uid()}`,
        type:      'custom',
        icon:      '📝',
        label,
        tsMs,
        status:    'pending',
        trackedAt: Date.now(),
        source:    'custom',
      };

      if (GA.tracker.track(alert)) GA.telemetry.count('custom_alert_created');
      wrap.style.display = 'none';
      this._render();
    },

    _bellTip(bell, msg, type) {
      // Eliminar tooltip previo si existe
      bell.querySelector('.ga_bell_tip')?.remove();
      const tip = document.createElement('span');
      tip.className = 'ga_bell_tip';
      tip.textContent = msg;
      if (type === 'error') tip.style.background = 'var(--ga-red)';
      if (type === 'info')  tip.style.background = 'var(--ga-border)';
      bell.appendChild(tip);
      setTimeout(() => tip.remove(), 2600);
    },

    // ─── MutationObserver ─────────────────────────────────────────
    // Patrón NaKamize: observar indicadores de actividad en la toolbar
    // (NO #main_area — los movimientos no aparecen ahí hasta que el usuario abre la ventana)
    startObserver() {
      // Los 3 indicadores confirmados en consola: attack_indicator, trades, commands
      const toolbarSelectors = [
        '.activity.attack_indicator',
        '.activity.trades',
        '.activity.commands',
      ];

      let watched = 0;
      toolbarSelectors.forEach(selector => {
        const el = document.querySelector(`#ui_box .tb_activities ${selector}`);
        if (!el) return;

        new MutationObserver(() => {
          const active = el.classList.contains('active');
          log(`Toolbar indicator changed [${selector}] active:${active}`);
          // Re-hookear por si hay nuevas colecciones cargadas
          GA.game.hookCollections();
          this.scanAndInject();
        }).observe(el, { attributes: true, attributeFilter: ['class'], childList: true, subtree: true });

        watched++;
        log(`Watching toolbar indicator: ${selector}`);
      });

      // Observer para el dropdown de trades — observa body porque el elemento
      // puede no existir al init (se crea lazily por el juego)
      new MutationObserver(mutations => {
        for (const m of mutations) {
          if ((m.target.id === 'toolbar_activity_trades_list'
               || m.target.id === 'toolbar_activity_commands_list')
              && m.target.style.display !== 'none') {
            log('Dropdown visible — scanAndInject:', m.target.id);
            this.scanAndInject();
            break;
          }
        }
      }).observe(document.body, { attributes: true, attributeFilter: ['style'], subtree: true });

      // La lista de movimientos se re-renderiza: reinyectar campanas en las filas nuevas.
      // Debounce porque el propio scan inserta nodos y dispara este observer.
      const cmdList = document.getElementById('toolbar_activity_commands_list');
      if (cmdList) {
        let t = null;
        new MutationObserver(() => {
          clearTimeout(t);
          t = setTimeout(() => this.scanAndInject(), 150);
        }).observe(cmdList, { childList: true, subtree: true });
      }

      // Ventana Resumen → Órdenes (visor premium): el juego la crea aparte de la barra, así que ningún
      // observador de arriba se entera al abrirla ni al refrescarla. Se reacciona solo cuando aparecen
      // filas de órdenes, para no escanear en cada tick del juego. La campana no es una fila: no hay bucle.
      let tw = null;
      const isCmdNode = n => n.nodeType === 1
        && (n.matches?.('.js-command-row, #command_overview') || !!n.querySelector?.('.js-command-row'));
      new MutationObserver(mutations => {
        if (!mutations.some(m => [...m.addedNodes].some(isCmdNode))) return;
        clearTimeout(tw);
        tw = setTimeout(() => this.scanAndInject(), 150);
      }).observe(document.body, { childList: true, subtree: true });

      // Fallback: si la toolbar aún no está en el DOM, observar #main_area
      if (watched === 0) {
        const target = document.getElementById('main_area') ?? document.body;
        new MutationObserver(() => this.scanAndInject())
          .observe(target, { childList: true, subtree: true });
        log('Fallback observer on #' + (target.id || 'body'));
      }
    },

    // ─── Init ─────────────────────────────────────────────────────
    init() {
      this.injectStyles();
      this.buildToastContainer();
      this.buildFAB();
      this.buildPanel();
      this.startObserver();
      this.scanAndInject();   // primera pasada
      log('UI ready');
    }
  };

  // ════════════════════════════════════════════════════════════════
  // BOOTSTRAP
  // Espera a que el game namespace (uw.MM) esté disponible
  // ════════════════════════════════════════════════════════════════
  function init() {
    log(`GrepoAlerts v${GA.VERSION_LABEL} — Initializing`);

    // Registrar listeners del EventBus
    GA.events.on('model:added',    data => GA.tracker.onModelAdded(data));
    GA.events.on('model:removed',  data => GA.tracker.onModelRemoved(data));
    GA.events.on('alert:notified', ()   => { GA.ui.updateBadge(); GA.ui._render?.(); GA.telemetry.count('alert_notified'); });
    GA.events.on('alert:added',    ()   => GA.ui.updateBadge());

    // Restaurar alertas pendientes del storage (page reload recovery)
    GA.tracker.restore();

    // Hookear Backbone collections si están disponibles
    GA.game.hookCollections();

    // Inicializar interfaz
    GA.ui.init();

    // El audio se desbloquea con el primer gesto, para que la alarma suene tras recargar
    GA.notifications.armAudioUnlock();

    // Alarma de ataque entrante (contador del indicador de la barra)
    GA.attackAlarm.start();

    // Estadísticas anónimas: ventana de aceptación (solo Europa) o envío diario
    GA.telemetry.start();

    log('Ready ✓');
  }

  function waitForGame() {
    let attempts = 0;
    (function check() {
      const uw = (typeof unsafeWindow !== 'undefined' ? unsafeWindow : window);

      // Grepolis expone MM directamente en window (sin wrapper uw.*).
      // En TamperMonkey, unsafeWindow === window, así que ambos caminos son equivalentes.
      // API real verificada en consola: MM.getOnlyCollectionByName (no getCollectionType)
      const hasMM   = !!(uw.MM?.getOnlyCollectionByName || uw.uw?.MM?.getOnlyCollectionByName);
      const hasGame = !!(uw.Game?.player_id              || uw.uw?.Game?.player_id);

      if (hasMM || (hasGame && attempts > 4)) {
        if (!hasMM) {
          warn('MM.getOnlyCollectionByName not available — running in DOM-only mode');
        }
        init();
      } else if (attempts++ < GA.MAX_RETRIES) {
        setTimeout(check, GA.POLL_INTERVAL);
      } else {
        warn('Game namespace not found — running in DOM-only mode');
        init();
      }
    })();
  }

  waitForGame();

})(typeof unsafeWindow !== 'undefined' ? unsafeWindow : window);
