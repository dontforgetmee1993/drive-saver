// Đọc danh sách PDF và video trong trang thư mục đang mở. Drive chỉ nạp 50 dòng một lần nên phải cuộn tới cuối.
(async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const VIDEO_NAME = /\.(mp4|mov|mkv|webm|avi|m4v|wmv|flv|3gp|mpe?g)$/i;

  let cancelled = false;
  const panel = DriveSaverPanel.create(() => (cancelled = true));

  function readFiles() {
    const files = new Map();
    let others = 0;
    const seen = new Set();
    for (const row of document.querySelectorAll('tr[data-id], [role="row"] [data-id], [role="gridcell"][data-id]')) {
      const id = row.dataset.id;
      if (seen.has(id) || !/^[\w-]{20,}$/.test(id) || !row.getClientRects().length) continue;
      const label = (row.querySelector("[data-tooltip]") ?? row).dataset.tooltip?.normalize("NFC") ?? "";
      // Kiểu xem lưới không có tên riêng, chỉ có nhãn, nên bỏ phần loại file ở cuối nhãn.
      const name = (row.querySelector("strong")?.textContent.trim() || label.replace(/ (PDF|Video)$/, "")).normalize("NFC");
      if (!name) continue;
      seen.add(id);
      // Nhãn có dạng "<tên file> <loại>", ví dụ "Buổi 4 Video".
      const type = `${label.startsWith(name) ? label.slice(name.length) : ""} ${row.querySelector("svg title")?.textContent ?? ""}`;
      const kind = /\bPDF\b/.test(type) || /\.pdf$/i.test(name) ? "pdf" : /v[ií]d[eé]o/i.test(type) || VIDEO_NAME.test(name) ? "video" : null;
      if (kind) files.set(id, { id, name, kind });
      else others++;
    }
    return { files: [...files.values()], others };
  }

  function scroller() {
    const row = document.querySelector("tr[data-id], [role='gridcell'][data-id], [role='row'] [data-id]");
    for (let e = row?.parentElement; e; e = e.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 20) return e;
    }
    return null;
  }

  const area = scroller();
  const startTop = area?.scrollTop ?? 0;
  let list = readFiles();
  if (area) {
    let count = -1;
    let height = -1;
    let quietSince = performance.now();
    while (performance.now() - quietSince < 4000) {
      if (cancelled) {
        panel.remove();
        area.scrollTop = startTop;
        return null;
      }
      list = readFiles();
      const total = list.files.length + list.others;
      if (total !== count || area.scrollHeight !== height) {
        count = total;
        height = area.scrollHeight;
        quietSince = performance.now();
      }
      panel.progress("Đang đọc danh sách", `Đã thấy ${list.files.length} PDF và video…`, 0, 0);
      area.scrollTop = area.scrollHeight;
      await sleep(300);
    }
    area.scrollTop = startTop;
  }

  if (!list.files.length) {
    panel.finish("Không thấy PDF hay video nào", "Mở thư mục có chứa file rồi bấm lại. Thư mục con cần mở riêng.", true);
    return null;
  }
  panel.remove();
  return {
    title: document.title.replace(/ [-–] Google Drive$/, "").trim(),
    account: /^\/drive\/u\/(\d+)\//.exec(location.pathname)?.[1] ?? "",
    ...list,
  };
})();
