const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync("content.js", "utf8");

if (/만달로리안|용산아이파크몰|IMAX LASER 2D/.test(source)) throw new Error("hardcoded showing info must be removed");
if (!source.includes("detectShowingInfo")) throw new Error("showing info detection missing");
if (!source.includes("detectHeadcount")) throw new Error("headcount detection missing");
if (!source.includes("DEFAULT_HEADCOUNT = 2")) throw new Error("default headcount missing");
if (!source.includes("consecutiveSeats")) throw new Error("consecutive seat filter missing");
if (!source.includes("readConfigInputs")) throw new Error("seat range inputs missing");
if (!source.includes("localStorage.setItem(CONFIG_KEY")) throw new Error("config persistence missing");
if (!source.includes("data-row-from") || !source.includes("data-seat-to")) throw new Error("seat range fields missing");
if ((source.match(/<button/g) || []).length !== 1) throw new Error("panel must have a single watch toggle button");
if (!source.includes("const beepOffsets = [0, 0.28, 0.56, 0.84, 1.12]")) throw new Error("five alert tones missing");
if (!source.includes("Array.from({ length: 5 }")) throw new Error("five alert groups missing");
if (!source.includes("document.createTreeWalker")) throw new Error("text seat fallback missing");
if (!source.includes("range.getBoundingClientRect()")) throw new Error("visible seat text check missing");
if (!source.includes("document.elementFromPoint")) throw new Error("on-screen seat check missing");
if (!source.includes("hasVisibleSeatLabel")) throw new Error("visible seat label check missing");
if (!source.includes("openSeatPickerIfCollapsed")) throw new Error("seat picker opener missing");
if (!source.includes("MIN_SCAN_INTERVAL_MS = 4_000")) throw new Error("minimum scan interval missing");
if (!source.includes("MAX_SCAN_INTERVAL_MS = 5_000")) throw new Error("maximum scan interval missing");
if (!source.includes("NO_SEATS_MESSAGE_MS = 3_000")) throw new Error("transient message timeout missing");
if (!source.includes("startNextScanCountdown")) throw new Error("next scan countdown missing");
if (!source.includes("refreshAvailabilityAndScan")) throw new Error("availability refresh missing");
if (!source.includes("scheduleNextAutoScan")) throw new Error("random refresh scheduling missing");
if (!source.includes("playAlertSound()")) throw new Error("alert sound missing");
if (!source.includes("stopAutoScan()")) throw new Error("watch must stop after seats are found");

const manifest = JSON.parse(fs.readFileSync("manifest.json", "utf8"));
if (manifest.manifest_version !== 3) throw new Error("manifest must use version 3");
if (!manifest.content_scripts[0].all_frames) throw new Error("content script must run in all frames");
if (!manifest.permissions.includes("notifications")) throw new Error("notification permission missing");
if (!manifest.permissions.includes("tabs")) throw new Error("tabs permission missing");
if (!fs.existsSync("icon.svg")) throw new Error("notification icon missing");

const mock = fs.readFileSync("mock.html", "utf8");
if (!mock.includes("모의 예약 완료")) throw new Error("mock page missing");
if (!mock.includes("관람인원")) throw new Error("mock headcount section missing");

new vm.Script(source);
console.log("Static checks passed.");
