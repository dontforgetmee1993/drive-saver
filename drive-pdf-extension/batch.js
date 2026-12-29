// Trang tải cả thư mục: mở từng file trong một cửa sổ riêng, lưu xong thì sang file kế tiếp.
const $ = (id) => document.getElementById(id);
const MAX_FAILURES_IN_A_ROW = 3;

let list = null;
let rows = [];
let worker = null; // { windowId, tabId } của cửa sổ đang mở file
let running = false;
let stopping = false;

const safeFolder = (name) =>
  name.replace(/[\\/:*?"<>|~\p{Cc}\p{Cf}]/gu, "_").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 100) || "Google Drive";

// ---------- Danh sách ----------
function element(tag, className, text = "") {
  const e = document.createElement(tag);
  e.className = className;
  e.textContent = text;
  return e;
}

function setStatus(row, state, text) {
  row.state = state;
  row.label.className = state;
  row.status.textContent = text;
}

function showSummary(text, isError = false) {
  $("summary").textContent = text;
  $("summary").classList.toggle("error", isError);
}

function showSelection() {
  if (running) return;
  const picked = rows.filter((row) => row.box.checked);
  const count = (kind) => picked.filter((row) => row.file.kind === kind).length;
  const skipped = list.others ? ` Bỏ qua ${list.others} mục là thư mục con hoặc loại file khác.` : "";
  showSummary(`Đã chọn ${picked.length}/${rows.length} file: ${count("pdf")} PDF, ${count("video")} video.${skipped}`);
  $("start").disabled = !picked.length;
}

async function savedFiles() {
  return (await chrome.storage.local.get("savedFiles")).savedFiles ?? {};
}

async function build() {
  const saved = await savedFiles();
  rows = list.files.map((file) => {
    const item = document.createElement("li");
    const label = element("label", "");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = !saved[file.id];
    box.onchange = showSelection;
    const status = element("span", "status");
    label.append(box, element("span", "kind", file.kind === "pdf" ? "PDF" : "Video"), element("span", "name", file.name), status);
    item.append(label);
    $("files").append(item);
    const row = { file, box, label, status, state: "" };
    if (saved[file.id]) setStatus(row, "done", "Đã tải trước đó.");
    return row;
  });
}

// ---------- Cửa sổ làm việc ----------
const inWorker = async (details) => {
  const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: worker.tabId }, ...details });
  return result;
};

async function openInWorker(url) {
  if (!worker) {
    const created = await chrome.windows.create({ url: "about:blank", type: "popup", width: 1100, height: 850, focused: true });
    worker = { windowId: created.id, tabId: created.tabs[0].id };
  }
  const { tabId } = worker;
  await new Promise((resolve, reject) => {
    const finish = (action, value) => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      action(value);
    };
    const onUpdated = (id, change, tab) => {
      if (id === tabId && change.status === "complete" && tab.url?.startsWith("https://")) finish(resolve);
    };
    const onRemoved = (id) => id === tabId && finish(reject, new Error("Cửa sổ tải đã bị đóng."));
    const timer = setTimeout(() => finish(reject, new Error("Trang mở quá lâu.")), 60000);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.update(tabId, { url }).catch((error) => finish(reject, error));
  });
}

async function closeWorker() {
  const windowId = worker?.windowId;
  worker = null;
  if (windowId !== undefined) await chrome.windows.remove(windowId).catch(() => {});
}

chrome.windows.onRemoved.addListener((id) => {
  if (id !== worker?.windowId) return;
  worker = null;
  stopping = true; // người dùng đóng cửa sổ nghĩa là muốn dừng
});

// ---------- Tải một file ----------
async function saveOne(file, folder) {
  const account = list.account ? `u/${list.account}/` : "";
  await openInWorker(`https://drive.google.com/file/${account}d/${file.id}/view`);

  if (file.kind === "pdf") {
    await inWorker({ func: (batch) => void (globalThis.__driveSaverBatch = batch), args: [{ folder }] });
    return inWorker({ files: PDF_FILES });
  }

  // Chờ trong chính trang video, vì trang này có thể đang ẩn và bị Chrome làm chậm đồng hồ.
  await inWorker({
    world: "MAIN",
    func: async (id) => {
      const deadline = performance.now() + 30000;
      while (!window.__driveSaverVideos?.has(id) && performance.now() < deadline) await new Promise((r) => setTimeout(r, 300));
    },
    args: [file.id],
  });
  const video = (await inWorker({ world: "MAIN", func: readVideo })) ?? { problem: "not-captured" };
  const options = video.problem ? [] : downloadOptions(video);
  if (!options.length) {
    return { ok: false, detail: video.problem === "not-captured" ? "Trình phát của Drive không mở được video." : PROBLEMS["no-stream"][1] };
  }
  await inWorker({ files: VIDEO_FILES });
  return inWorker({
    func: (job) => globalThis.DriveSaverVideo.run(job),
    args: [{ options, filename: mp4Name(video.title), folder, batch: true }],
  });
}

