(function () {
  'use strict';

  var REFRESH_MS = 180000; // 3 minutes silent background refresh
  var HIGHLIGHT_MS = 15000; // re-evaluate active/next session every 15s
  var CLOCK_MS = 1000;
  var STORAGE_KEY = 'inboxhalle_schedule_v1';

  var LV_WEEKDAYS = [
    'Svētdiena', 'Pirmdiena', 'Otrdiena', 'Trešdiena',
    'Ceturtdiena', 'Piektdiena', 'Sestdiena'
  ];

  var LV_MONTHS = [
    'janvāris', 'februāris', 'marts', 'aprīlis', 'maijs', 'jūnijs',
    'jūlijs', 'augusts', 'septembris', 'oktobris', 'novembris', 'decembris'
  ];

  var boardEl = document.getElementById('board');
  var weekRangeEl = document.getElementById('week-range');
  var clockTimeEl = document.getElementById('clock-time');
  var clockDateEl = document.getElementById('clock-date');
  var syncStatusEl = document.getElementById('sync-status');
  var liveBannerEl = document.getElementById('live-banner');
  var liveLabelEl = document.getElementById('live-label');
  var liveTimeEl = document.getElementById('live-time');
  var liveEventEl = document.getElementById('live-event');

  var currentData = null;
  var failedPolls = 0;
  var lastRenderKey = null;
  var pollInFlight = false;

  // Query parameters for QA / previewing any date & time:
  //   ?now=2026-12-10T16:30  or  ?date=2026-12-10&time=16:30
  //   ?highlight=0           disables today/active session highlighting
  function getQueryParam(name) {
    var search = window.location.search;
    if (!search || search.length < 2) return null;
    var pairs = search.substring(1).split('&');
    for (var i = 0; i < pairs.length; i++) {
      var eq = pairs[i].indexOf('=');
      var key = eq === -1 ? pairs[i] : pairs[i].substring(0, eq);
      if (decodeURIComponent(key) === name) {
        return eq === -1 ? '' : decodeURIComponent(pairs[i].substring(eq + 1).replace(/\+/g, ' '));
      }
    }
    return null;
  }

  var highlightEnabled = getQueryParam('highlight') !== '0';

  function parseSimulatedNow() {
    var nowParam = getQueryParam('now');
    var dateParam = getQueryParam('date');
    var timeParam = getQueryParam('time');
    var m;

    if (nowParam) {
      m = nowParam.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2}))?/);
      if (m) {
        return new Date(
          parseInt(m[1], 10),
          parseInt(m[2], 10) - 1,
          parseInt(m[3], 10),
          m[4] !== undefined ? parseInt(m[4], 10) : 12,
          m[5] !== undefined ? parseInt(m[5], 10) : 0,
          0
        );
      }
    }

    if (dateParam) {
      m = dateParam.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
      if (m) {
        var h = 12;
        var min = 0;
        if (timeParam) {
          var tm = timeParam.match(/^(\d{1,2}):(\d{2})$/);
          if (tm) {
            h = parseInt(tm[1], 10);
            min = parseInt(tm[2], 10);
          }
        }
        return new Date(
          parseInt(m[1], 10),
          parseInt(m[2], 10) - 1,
          parseInt(m[3], 10),
          h,
          min,
          0
        );
      }
    }
    return null;
  }

  var simulatedBase = parseSimulatedNow();
  var pageStartMs = new Date().getTime();
  var serverWallBase = null;
  var serverSyncMs = 0;

  function parseWallClock(iso) {
    if (!iso || typeof iso !== 'string') return null;
    var m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/);
    if (!m) return null;
    return new Date(
      parseInt(m[1], 10),
      parseInt(m[2], 10) - 1,
      parseInt(m[3], 10),
      parseInt(m[4], 10),
      parseInt(m[5], 10),
      parseInt(m[6], 10)
    );
  }

  function getNow() {
    var nowMs = new Date().getTime();
    if (simulatedBase) {
      return new Date(simulatedBase.getTime() + (nowMs - pageStartMs));
    }
    if (serverWallBase) {
      return new Date(serverWallBase.getTime() + (nowMs - serverSyncMs));
    }
    return new Date();
  }

  function pad2(n) {
    return n < 10 ? '0' + n : '' + n;
  }

  function updateRootScale() {
    var w = window.innerWidth || document.documentElement.clientWidth || 1920;
    var h = window.innerHeight || document.documentElement.clientHeight || 1080;
    var base = Math.min(w / 120, h / 67.5);
    if (base > 4) {
      document.documentElement.style.fontSize = base.toFixed(3) + 'px';
    }
  }

  function updateClock() {
    var now = getNow();
    clockTimeEl.textContent = pad2(now.getHours()) + ':' + pad2(now.getMinutes());
    clockDateEl.textContent =
      LV_WEEKDAYS[now.getDay()] + ', ' + now.getDate() + '. ' + LV_MONTHS[now.getMonth()];
  }

  // Insert clean wrap points after "/" so long Latvian names break at natural boundaries
  function appendFormattedText(container, text) {
    var parts = text.split(/(\/)/);
    for (var i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      container.appendChild(document.createTextNode(parts[i]));
      if (parts[i] === '/') {
        container.appendChild(document.createElement('wbr'));
      }
    }
  }

  function evaluateDayStates(data, now) {
    var todayDay = now.getDate();
    var todayMonth = now.getMonth() + 1;
    var nowMin = now.getHours() * 60 + now.getMinutes();

    var result = {
      todayIndex: -1,
      activeRow: -1,
      nextRow: -1,
      liveInfo: null
    };

    if (!highlightEnabled || !data || !data.days) {
      return result;
    }

    for (var d = 0; d < data.days.length; d++) {
      var day = data.days[d];
      if (day.dayNum === todayDay && day.monthNum === todayMonth) {
        result.todayIndex = d;
        break;
      }
    }

    if (result.todayIndex === -1) {
      return result;
    }

    var slots = data.days[result.todayIndex].slots || [];
    var r, k, slot, rng;

    // Pass 1: locate active session
    for (r = 0; r < slots.length; r++) {
      slot = slots[r];
      if (slot.empty || !slot.ranges || slot.ranges.length === 0) continue;
      for (k = 0; k < slot.ranges.length; k++) {
        rng = slot.ranges[k];
        var rngEnd = rng.end <= rng.start ? rng.end + 1440 : rng.end;
        if (nowMin >= rng.start && nowMin < rngEnd) {
          result.activeRow = r;
          result.liveInfo = {
            kind: 'now',
            time: rng.label,
            event: slot.event
          };
          break;
        }
      }
      if (result.activeRow !== -1) break;
    }

    // Pass 2: locate earliest upcoming session (skipping the currently active row)
    var earliestFutureStart = 99999;
    for (r = 0; r < slots.length; r++) {
      if (r === result.activeRow) continue;
      slot = slots[r];
      if (slot.empty || !slot.ranges || slot.ranges.length === 0) continue;
      for (k = 0; k < slot.ranges.length; k++) {
        rng = slot.ranges[k];
        if (rng.start > nowMin && rng.start < earliestFutureStart) {
          earliestFutureStart = rng.start;
          result.nextRow = r;
          if (!result.liveInfo) {
            result.liveInfo = {
              kind: 'next',
              time: rng.label,
              event: slot.event
            };
          }
        }
      }
    }

    return result;
  }

  function isSlotPast(slot, nowMin) {
    if (!slot.ranges || slot.ranges.length === 0) return false;
    var maxEnd = -1;
    for (var i = 0; i < slot.ranges.length; i++) {
      var rng = slot.ranges[i];
      var end = rng.end <= rng.start ? rng.end + 1440 : rng.end;
      if (end > maxEnd) {
        maxEnd = end;
      }
    }
    return maxEnd > 0 && nowMin >= maxEnd;
  }

  function updateLiveBanner(state) {
    if (!state.liveInfo || !state.liveInfo.event) {
      liveBannerEl.className = 'topbar__live is-hidden';
      return;
    }

    if (state.liveInfo.kind === 'now') {
      liveBannerEl.className = 'topbar__live';
      liveLabelEl.textContent = 'TAGAD UZ LEDUS';
    } else {
      liveBannerEl.className = 'topbar__live is-next';
      liveLabelEl.textContent = 'NĀKAMAIS';
    }
    liveTimeEl.textContent = state.liveInfo.time;
    liveEventEl.textContent = state.liveInfo.event;
  }

  function getDataSignature(data) {
    if (!data._sig) {
      data._sig = JSON.stringify({
        w: data.weekRange || '',
        r: data.rowCount || 0,
        d: data.days || []
      });
    }
    return data._sig;
  }

  function renderSchedule(data) {
    if (!data || !data.days || data.days.length === 0) {
      return;
    }

    var now = getNow();
    var nowMin = now.getHours() * 60 + now.getMinutes();
    var state = evaluateDayStates(data, now);

    var pastBits = '';
    if (state.todayIndex !== -1 && data.days[state.todayIndex]) {
      var todaySlots = data.days[state.todayIndex].slots || [];
      for (var p = 0; p < todaySlots.length; p++) {
        pastBits += (!todaySlots[p].empty && isSlotPast(todaySlots[p], nowMin)) ? '1' : '0';
      }
    }

    var renderKey =
      state.todayIndex + '|' +
      state.activeRow + '|' +
      state.nextRow + '|' +
      pastBits + '|' +
      getDataSignature(data);

    if (renderKey === lastRenderKey) {
      return;
    }
    lastRenderKey = renderKey;

    weekRangeEl.className = 'topbar__week';
    weekRangeEl.textContent = data.weekRange || 'Nedēļas grafiks';
    updateLiveBanner(state);

    var boardClass = 'board';
    if (data.rowCount >= 17) {
      boardClass += ' board--ultra';
    } else if (data.rowCount >= 14) {
      boardClass += ' board--compact';
    }
    boardEl.className = boardClass;

    var frag = document.createDocumentFragment();

    for (var d = 0; d < data.days.length; d++) {
      var day = data.days[d];
      var isToday = d === state.todayIndex;

      var col = document.createElement('section');
      col.className = 'day-col' + (isToday ? ' day-col--today' : '');

      var header = document.createElement('div');
      header.className = 'day-col__header';

      var headerTop = document.createElement('div');
      headerTop.className = 'day-col__header-top';

      var weekdayEl = document.createElement('div');
      weekdayEl.className = 'day-col__weekday';
      weekdayEl.textContent = day.weekday || day.raw || '';
      headerTop.appendChild(weekdayEl);

      if (isToday) {
        var badge = document.createElement('span');
        badge.className = 'day-col__today-badge';
        badge.textContent = 'ŠODIEN';
        headerTop.appendChild(badge);
      }

      header.appendChild(headerTop);

      if (day.dateLabel) {
        var dateEl = document.createElement('div');
        dateEl.className = 'day-col__date';
        dateEl.textContent = day.dateLabel;
        header.appendChild(dateEl);
      }

      col.appendChild(header);

      var slotsWrap = document.createElement('div');
      slotsWrap.className = 'day-col__slots';

      var slots = day.slots || [];
      for (var r = 0; r < slots.length; r++) {
        var slot = slots[r];
        var rowClass = 'slot';
        var tagType = null;

        if (slot.empty) {
          rowClass += ' slot--empty';
        } else if (isToday) {
          if (r === state.activeRow) {
            rowClass += ' slot--now';
            tagType = 'now';
          } else if (r === state.nextRow) {
            rowClass += ' slot--next';
            tagType = 'next';
          } else if (isSlotPast(slot, nowMin)) {
            rowClass += ' slot--past';
          }
        }

        var rowEl = document.createElement('div');
        rowEl.className = rowClass;

        var timeEl = document.createElement('div');
        var timeLines = slot.timeLines || [];
        timeEl.className = 'slot__time' + (timeLines.length > 1 ? ' slot__time--multi' : '');
        for (var t = 0; t < timeLines.length; t++) {
          var line = document.createElement('div');
          line.textContent = timeLines[t];
          timeEl.appendChild(line);
        }

        var eventEl = document.createElement('div');
        eventEl.className = 'slot__event';

        if (tagType === 'now') {
          var nowTag = document.createElement('span');
          nowTag.className = 'slot__tag';
          var dot = document.createElement('span');
          dot.className = 'slot__tag-dot';
          nowTag.appendChild(dot);
          nowTag.appendChild(document.createTextNode('TAGAD'));
          eventEl.appendChild(nowTag);
        } else if (tagType === 'next') {
          var nextTag = document.createElement('span');
          nextTag.className = 'slot__tag';
          nextTag.textContent = 'NĀKAMAIS';
          eventEl.appendChild(nextTag);
        }

        if (slot.event) {
          var textEl = document.createElement('div');
          textEl.className = 'slot__event-text';
          appendFormattedText(textEl, slot.event);
          eventEl.appendChild(textEl);
        }

        rowEl.appendChild(timeEl);
        rowEl.appendChild(eventEl);
        slotsWrap.appendChild(rowEl);
      }

      col.appendChild(slotsWrap);
      frag.appendChild(col);
    }

    boardEl.innerHTML = '';
    boardEl.appendChild(frag);
  }

  function setOfflineBadge(visible) {
    syncStatusEl.className = visible ? 'topbar__status' : 'topbar__status is-hidden';
  }

  function readStoredSchedule() {
    try {
      if (!window.localStorage) return null;
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (parsed && parsed.ok && parsed.days && parsed.days.length > 0) {
        return parsed;
      }
    } catch (e) {
      // ignore storage errors on restricted signage WebViews
    }
    return null;
  }

  function writeStoredSchedule(data) {
    try {
      if (!window.localStorage) return;
      var copy = {
        ok: true,
        weekRange: data.weekRange || '',
        rowCount: data.rowCount || 0,
        days: data.days || [],
        fetchedAt: data.fetchedAt || ''
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(copy));
    } catch (e) {
      // ignore storage quota/privacy errors
    }
  }

  function applyScheduleData(data, persist) {
    currentData = data;
    if (!simulatedBase && data.serverTime) {
      var parsedServer = parseWallClock(data.serverTime);
      if (parsedServer) {
        serverWallBase = parsedServer;
        serverSyncMs = new Date().getTime();
        updateClock();
      }
    }
    if (persist) {
      writeStoredSchedule(data);
    }
    setOfflineBadge(!!data.stale);
    renderSchedule(currentData);
  }

  function fetchSchedule() {
    if (pollInFlight) return;
    pollInFlight = true;

    var xhr = new XMLHttpRequest();
    xhr.open('GET', 'api.php?_=' + new Date().getTime(), true);
    xhr.timeout = 12000;

    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4) return;
      pollInFlight = false;

      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          var data = JSON.parse(xhr.responseText);
          if (data && data.ok && data.days && data.days.length > 0) {
            failedPolls = 0;
            applyScheduleData(data, true);
            return;
          }
        } catch (e) {
          // fall through to error handling
        }
      }

      failedPolls += 1;
      if (currentData) {
        if (failedPolls >= 3) {
          setOfflineBadge(true);
        }
      } else {
        boardEl.innerHTML =
          '<div class="board__state">Neizdevās ielādēt grafiku. Atkārtots mēģinājums pēc brīža…</div>';
      }
    };

    xhr.send();
  }

  updateRootScale();
  updateClock();

  var initialData = window.__INITIAL_SCHEDULE__;
  if (initialData && initialData.ok && initialData.days && initialData.days.length > 0) {
    applyScheduleData(initialData, true);
  } else {
    var storedData = readStoredSchedule();
    if (storedData) {
      applyScheduleData(storedData, false);
    }
  }

  fetchSchedule();

  window.addEventListener('resize', updateRootScale);
  setInterval(updateClock, CLOCK_MS);
  setInterval(function () {
    if (currentData) {
      renderSchedule(currentData);
    }
  }, HIGHLIGHT_MS);
  setInterval(fetchSchedule, REFRESH_MS);
})();
