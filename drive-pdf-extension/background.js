importScripts("shared.js");

async function showResult(tabId, heading, detail, isError = false) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ["panel.js"] });
  await chrome.scripting.executeScript({
    target: { tabId },
    func: (...args) => globalThis.DriveSaverPanel.create(() => {}).finish(...args),
    args: [heading, detail, isError],
  });
}

async function saveVideo(tabId, video) {
  const options = video.problem ? [] : downloadOptions(video);
  if (!options.length) return showResult(tabId, ...PROBLEMS[video.problem ?? "no-stream"], true);

  await chrome.scripting.executeScript({ target: { tabId }, files: VIDEO_FILES });
  await chrome.scripting.executeScript({
    target: { tabId },
    // Không trả promise về: việc tải chạy tiếp trong trang, không phụ thuộc service worker.
    func: (job) => void globalThis.DriveSaverVideo.run(job),
    args: [{ options, filename: mp4Name(video.title) }],
  });
}

async function openFolder(tab) {
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["panel.js"] });
  const [{ result: list }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["folder.js"] });
  if (!list) return; // đã hủy hoặc đã báo lỗi ngay trên trang
  const key = `batch-${crypto.randomUUID()}`;
  await chrome.storage.session.set({ [key]: list });
  await chrome.tabs.create({ url: `batch.html#${key}`, index: tab.index + 1 });
}

// Trang không tự lưu file vào thư mục con hay biết khi nào ghi xong, nên nhờ service worker.
const handlers = {
  async save({ url, filename }) {
    if (!String(url).startsWith("blob:https://drive.google.com/")) return { error: "URL" };
    try {
      return { id: await chrome.downloads.download({ url, filename, saveAs: false, conflictAction: "uniquify" }) };
    } catch (error) {
      return { error: error.message };
    }
  },
  async "download-state"({ id }) {
    const [item] = await chrome.downloads.search({ id });
    return item ? { state: item.state, error: item.error } : null;
  },
  async "cancel-download"({ id }) {
    await chrome.downloads.cancel(id);
    return null;
  },
};

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const handler = Object.hasOwn(handlers, message?.type) && handlers[message.type];
  if (!handler || !sender.tab) return;
  handler(message).then(reply);
  return true;
});

async function onClicked(tab) {
  try {
    if (/^https:\/\/drive\.google\.com\/drive\//.test(tab.url ?? "")) {
      await openFolder(tab);
    } else {
      const [{ result: video }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: "MAIN",
        func: readVideo,
      });
      if (video) await saveVideo(tab.id, video);
      else await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: PDF_FILES });
    }
    await chrome.action.setBadgeText({ tabId: tab.id, text: "" });
  } catch (error) {
    // Trang nội bộ của trình duyệt (chrome://, cửa hàng tiện ích...) không cho chèn script.
    console.warn(error);
    await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: "#c5221f" });
    await chrome.action.setBadgeText({ tabId: tab.id, text: "!" });
  }
}

chrome.action.onClicked.addListener(onClicked);