// ---------- Chạy hàng đợi ----------
function setRunning(value) {
  running = value;
  $("start").hidden = value;
  $("stop").hidden = !value;
  $("stop").disabled = false;
  $("bar").hidden = !value;
  $("quality").disabled = value;
  for (const button of document.querySelectorAll("[data-pick]")) button.disabled = value;
  for (const row of rows) row.box.disabled = value;
}

let current = null;

async function start() {
  const queue = rows.filter((row) => row.box.checked);
  const folder = safeFolder(list.title);
  let failures = 0;
  let saved = 0;
  let failed = 0;
  let abortReason = "";
  stopping = false;
  setRunning(true);
  for (const row of queue) if (row.state !== "done") setStatus(row, "", "Đang chờ");
  chrome.power.requestKeepAwake("display");

  try {
    for (const [i, row] of queue.entries()) {
      if (stopping) break;
      $("bar").max = queue.length;
      $("bar").value = i;
      showSummary(`Đang tải file ${i + 1}/${queue.length}. Lưu vào thư mục Tải xuống → ${folder}`);
      document.title = `${i + 1}/${queue.length} – ${list.title}`;
      current = row;
      setStatus(row, "active", "Đang mở…");
      row.label.scrollIntoView({ block: "nearest" });

      let result;
      try {
        result = (await saveOne(row.file, folder)) ?? { ok: false, detail: "Trang bị đóng giữa chừng." };
      } catch (error) {
        result = { ok: false, detail: error.message };
      }
      current = null;
      if (stopping) {
        setStatus(row, "", "Đã dừng, chưa tải xong.");
        break;
      }
      if (result.ok) {
        saved++;
        failures = 0;
        row.box.checked = false;
        setStatus(row, "done", `Đã lưu. ${result.detail}`);
        await chrome.storage.local.set({ savedFiles: { ...(await savedFiles()), [row.file.id]: Date.now() } });
      } else {
        failed++;
        setStatus(row, "failed", result.detail);
        if (!result.cancelled && ++failures === MAX_FAILURES_IN_A_ROW) {
          abortReason = ` Tự dừng vì ${failures} file liền bị lỗi.`;
          break;
        }
      }
    }
  } finally {
    chrome.power.releaseKeepAwake();
    await closeWorker();
    for (const row of queue) if (row.status.textContent === "Đang chờ") setStatus(row, "", "");
    setRunning(false);
    $("start").disabled = !rows.some((row) => row.box.checked);
    $("start").textContent = $("start").disabled ? "Bắt đầu tải" : "Tải tiếp phần còn lại";
    const remaining = queue.length - saved - failed;
    showSummary(
      `Đã lưu ${saved} file${failed ? `, lỗi ${failed} file` : ""}${remaining ? `, còn ${remaining} file chưa tải` : ""}.${abortReason} File nằm trong thư mục Tải xuống → ${folder}`,
      failed > 0
    );
    document.title = `Xong – ${list.title}`;
  }
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === "progress" && current && sender.tab?.id === worker?.tabId) current.status.textContent = message.text;
});

$("start").onclick = start;
$("stop").onclick = () => {
  stopping = true;
  $("stop").disabled = true;
  closeWorker();
};
$("quality").onchange = (event) => {
  const { value } = event.target;
  chrome.storage.local.set({ videoQuality: value === "max" ? "max" : Number(value) });
};
document.querySelector(".picks").onclick = ({ target }) => {
  const { pick } = target.dataset;
  if (!pick) return;
  for (const row of rows) {
    row.box.checked = pick === "new" ? row.state !== "done" : pick === row.file.kind && row.state !== "done";
  }
  showSelection();
};
window.addEventListener("beforeunload", (event) => {
  if (running) event.preventDefault();
});

(async () => {
  const key = location.hash.slice(1);
  list = (await chrome.storage.session.get(key))[key];
  if (!list) {
    showSummary("Danh sách này đã hết hạn. Quay lại thư mục trên Google Drive và bấm biểu tượng tiện ích lần nữa.", true);
    $("title").textContent = "Tải cả thư mục";
    document.querySelector(".controls").hidden = true;
    return;
  }
  $("title").textContent = document.title = list.title;
  const { videoQuality = "max" } = await chrome.storage.local.get("videoQuality");
  $("quality").value = String(videoQuality);
  await build();
  showSelection();
})();
