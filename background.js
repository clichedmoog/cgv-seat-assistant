chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== "TARGET_SEATS_FOUND" || !Array.isArray(message.seats)) return;

  chrome.notifications.create({
    type: "basic",
    iconUrl: "icon.svg",
    title: "CGV 목표 좌석 발견",
    message: `${message.seats.join(", ")} 좌석이 선택 가능합니다.`,
    priority: 2
  });

  if (sender.tab?.id != null) {
    chrome.tabs.update(sender.tab.id, { active: true });
  }
  if (sender.tab?.windowId != null) {
    chrome.windows.update(sender.tab.windowId, { focused: true });
  }
});
