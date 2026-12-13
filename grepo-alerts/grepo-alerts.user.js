// ==UserScript==
// @name         GrepoAlerts (Beta) — Alertas para Grepolis
// @namespace    grepo-alerts-beta
// @version      0.3.4l
// @description  Alertas de movimientos, construcciones y eventos personalizados. Sin automatización.
// @author       KratosDES
// @license      GPL-3.0-or-later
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
  GA.VERSION        = '0.3.4l';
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

    /**
     * Hero alerts show the game's own portrait: its stylesheet maps these classes to the sprite,
     * so it survives the sprite file being renamed on game updates.
     */
    alertIconHtml(alert) {
      const heroId = alert.type === 'hero' && /^hero_([\w-]+)$/.exec(alert.heroTravel ?? '')?.[1];
      return heroId ? `<div class="hero_icon hero25x25 ${heroId}"></div>` : this.esc(alert.icon);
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
      hero:              { label: 'Llegada de héroe', icon: '🛡️'  },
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

    fromHeroTravel(progress) {
      const overviewId = [...progress.classList]
        .map(name => name.match(/^pb_on_the_way_town_([\w-]+)$/)?.[1])
        .find(Boolean);
      // Town view: the portrait next to the bar carries the hero id (e.g. "hero_icon hero25x25 aristotle").
      const portrait = overviewId ? null : progress.closest?.('.hero_in_town')?.querySelector('.hero_icon');
      const heroId = overviewId
        ?? [...(portrait?.classList ?? [])].find(name => name !== 'hero_icon' && !/^hero\d+x\d+$/.test(name));
      const townId = overviewId ? null : GA.game.getCurrentTownId();
      if (!heroId && townId == null) return null;

      const countdown = progress.querySelector(':scope > .caption > .curr');
      if (!/^\d+:[0-5]\d:[0-5]\d$/.test(countdown?.textContent.trim() ?? '')) return null;
      const tsMs = GA.utils.parseTimer(countdown);
      if (!Number.isFinite(tsMs) || tsMs <= Date.now()) return null;

      // Keying by hero lets two panels showing the same trip register it once.
      const heroTravel = heroId ? `hero_${heroId}` : `town_${townId}`;
      const extra = { heroTravel };
      if (heroId) {
        // GameData.heroes holds the localized name; the id is the fallback.
        // The Council card caption already reads "Aristóteles (07A-Qarkash)": hero and destination.
        const card = overviewId ? progress.closest?.('.hero_slot') : null;
        const name = card?.querySelector('.hero_caption')?.textContent.replace(/\s+/g, ' ').trim()
          || GA.game._uw().GameData?.heroes?.[heroId]?.name
          || heroId.charAt(0).toUpperCase() + heroId.slice(1);
        extra.label = `${this._meta('hero').label}: ${name}`;
      }
      return this._base(`hero_arrival_${heroTravel}_${tsMs}`, 'hero', tsMs, townId, extra);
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
     * El id es estable por trade y por la clase `returning` del icono, así la campana detecta "Ya registrado".
     */
    fromTradeRow(row) {
      const idNum = row.dataset?.id;
      if (!idNum || !row.classList.contains('trade')) return null;

      const tsMs = GA.utils.parseTimer(row.querySelector('.time'));
      if (!tsMs || tsMs <= Date.now()) return null;

      const returning = !!row.querySelector('.icon.returning');
      const town      = row.querySelector('.town_link a')?.textContent?.trim();
      // Un envío cancelado devuelve los recursos al instante: un transporte nunca va "de retorno", sin etiqueta.
      const label     = this._meta('transport').label + (town ? `: ${town}` : '');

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
      const earlyMs = alert.type === 'hero' ? 0 : (settings.earlyMs ?? 0);
      const delay = alert.tsMs - Date.now() - earlyMs;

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
        if (alert.sound === 'attack') this.attackSound();
        else this.sound();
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

    /** Sonido propio de la alarma de ataque entrante (GA.ATTACK_SOUND), distinto de los pitidos de la cuenta regresiva. */
    attackSound() {
      try {
        this._unlockAudio();
        const vol = Math.min(1, Math.max(0, GA.storage.getSettings().volume ?? 0.6));
        const a = this._attackAudio || (this._attackAudio = new Audio(GA.ATTACK_SOUND));
        a.volume = vol;
        a.currentTime = 0;
        // Suena ATTACK_SOUND_REPEATS veces seguidas (el clip dura ~2,2 s: unos 6,5 s en total).
        const secs = a.duration > 0 ? a.duration : 2.16;
        let pass = 1;
        this._attackLoop = true;
        this._soundEndsAt = Date.now() + GA.ATTACK_SOUND_REPEATS * secs * 1000;
        a.onended = () => {
          if (!this._attackLoop || pass >= GA.ATTACK_SOUND_REPEATS) { this._attackLoop = false; return; }
          pass++;
          a.currentTime = 0;
          const q = a.play();
          if (q && q.catch) q.catch(e => log('Attack sound error:', e));
        };
        const p = a.play();
        if (p && p.catch) p.catch(e => log('Attack sound error:', e));
      } catch (e) { log('Audio error:', e); }
    },

    /** true mientras la alarma sigue sonando */
    isSounding() {
      return Date.now() < (this._soundEndsAt || 0);
    },

    /** Detiene la alarma al instante — cancela todos los osciladores programados */
    stopSound() {
      this._soundEndsAt = 0;
      this._attackLoop = false;
      if (this._attackAudio) { this._attackAudio.pause(); this._attackAudio.currentTime = 0; }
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
        <span class="ga_toast_icon">${GA.utils.alertIconHtml(alert)}</span>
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
          id: `attack_in_${now}`, type: 'attack', icon: '⚔️', sound: 'attack',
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
        .ga_bell_hero { background: transparent; border: 0; padding: 0; }
        .on_the_way_town > .ga_bell_hero { position: relative; z-index: 10; }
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
          position: fixed;
          transform: translate(-50%, calc(-100% - 6px));
          background: var(--ga-bg3);
          border: 1px solid var(--ga-border);
          color: var(--ga-text);
          padding: 4px 10px;
          border-radius: 4px;
          font-family: "Trebuchet MS", Tahoma, sans-serif;
          font-size: 12px;
          white-space: nowrap;
          pointer-events: none;
          z-index: 1000000;
          box-shadow: 0 2px 8px rgba(0,0,0,.6);
          opacity: 0;
          animation: ga_fadein .2s .1s forwards, ga_fadeout .2s 2.3s forwards;
        }
        .ga_bell_tip.ga_tip_below { transform: translate(-50%, 6px); }
        .ga_bell_tip.ga_tip_info  { border-color: var(--ga-gold-lt); color: var(--ga-gold-lt); }
        .ga_bell_tip.ga_tip_error { background: var(--ga-red); border-color: var(--ga-red); color: #fff; }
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
        .ga_row_icon .hero_icon, .ga_toast_icon .hero_icon { display: block; width: 25px; height: 25px; }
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
      document.addEventListener('mousedown', (e) => this._onDocMouseDown(e), true);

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

    // El panel se comporta como una ventana del juego: en reposo queda debajo de ellas (900, hoja de estilos);
    // al hacer clic en él sube justo por encima de la más alta (las ventanas del juego son .ui-dialog, desde 1002
    // y el juego las sube al enfocarlas) y al hacer clic en una ventana del juego vuelve a quedar debajo.
    // Nunca llega a 4999, la capa de los desplegables de la barra.
    _raisePanel() {
      const p = document.getElementById('ga_panel');
      if (!p) return;
      let top = 1000;
      document.querySelectorAll('.ui-dialog').forEach(d => {
        const z = parseInt(d.style.zIndex, 10);
        if (Number.isFinite(z) && z > top) top = z;
      });
      p.style.zIndex = String(Math.min(top + 1, 4998));
    },

    _lowerPanel() {
      const p = document.getElementById('ga_panel');
      if (p) p.style.zIndex = '';
    },

    _onDocMouseDown(e) {
      const t = e && e.target;
      if (!t || !t.closest) return;
      if (t.closest('#ga_panel')) this._raisePanel();
      else if (t.closest('.ui-dialog')) this._lowerPanel();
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
            <span class="ga_row_icon">${GA.utils.alertIconHtml(a)}</span>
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

    HERO_TOWN_PROGRESS: '.hero_in_town > .pb_on_the_way_town.single-progressbar',
    HERO_OVERVIEW_PROGRESS: '.hero_slot > .locations > .on_the_way_town > .single-progressbar',

    _scanHeroBells() {
      const selector = `${this.HERO_TOWN_PROGRESS}, ${this.HERO_OVERVIEW_PROGRESS}`;
      document.querySelectorAll(selector).forEach(progress => {
        const inTown = progress.matches(this.HERO_TOWN_PROGRESS);
        if (!inTown && ![...progress.classList].some(name => /^pb_on_the_way_town_[\w-]+$/.test(name))) return;
        // In the Council the bar's own layers cover anything inside it, so the bell goes right before the bar.
        const host = inTown ? progress : progress.parentElement;
        if (host.querySelector(':scope > .ga_bell_hero')) return;

        const bell = document.createElement('button');
        bell.type = 'button';
        bell.className = 'ga_bell ga_bell_hero';
        bell.title = 'Registrar llegada de héroe (GrepoAlerts)';
        bell.setAttribute('aria-label', bell.title);
        bell.textContent = '🔔';
        bell.onclick = e => {
          e.stopPropagation();
          e.preventDefault();
          const alert = GA.parser.fromHeroTravel(progress);
          if (!alert) return this._bellTip(bell, '❌ No se pudo leer el timer', 'error');

          const duplicate = GA.storage.getAlerts().some(a => a.heroTravel === alert.heroTravel
            && Math.abs(a.tsMs - alert.tsMs) <= 3000);
          if (duplicate || !GA.tracker.track(alert)) return this._bellTip(bell, '✓ Ya registrado', 'info');

          bell.classList.add('ga_tracked');
          this._bellTip(bell, `✓ ${GA.utils.formatRelative(alert.tsMs)}`, 'ok');
        };
        if (inTown) progress.appendChild(bell);
        else host.insertBefore(bell, progress);
      });
    },

    _startHeroObserver() {
      // Use the lab's movement-observer pattern (CLAUDE.md, LAB-FIRST), scoped to new hero widgets.
      const selector = `${this.HERO_TOWN_PROGRESS}, ${this.HERO_OVERVIEW_PROGRESS}`;
      new MutationObserver(mutations => {
        // The Council inserts an empty bar and fills it later, so also watch changes inside hero widgets.
        const changed = mutations.some(m => [...m.addedNodes].some(node => node.nodeType === 1
          && (node.matches(selector) || node.querySelector(selector)
            || m.target?.closest?.('.hero_slot, .hero_in_town'))));
        if (changed) this._scanHeroBells();
      }).observe(document.body, { childList: true, subtree: true });
    },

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

    // El aviso se dibuja en el body, fijo y colocado con el rectángulo de la campana: dentro de las listas
    // desplegables de la barra (comercio, movimientos) el contenido se recorta y un aviso hijo de la campana no se ve.
    _bellTip(bell, msg, type) {
      document.querySelectorAll('.ga_bell_tip').forEach(t => t.remove());
      const r   = bell.getBoundingClientRect();
      const tip = document.createElement('span');
      tip.className = 'ga_bell_tip';
      tip.textContent = msg;
      tip.classList.add(type === 'error' ? 'ga_tip_error' : type === 'info' ? 'ga_tip_info' : 'ga_tip_ok');
      const x     = r.left + r.width / 2;
      const below = r.top < 40;   // sin sitio arriba: va debajo de la campana
      if (below) tip.classList.add('ga_tip_below');
      tip.style.left = Math.max(80, Math.min(x, window.innerWidth - 80)) + 'px';
      tip.style.top  = (below ? r.bottom : r.top) + 'px';
      document.body.appendChild(tip);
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
      this._startHeroObserver();
      this._scanHeroBells();
      this.scanAndInject();   // primera pasada
      log('UI ready');
    }
  };

  // ════════════════════════════════════════════════════════════════
  // Sonido de la alarma de ataque entrante: assets/alarma-ataque-entrante.mp3 incrustado como data URL
  // (el script es un solo archivo). test/attack-sound-harness.js comprueba que coincide con el archivo.
  // ════════════════════════════════════════════════════════════════
  GA.ATTACK_SOUND_REPEATS = 3;   // veces que suena seguidas el sonido de ataque entrante
  GA.ATTACK_SOUND = 'data:audio/mpeg;base64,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VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//uSxOqDl/WG+gww14rVtFeJhiYYVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVQ==';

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
