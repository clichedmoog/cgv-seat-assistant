(() => {
  "use strict";

  const PANEL_ID = "cgv-seat-assistant-panel";
  const MATCH_CLASS = "cgv-seat-assistant-match";
  const CONFIG_KEY = "cgv-seat-assistant-config";
  const MIN_SCAN_INTERVAL_MS = 4_000;
  const MAX_SCAN_INTERVAL_MS = 5_000;
  const NO_SEATS_MESSAGE_MS = 3_000;
  const DEFAULT_HEADCOUNT = 2;
  const DEFAULT_CONFIG = Object.freeze({ rowFrom: "A", rowTo: "Z", seatFrom: 1, seatTo: 99 });

  let autoScanTimer = null;
  let nextScanCountdownTimer = null;
  let transientMessageTimer = null;
  let autoScanActive = false;
  let nextScanAt = 0;
  let seatPickerRetryTimer = null;
  let lastSeatPickerOpenAt = 0;
  let availabilityRefreshTimer = null;
  let lastNotifiedSeats = "";
  let audioContext = null;

  const SEAT_TEXT_PATTERN = /^[A-Z]\s*[- ]?\s*\d{1,2}$/i;

  const normalize = (value) => (value || "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();

  function loadConfig() {
    let stored = null;
    try {
      stored = JSON.parse(localStorage.getItem(CONFIG_KEY) || "null");
    } catch {
      stored = null;
    }

    const config = { ...DEFAULT_CONFIG, ...(stored && typeof stored === "object" ? stored : {}) };
    if (!/^[A-Z]$/.test(String(config.rowFrom))) config.rowFrom = DEFAULT_CONFIG.rowFrom;
    if (!/^[A-Z]$/.test(String(config.rowTo))) config.rowTo = DEFAULT_CONFIG.rowTo;
    if (!Number.isInteger(config.seatFrom) || config.seatFrom < 1 || config.seatFrom > 99) {
      config.seatFrom = DEFAULT_CONFIG.seatFrom;
    }
    if (!Number.isInteger(config.seatTo) || config.seatTo < 1 || config.seatTo > 99) {
      config.seatTo = DEFAULT_CONFIG.seatTo;
    }
    return config;
  }

  function saveConfig({ rowFrom, rowTo, seatFrom, seatTo }) {
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify({ rowFrom, rowTo, seatFrom, seatTo }));
    } catch {
      // 저장 공간을 쓸 수 없는 환경에서는 입력값을 유지하지 않는다.
    }
  }

  function readConfigInputs() {
    const panel = document.getElementById(PANEL_ID);
    if (!panel) return null;

    const rowFrom = normalize(panel.querySelector("[data-row-from]")?.value);
    const rowTo = normalize(panel.querySelector("[data-row-to]")?.value);
    const seatFrom = Number(panel.querySelector("[data-seat-from]")?.value);
    const seatTo = Number(panel.querySelector("[data-seat-to]")?.value);

    if (!/^[A-Z]$/.test(rowFrom) || !/^[A-Z]$/.test(rowTo)) return null;
    if (!Number.isInteger(seatFrom) || !Number.isInteger(seatTo)) return null;
    if (seatFrom < 1 || seatTo > 99 || seatFrom > seatTo) return null;

    const [low, high] = [rowFrom.charCodeAt(0), rowTo.charCodeAt(0)].sort((a, b) => a - b);
    return {
      rowFrom: String.fromCharCode(low),
      rowTo: String.fromCharCode(high),
      seatFrom,
      seatTo,
      rows: Array.from({ length: high - low + 1 }, (_, index) => String.fromCharCode(low + index))
    };
  }

  function detectShowingInfo() {
    const text = (document.body?.innerText || "").replace(/\s+/g, " ");
    const date = text.match(/\d{4}\s*[.\-/]\s*\d{1,2}\s*[.\-/]\s*\d{1,2}|\d{1,2}\s*월\s*\d{1,2}\s*일/)?.[0]
      ?.replace(/\s+/g, "");
    const time = text.match(/\b\d{1,2}:\d{2}\b/)?.[0];
    const auditorium = text.match(/\d+관|[0-9A-Za-z가-힣]*(?:IMAX|4DX|SCREENX|DOLBY|돌비|템퍼|스위트|골드클래스)[0-9A-Za-z가-힣]*관/i)?.[0];
    return { date, time, auditorium };
  }

  function detectHeadcount() {
    const headings = [...document.querySelectorAll("body *")].filter((element) => {
      return element.children.length === 0 && normalize(element.textContent) === "관람인원";
    });

    for (const heading of headings) {
      let container = heading.parentElement;
      for (let depth = 0; container && depth < 6; depth += 1, container = container.parentElement) {
        const selected = [...container.querySelectorAll("button, [role='button'], a")]
          .filter((element) => !element.closest(`#${PANEL_ID}`))
          .filter((element) => /^[1-8]$/.test(normalize(element.textContent)))
          .filter((element) => element.getAttribute("aria-pressed") === "true"
            || /active|selected|on|choice|check/i.test(String(element.className)));
        if (selected.length > 0) {
          return selected.reduce((sum, element) => sum + Number(normalize(element.textContent)), 0);
        }
      }
    }

    return null;
  }

  function updateShowingInfo() {
    const info = document.querySelector(`#${PANEL_ID} [data-showing]`);
    const showing = detectShowingInfo();
    const headcount = detectHeadcount();

    if (info) {
      const parts = [
        showing.date,
        showing.time,
        showing.auditorium,
        headcount ? `${headcount}명` : `인원 미감지(기본 ${DEFAULT_HEADCOUNT}명)`
      ].filter(Boolean);
      info.textContent = parts.length > 1 ? parts.join(" · ") : "상영 정보를 아직 찾지 못했습니다.";
    }
    return headcount;
  }

  function seatLabel(element) {
    const values = [
      element.getAttribute("data-seat"),
      element.getAttribute("data-seatno"),
      element.getAttribute("data-seat-name"),
      element.getAttribute("aria-label"),
      element.getAttribute("title"),
      element.value,
      element.textContent
    ];
    return normalize(values.filter(Boolean).join(" "));
  }

  function parseSeat(label, config) {
    for (const row of config.rows) {
      const match = label.match(new RegExp(`(?:^|[^A-Z])${row}\\s*[- ]?\\s*(\\d{1,2})(?:$|[^0-9])`));
      if (!match) continue;

      const number = Number(match[1]);
      if (number >= config.seatFrom && number <= config.seatTo) {
        return { row, number };
      }
    }
    return null;
  }

  function isAvailable(element) {
    const unavailableTokens = [
      "disabled", "sold", "reserved", "unavailable", "occupied",
      "선택불가", "판매완료", "예매완료"
    ];
    const state = normalize([
      element.className,
      element.getAttribute("aria-disabled"),
      element.getAttribute("disabled"),
      element.getAttribute("data-state"),
      element.getAttribute("title")
    ].filter(Boolean).join(" "));

    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const visible = rect.width > 0
      && rect.height > 0
      && style.display !== "none"
      && style.visibility !== "hidden"
      && Number(style.opacity || 1) > 0.2;

    return visible
      && !element.disabled
      && element.getAttribute("aria-disabled") !== "true"
      && !unavailableTokens.some((token) => state.includes(normalize(token)));
  }

  function hasVisibleSeatLabel(element, textRect) {
    const style = getComputedStyle(element);
    const color = style.color.match(/[\d.]+/g)?.map(Number) || [];
    const colorAlpha = color.length >= 4 ? color[3] : 1;
    const fontSize = Number.parseFloat(style.fontSize) || 0;
    const seatRect = element.getBoundingClientRect();
    const overlapsSeat = textRect.left < seatRect.right
      && textRect.right > seatRect.left
      && textRect.top < seatRect.bottom
      && textRect.bottom > seatRect.top;

    return colorAlpha > 0.2
      && fontSize >= 10
      && textRect.width >= 12
      && textRect.height >= 10
      && overlapsSeat;
  }

  function resolveSeatElement(source) {
    let current = source;

    for (let depth = 0; current && depth < 5; depth += 1, current = current.parentElement) {
      const rect = current.getBoundingClientRect();
      const style = getComputedStyle(current);
      const seatSized = rect.width >= 20 && rect.width <= 90 && rect.height >= 20 && rect.height <= 70;

      if (seatSized && style.display !== "none" && style.visibility !== "hidden") return current;
    }

    return source;
  }

  function seatElements() {
    const elements = new Set();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;

    while ((node = walker.nextNode())) {
      const text = normalize(node.nodeValue);
      if (!SEAT_TEXT_PATTERN.test(text)) continue;

      const range = document.createRange();
      range.selectNodeContents(node);
      const textRect = range.getBoundingClientRect();
      if (textRect.width <= 0 || textRect.height <= 0) continue;

      const source = node.parentElement;
      if (!source || source.closest(`#${PANEL_ID}`)) continue;
      const sourceStyle = getComputedStyle(source);
      if (sourceStyle.display === "none" || sourceStyle.visibility === "hidden" || Number(sourceStyle.opacity || 1) <= 0.2) continue;
      const directLabel = normalize(source.textContent);
      const clickable = directLabel === text ? resolveSeatElement(source) : source.closest([
        "button", "a", "input", "[role='button']", "[onclick]",
        "[data-seat]", "[data-seatno]", "[data-seat-name]",
        "li", "td", "div"
      ].join(","));
      const seatElement = resolveSeatElement(clickable || source);
      const seatRect = seatElement.getBoundingClientRect();
      if (!hasVisibleSeatLabel(source, textRect)) continue;
      const center = document.elementFromPoint(
        textRect.left + textRect.width / 2,
        textRect.top + textRect.height / 2
      );
      const textIsOnScreen = center && (seatElement.contains(center) || center.contains(seatElement));
      if (textIsOnScreen && seatRect.width >= 20 && seatRect.width <= 90 && seatRect.height >= 20 && seatRect.height <= 70) {
        elements.add(seatElement);
      }
    }

    return [...elements];
  }

  function clearHighlights() {
    document.querySelectorAll(`.${MATCH_CLASS}`).forEach((element) => {
      element.classList.remove(MATCH_CLASS);
      element.removeAttribute("data-cgv-seat-assistant");
    });
  }

  function findSeats(config) {
    clearHighlights();
    const found = [];
    const seen = new Set();

    seatElements().forEach((element) => {
      const seat = parseSeat(seatLabel(element), config);
      if (!seat || !isAvailable(element)) return;

      const key = `${seat.row}${seat.number}`;
      if (seen.has(key)) return;
      seen.add(key);
      element.classList.add(MATCH_CLASS);
      element.setAttribute("data-cgv-seat-assistant", key);
      found.push({ ...seat, element });
    });

    found.sort((a, b) => a.row.charCodeAt(0) - b.row.charCodeAt(0) || a.number - b.number);
    return found;
  }

  function consecutiveSeats(seats, headcount) {
    const required = Math.max(1, headcount);
    const result = [];
    let run = [];
    const flush = () => {
      if (run.length >= required) result.push(...run);
    };

    for (const seat of seats) {
      const prev = run[run.length - 1];
      if (prev && prev.row === seat.row && seat.number - prev.number === 1) {
        run.push(seat);
      } else {
        flush();
        run = [seat];
      }
    }
    flush();
    return result;
  }

  function openSeatPickerIfCollapsed() {
    if (Date.now() - lastSeatPickerOpenAt < 10_000) return "";

    const buttons = [...document.querySelectorAll("button, [role='button'], a")];
    const openButton = buttons.find((element) => {
      if (element.closest(`#${PANEL_ID}`)) return false;
      if (normalize(element.textContent) !== "선택") return false;

      let container = element.parentElement;
      for (let depth = 0; container && depth < 8; depth += 1, container = container.parentElement) {
        if (normalize(container.textContent).includes("좌석을 선택해 주세요")) return true;
      }
      return false;
    });

    if (!openButton) return "";
    if (openButton.disabled || openButton.getAttribute("aria-disabled") === "true") return "blocked";

    lastSeatPickerOpenAt = Date.now();
    openButton.click();
    renderResult("상세 좌석 화면을 열었습니다. 좌석 정보를 불러오는 중입니다.");
    clearTimeout(seatPickerRetryTimer);
    seatPickerRetryTimer = setTimeout(() => {
      seatPickerRetryTimer = null;
      scan();
    }, 200);
    return "opened";
  }

  function findAvailabilityRefreshButton() {
    const headings = [...document.querySelectorAll("body *")].filter((element) => {
      return element.children.length === 0 && normalize(element.textContent) === "관람인원";
    });

    for (const heading of headings) {
      let container = heading.parentElement;
      for (let depth = 0; container && depth < 6; depth += 1, container = container.parentElement) {
        const buttons = [...container.querySelectorAll("button, [role='button'], a")]
          .filter((element) => !element.closest(`#${PANEL_ID}`));
        const labeledRefresh = buttons.find((element) => {
          const label = normalize([
            element.textContent,
            element.getAttribute("aria-label"),
            element.getAttribute("title")
          ].filter(Boolean).join(" "));
          return /새로고침|초기화|REFRESH|RESET/.test(label);
        });
        if (labeledRefresh) return labeledRefresh;

        const iconButton = buttons.find((element) => {
          const text = normalize(element.textContent);
          const rect = element.getBoundingClientRect();
          const headingRect = heading.getBoundingClientRect();
          return !/^\d+$/.test(text)
            && text.length <= 1
            && rect.width >= 20
            && rect.width <= 60
            && rect.height >= 20
            && rect.height <= 60
            && rect.left > headingRect.right;
        });
        if (iconButton) return iconButton;
      }
    }

    return null;
  }

  function refreshAvailabilityAndScan() {
    clearNextScanCountdown();
    const refreshButton = findAvailabilityRefreshButton();
    if (!refreshButton || refreshButton.disabled || refreshButton.getAttribute("aria-disabled") === "true") {
      scan();
      return;
    }

    refreshButton.click();
    renderResult("최신 좌석 정보를 새로고침하는 중입니다.");
    clearTimeout(availabilityRefreshTimer);
    availabilityRefreshTimer = setTimeout(() => {
      availabilityRefreshTimer = null;
      scan();
    }, 500);
  }

  function renderResult(message, kind = "info") {
    const result = document.querySelector(`#${PANEL_ID} [data-result]`);
    if (!result) return;
    result.textContent = message;
    result.dataset.kind = kind;
  }

  function clearNextScanCountdown() {
    if (nextScanCountdownTimer) clearInterval(nextScanCountdownTimer);
    nextScanCountdownTimer = null;
  }

  function startNextScanCountdown() {
    if (!autoScanActive) return;
    clearNextScanCountdown();
    const renderCountdown = () => {
      const remainingSeconds = Math.max(0, Math.ceil((nextScanAt - Date.now()) / 1_000));
      if (remainingSeconds > 0) {
        renderResult(`${remainingSeconds}초 후 다음 좌석을 검사합니다.`);
        return;
      }
      clearNextScanCountdown();
    };
    renderCountdown();
    nextScanCountdownTimer = setInterval(() => {
      renderCountdown();
    }, 1_000);
  }

  function scheduleNextAutoScan() {
    if (!autoScanActive) return;
    if (autoScanTimer) clearTimeout(autoScanTimer);
    const intervalRange = MAX_SCAN_INTERVAL_MS - MIN_SCAN_INTERVAL_MS;
    const delayMs = MIN_SCAN_INTERVAL_MS + Math.floor(Math.random() * (intervalRange + 1));
    nextScanAt = Date.now() + delayMs;
    autoScanTimer = setTimeout(() => {
      autoScanTimer = null;
      nextScanAt = 0;
      refreshAvailabilityAndScan();
    }, delayMs);
  }

  function showTransientMessage(message, kind = "warning") {
    renderResult(message, kind);
    if (!autoScanActive) return;
    scheduleNextAutoScan();
    clearTimeout(transientMessageTimer);
    transientMessageTimer = setTimeout(() => {
      transientMessageTimer = null;
      startNextScanCountdown();
    }, NO_SEATS_MESSAGE_MS);
  }

  function notifyTargetSeats(labels) {
    const key = labels.join(",");
    if (!key || key === lastNotifiedSeats) return;
    lastNotifiedSeats = key;

    if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage({ type: "TARGET_SEATS_FOUND", seats: labels });
    }
    playAlertSound();
    document.title = `좌석 발견: ${labels.join(", ")} | ${document.title}`;
  }

  function prepareAudio() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    audioContext ||= new AudioContext();
    if (audioContext.state === "suspended") audioContext.resume();
  }

  function playAlertSound() {
    if (!audioContext || audioContext.state !== "running") return;

    const start = audioContext.currentTime;
    const beepOffsets = [0, 0.28, 0.56, 0.84, 1.12];
    const groupInterval = 2.32;

    Array.from({ length: 5 }, (_, group) => group * groupInterval).forEach((groupOffset) => {
      beepOffsets.forEach((beepOffset) => {
        const offset = groupOffset + beepOffset;
        const oscillator = audioContext.createOscillator();
        const gain = audioContext.createGain();
        oscillator.type = "sine";
        oscillator.frequency.value = 880;
        gain.gain.setValueAtTime(0.0001, start + offset);
        gain.gain.exponentialRampToValueAtTime(0.35, start + offset + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.2);
        oscillator.connect(gain);
        gain.connect(audioContext.destination);
        oscillator.start(start + offset);
        oscillator.stop(start + offset + 0.21);
      });
    });
  }

  function scan() {
    clearNextScanCountdown();
    const headcount = updateShowingInfo() ?? DEFAULT_HEADCOUNT;
    const config = readConfigInputs();
    if (!config) {
      clearHighlights();
      showTransientMessage("좌석 범위 입력을 확인해 주세요. (열 A~Z, 번호 1~99)", "error");
      return;
    }
    saveConfig(config);

    const seats = findSeats(config);
    if (seats.length === 0) {
      const picker = openSeatPickerIfCollapsed();
      if (picker === "opened") return;
      if (picker === "blocked") {
        showTransientMessage("관람인원을 먼저 선택해 주세요.");
        return;
      }
      showTransientMessage("목표 범위의 선택 가능 좌석을 찾지 못했습니다.");
      return;
    }

    const consecutive = consecutiveSeats(seats, headcount);
    if (consecutive.length === 0) {
      clearHighlights();
      showTransientMessage(`연속 ${headcount}석인 빈 좌석을 찾지 못했습니다.`);
      return;
    }

    const matched = new Set(consecutive);
    seats.forEach((seat) => {
      if (!matched.has(seat)) seat.element.classList.remove(MATCH_CLASS);
    });

    const labels = consecutive.map(({ row, number }) => `${row}${number}`);
    stopAutoScan();
    renderResult(`연속 ${labels.length}석 발견: ${labels.join(", ")}`, "success");
    notifyTargetSeats(labels);
    consecutive[0].element.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function stopAutoScan(message, kind = "info") {
    autoScanActive = false;
    nextScanAt = 0;
    clearTimeout(autoScanTimer);
    autoScanTimer = null;
    clearTimeout(transientMessageTimer);
    transientMessageTimer = null;
    clearTimeout(seatPickerRetryTimer);
    seatPickerRetryTimer = null;
    clearTimeout(availabilityRefreshTimer);
    availabilityRefreshTimer = null;
    clearNextScanCountdown();

    const button = document.querySelector(`#${PANEL_ID} [data-auto-scan]`);
    if (button) {
      button.textContent = "감시 시작";
      button.dataset.active = "false";
    }
    if (message) renderResult(message, kind);
  }

  function toggleAutoScan(button) {
    if (autoScanActive) {
      stopAutoScan("자동 감시를 중지했습니다.");
      return;
    }

    button.textContent = "감시 중지";
    button.dataset.active = "true";
    autoScanActive = true;
    lastNotifiedSeats = "";
    prepareAudio();
    renderResult("좌석 감시를 시작합니다.");
    refreshAvailabilityAndScan();
  }

  function createPanel() {
    if (document.getElementById(PANEL_ID)) return;

    const panel = document.createElement("aside");
    panel.id = PANEL_ID;
    panel.innerHTML = `
      <strong>CGV 좌석 도우미</strong>
      <span data-showing>상영 정보를 아직 찾지 못했습니다.</span>
      <div data-config>
        <label>열 <input data-row-from maxlength="1"> ~ <input data-row-to maxlength="1"></label>
        <label>번호 <input data-seat-from type="number" min="1" max="99"> ~ <input data-seat-to type="number" min="1" max="99"></label>
      </div>
      <button type="button" data-auto-scan data-active="false">감시 시작</button>
      <output data-result data-kind="info">좌석 선택 화면에서 감시를 시작하세요.</output>
      <small>관람인원 수만큼 연속한 빈 좌석을 찾으면 알림이 울립니다. 좌석 선택·예약·결제는 자동화하지 않습니다.</small>
    `;

    const config = loadConfig();
    panel.querySelector("[data-row-from]").value = config.rowFrom;
    panel.querySelector("[data-row-to]").value = config.rowTo;
    panel.querySelector("[data-seat-from]").value = config.seatFrom;
    panel.querySelector("[data-seat-to]").value = config.seatTo;

    const autoScanButton = panel.querySelector("[data-auto-scan]");
    autoScanButton.addEventListener("click", () => toggleAutoScan(autoScanButton));
    panel.addEventListener("change", () => {
      const updated = readConfigInputs();
      if (updated) saveConfig(updated);
    });
    ["keydown", "keypress", "keyup"].forEach((type) => {
      panel.addEventListener(type, (event) => event.stopPropagation());
    });

    document.body.appendChild(panel);
    updateShowingInfo();
  }

  createPanel();
})();
