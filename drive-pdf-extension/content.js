(() => {
  // Isolated world được giữ lại giữa các lần bấm, nên dùng cờ này để không chạy chồng.
  if (globalThis.__driveSaverRunning) return { ok: false, detail: "Đang tải một file khác." };
  globalThis.__driveSaverRunning = true;

  const IMAGE_TIMEOUT = 20000; // chờ một trang hiện ra
  const SHARP_TIMEOUT = 8000; // chờ thêm bản nét sau khi đã có bản mờ
  const ZOOM_IN = /^(phóng to|zoom in|agrandir|zoom avant|vergrößern|heranzoomen|acercar|ampliar|aumentar zoom|mais zoom|ingrandisci|увеличить|拡大|放大|확대|perbesar|ซูมเข้า)/i;
  const ZOOM_OUT = /^(thu nhỏ|zoom out|réduire|zoom arrière|verkleinern|herauszoomen|alejar|reducir|diminuir|reduzir|menos zoom|riduci|уменьшить|縮小|缩小|축소|perkecil|ซูมออก)/i;

  class Cancelled extends Error {}
  let cancelled = false;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const isPageImage = (img) => img.src.startsWith("blob:") && img.naturalWidth > 0;

  // ---------- Tìm các trang trong trình xem ----------
  // Tên class của Drive bị làm rối và có thể đổi, nên dựa vào cấu trúc:
  // vùng cuộn > ... > nhiều khung trang cùng class > ảnh blob.
  function scrollParent(element) {
    for (let e = element.parentElement; e && e !== document.body; e = e.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(e).overflowY)) return e;
    }
    return document.scrollingElement;
  }

  const sameClassSiblings = (e) =>
    [...e.parentElement.children].filter((s) => s.tagName === e.tagName && s.className === e.className);

  function findViewer() {
    const img = [...document.images]
      .filter((i) => isPageImage(i) && i.clientWidth > 0 && i.checkVisibility?.() !== false)
      .sort((a, b) => b.clientWidth - a.clientWidth)[0];
    if (!img) return null;

    const scroller = scrollParent(img);
    let frame = img.parentElement;
    for (let e = img.parentElement; e && e !== scroller && e.parentElement; e = e.parentElement) {
      if (sameClassSiblings(e).length > 1) frame = e;
    }
    const { parentElement: list, className, tagName } = frame;
    return {
      scroller,
      pages: () => [...list.children].filter((c) => c.tagName === tagName && c.className === className),
    };
  }

  const pageImage = (page) =>
    [...page.querySelectorAll("img")].filter(isPageImage).sort((a, b) => b.naturalWidth - a.naturalWidth)[0];

  // ---------- Phóng to để Drive tải ảnh 1600px thay vì 800px ----------
  // Drive có chỗ dùng dấu tiếng Việt dạng tách rời (NFD), phải chuẩn hóa mới so khớp được.
  const label = (b) => (b.getAttribute("aria-label") || b.dataset.tooltip || "").normalize("NFC").trim();

  function findButton(pattern) {
    return [...document.querySelectorAll("button, [role=button]")].find(
      (b) => b.offsetWidth > 0 && pattern.test(label(b))
    );
  }

  function press(button) {
    const options = { bubbles: true, cancelable: true, view: window, button: 0 };
    button.dispatchEvent(new MouseEvent("mousedown", options));
    button.dispatchEvent(new MouseEvent("mouseup", options));
    button.click();
  }

  async function zoomForSharpness(viewer) {
    const width = () => viewer.pages()[0]?.clientWidth ?? 0;
    let presses = 0;
    while (width() <= 800 && presses < 10) {
      const button = findButton(ZOOM_IN);
      if (!button) break;
      const before = width();
      press(button);
      await sleep(400);
      if (width() <= before) break;
      presses++;
    }
    return async () => {
      for (; presses > 0; presses--) {
        const button = findButton(ZOOM_OUT);
        if (!button) return;
        press(button);
        await sleep(150);
      }
    };
  }

  // ---------- Chụp ----------
  function checkCancelled() {
    if (cancelled) throw new Cancelled();
  }

  // Chrome ngừng vẽ tab ẩn nên Drive không tải trang mới: tạm dừng tới khi tab hiện lại.
  async function waitUntilVisible(panel) {
    if (!document.hidden) return false;
    panel.progress("Đang tạm dừng", "Mở lại tab này để tiếp tục.", 0, 0);
    while (document.hidden) {
      checkCancelled();
      await sleep(300);
    }
    return true;
  }

  async function loadPage(page, scroller, sharpTimeout, panel) {
    page.scrollIntoView({ block: "start", behavior: "instant" });
    let start = performance.now();
    let firstSeen = 0;
    let lastNudge = start;
    for (;;) {
      checkCancelled();
      if (await waitUntilVisible(panel)) {
        start = lastNudge = performance.now();
        firstSeen = 0;
      }
      const now = performance.now();
      const img = pageImage(page);
      if (img) {
        firstSeen ||= now;
        const sharp = img.naturalWidth >= Math.min(1600, page.clientWidth);
        if (sharp || now - firstSeen > sharpTimeout) return { img, sharp };
      } else if (now - start > IMAGE_TIMEOUT) {
        return null;
      }
      if (now - lastNudge > 3000) {
        // Nhích nhẹ để trình xem xét lại trang nào đang hiển thị.
        lastNudge = now;
        scroller.scrollTop += 40;
        await sleep(100);
        page.scrollIntoView({ block: "start", behavior: "instant" });
      }
      await sleep(60);
    }
  }

  async function capture(viewer, panel) {
    const results = [];
    let blurryStreak = 0;

    const grab = async (index, label) => {
      const pages = viewer.pages();
      panel.progress(label, `Trang ${index + 1} / ${pages.length}`, index, pages.length);
      // Nếu nhiều trang liền không có bản nét thì file vốn chỉ có vậy, khỏi chờ lâu.
      const loaded = await loadPage(pages[index], viewer.scroller, blurryStreak >= 3 ? 1000 : SHARP_TIMEOUT, panel);
      if (!loaded) return;
      blurryStreak = loaded.sharp ? 0 : blurryStreak + 1;
      const encoded = await DrivePdf.encodeImage(loaded.img);
      if (!results[index] || encoded.width > results[index].width) results[index] = encoded;
    };

    // Đếm lại mỗi vòng, phòng khi Drive thêm khung trang trong lúc cuộn.
    for (let i = 0; i < viewer.pages().length; i++) await grab(i, "Đang chụp từng trang");

    const total = viewer.pages().length;
    for (let i = 0; i < total; i++) if (!results[i]) await grab(i, "Đang thử lại trang lỗi");

    const missing = [];
    for (let i = 0; i < total; i++) if (!results[i]) missing.push(i + 1);
    return { pages: results.filter(Boolean), missing, total };
  }

  // ---------- Lưu file ----------
  function documentTitle() {
    const raw =
      document.querySelector('meta[itemprop="name"]')?.content ||
      document.querySelector('meta[property="og:title"]')?.content ||
      document.title.replace(/ [-–] Google Drive$/, "") ||
      "tai-lieu";
    return raw.replace(/\.pdf$/i, "").trim() || "tai-lieu";
  }

  const formatSize = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;

  // Trang tải cả thư mục đặt sẵn { folder } ở đây; tải lẻ thì để trống.
  const batch = globalThis.__driveSaverBatch;

  // Trả về { ok, detail } hoặc { cancelled }.
  async function run() {
    const controller = new AbortController();
    const panel = DriveSaverPanel.create(() => {
      cancelled = true;
      controller.abort();
    }, Boolean(batch));
    const fail = (heading, detail) => {
      panel.finish(heading, detail, true);
      return { ok: false, detail: `${heading}. ${detail}` };
    };
    let restoreZoom = async () => {};
    let viewer = null;
    let startTop = 0;
    try {
      if (!/(^|\.)(drive|docs)\.google\.com$/.test(location.hostname)) {
        return fail("Không phải Google Drive", "Mở file PDF hoặc video trên drive.google.com rồi bấm lại biểu tượng tiện ích.");
      }

      panel.progress("Đang tìm tài liệu", "Chờ trang đầu tiên hiện ra…", 0, 0);
      const deadline = performance.now() + 15000;
      while (!(viewer = findViewer()) && performance.now() < deadline) {
        checkCancelled();
        await sleep(250);
      }
      if (!viewer) {
        return fail("Không thấy PDF hay video nào", "Mở file ở chế độ xem trước, chờ nội dung hiện ra rồi bấm lại.");
      }

      startTop = viewer.scroller.scrollTop;
      const title = documentTitle();
      restoreZoom = await zoomForSharpness(viewer);
      const { pages, missing, total } = await capture(viewer, panel);
      if (!pages.length) throw new Error("Drive không tải được trang nào.");

      panel.progress("Đang ghép PDF", `${pages.length} trang`, 0, 0);
      const pdf = DrivePdf.build(pages, title);
      const name = title.replace(/[\\/:*?"<>|~\p{Cc}\p{Cf}]/gu, "_").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 150);
      await DriveSaverSave.saveBlob(pdf, `${name || "tai-lieu"}.pdf`, controller.signal, batch?.folder);

      if (missing.length) {
        return fail(
          `Đã lưu, nhưng thiếu ${missing.length} trang`,
          `Có ${pages.length}/${total} trang. Thiếu trang: ${missing.join(", ")}. Tải lại trang web rồi thử lại.`
        );
      }
      const width = Math.min(...pages.map((p) => p.width));
      const detail = `${pages.length} trang, ${formatSize(pdf.size)}, ảnh rộng ${width}px.`;
      panel.finish("Đã lưu PDF", detail);
      return { ok: true, detail };
    } catch (error) {
      if (error instanceof Cancelled || error.name === "AbortError") {
        panel.remove();
        return { ok: false, cancelled: true, detail: "Đã hủy." };
      }
      console.error("[Drive Saver]", error);
      return fail("Có lỗi xảy ra", error.message || String(error));
    } finally {
      await restoreZoom();
      if (viewer) viewer.scroller.scrollTop = startTop;
      globalThis.__driveSaverRunning = false;
    }
  }

  return run();
})();
