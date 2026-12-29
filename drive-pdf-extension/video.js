// Tải video theo từng đoạn nhỏ giống trình phát. Tải một mạch cả file thì Google bóp còn khoảng 80 KB/giây.
// Dữ liệu ghi thẳng ra vùng tạm trên ổ đĩa (OPFS) nên không giới hạn bởi bộ nhớ.
(() => {
  if (globalThis.DriveSaverVideo) return;

  const CHUNK = 4 * 1024 * 1024; // đoạn lớn hơn (16 MB) bắt đầu bị bóp băng thông
  const CHUNK_TIMEOUT = 60000;
  const ATTEMPTS = 6;
  const TEMP_PREFIX = "drive-saver-";

  // Máy chủ từ chối bản này: có thể thử bản khác. Các lỗi còn lại (mạng, ổ đĩa) thì không tự hạ chất lượng.
  class Refused extends Error {}

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const formatSize = (bytes) =>
    bytes >= 1073741824 ? `${(bytes / 1073741824).toFixed(2)} GB` : `${(bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0)} MB`;
  const nameOf = (option) => `${option.quality}p`;

  // ---------- Vùng tạm ----------
  // Mỗi lần tải giữ một khóa cùng tên thư mục, nên thư mục không có khóa là của lần tải đã bỏ dở.
  async function removeStaleTemp(root) {
    for await (const name of root.keys()) {
      if (!name.startsWith(TEMP_PREFIX)) continue;
      await navigator.locks.request(name, { ifAvailable: true }, async (lock) => {
        if (lock) await root.removeEntry(name, { recursive: true }).catch(() => {});
      });
    }
  }

  async function withTempFolder(work) {
    const root = await navigator.storage.getDirectory();
    await removeStaleTemp(root);
    const name = TEMP_PREFIX + crypto.randomUUID();
    return navigator.locks.request(name, async () => {
      const folder = await root.getDirectoryHandle(name, { create: true });
      try {
        return await work(folder);
      } finally {
        await root.removeEntry(name, { recursive: true }).catch((e) => console.warn("[Drive Saver] Chưa dọn được file tạm:", e));
      }
    });
  }

  // ---------- Tải ----------
  // Bình thường không cần cookie. Nếu Google trả 403 thì thử lại kèm phiên đăng nhập của trình duyệt.
  let credentials = "same-origin";

  // Trả về null khi đã qua hết file.
  async function fetchChunk(url, start, signal) {
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await fetch(url, {
          credentials,
          headers: { Range: `bytes=${start}-${start + CHUNK - 1}` },
          signal: AbortSignal.any([signal, AbortSignal.timeout(CHUNK_TIMEOUT)]),
        });
        if (response.status === 416 && start > 0) return null;
        if (response.status === 403 && credentials !== "include") {
          credentials = "include";
          attempt--;
          continue;
        }
        if ([401, 403, 404, 410].includes(response.status)) throw new Refused(`HTTP ${response.status}`);
        if (response.status !== 206) throw new Error(`HTTP ${response.status}`);
        return await response.arrayBuffer();
      } catch (error) {
        if (signal.aborted || error instanceof Refused) throw error;
        if (attempt >= ATTEMPTS) throw new Error(`Mất kết nối khi đang tải (${error.message}). Kiểm tra mạng rồi bấm lại.`);
        await sleep(Math.min(attempt * 1500, 6000));
      }
    }
  }

  async function fetchFile(file, folder, name, signal, onBytes) {
    const handle = await folder.getFileHandle(name, { create: true });
    const writer = await handle.createWritable();
    let size = 0;
    try {
      // Biết trước dung lượng thì dừng đúng chỗ, không thì tải tới khi máy chủ báo hết.
      while (!file.exactSize || size < file.exactSize) {
        const chunk = await fetchChunk(file.url, size, signal);
        if (!chunk?.byteLength) break;
        await writer.write(chunk);
        size += chunk.byteLength;
        onBytes(chunk.byteLength);
      }
      if (!size || (file.exactSize && size !== file.exactSize)) throw new Error("Dữ liệu tải về bị thiếu. Bấm lại để thử lần nữa.");
      await writer.close();
    } catch (error) {
      await writer.abort().catch(() => {});
      throw error;
    }
    return handle.getFile();
  }

  async function saveOption(option, { filename, folder }, note, panel, signal) {
    return withTempFolder(async (temp) => {
      let done = 0;
      const report = (bytes) => {
        done += bytes;
        const total = Math.max(option.size, done);
        const detail = `${nameOf(option)}, ${formatSize(done)} / khoảng ${formatSize(total)}. Giữ tab này mở.${note}`;
        panel.progress("Đang tải video", detail, done, total);
      };
      report(0);

      const files = [];
      for (const [i, file] of option.files.entries()) files.push(await fetchFile(file, temp, `${i}.mp4`, signal, report));

      panel.progress("Đang lưu video", `${nameOf(option)}, ${formatSize(done)}. Giữ tab này mở.${note}`, 0, 0);
      const parts = files.length > 1 ? await DriveSaverMux.mux(files) : files;
      const blob = new Blob(parts, { type: "video/mp4" });
      signal.throwIfAborted();
      await DriveSaverSave.saveBlob(blob, filename, signal, folder);
      const detail = `${nameOf(option)} (${option.width}×${option.height}), ${formatSize(blob.size)}.${note}`;
      panel.finish("Đã lưu video", detail);
      return { ok: true, detail };
    });
  }

  // ---------- Chất lượng ----------
  // Lưu "max" hoặc một mức tối đa như 720. options đã xếp từ nét nhất đến thấp nhất.
  function optionFor(options, preference) {
    if (preference === "max") return 0;
    const index = options.findIndex((option) => option.quality <= preference);
    return index < 0 ? options.length - 1 : index;
  }

  // job: { options, filename, folder?, batch? }. Trả về { ok, detail } hoặc { cancelled } của lần tải cuối.
  async function run(job) {
    const { options, batch } = job;
    if (globalThis.__driveSaverRunning) return { ok: false, detail: "Đang tải một file khác." };
    globalThis.__driveSaverRunning = true;

    let controller = null;
    let queued = null;
    const panel = DriveSaverPanel.create(() => controller?.abort(), batch);

    const showQualities = (selected) =>
      panel.qualities(
        selected === 0 ? "Cao nhất" : nameOf(options[selected]),
        options.map((option, i) => ({
          label: i === 0 ? `Cao nhất (${nameOf(option)})` : nameOf(option),
          detail: `khoảng ${formatSize(option.size)}`,
          selected: i === selected,
        })),
        (picked) => {
          chrome.storage.local.set({ videoQuality: picked === 0 ? "max" : options[picked].quality });
          showQualities(picked);
          queued = picked;
          // Đang tải thì dừng bản cũ, vòng lặp bên dưới sẽ tải bản mới. Đã xong thì bắt đầu lại.
          if (globalThis.__driveSaverRunning) controller.abort();
          else downloadQueued();
        }
      );

    async function download(start) {
      controller = new AbortController();
      const { signal } = controller;
      let note = "";
      try {
        for (const option of options.slice(start)) {
          try {
            return await saveOption(option, job, note, panel, signal);
          } catch (error) {
            if (!(error instanceof Refused || error instanceof DriveSaverMux.FormatError)) throw error;
            console.warn(`[Drive Saver] Không lấy được bản ${nameOf(option)}:`, error);
            note = ` Không lấy được bản ${nameOf(option)} nên lấy bản thấp hơn.`;
          }
        }
        throw new Error("Link có thể đã hết hạn. Tải lại trang (F5) rồi bấm lại.");
      } catch (error) {
        if (signal.aborted || error.name === "AbortError") {
          if (queued === null) panel.remove();
          return { ok: false, cancelled: true, detail: "Đã hủy." };
        } else {
          console.warn("[Drive Saver]", error);
          const message =
            error.name === "QuotaExceededError"
              ? `Không đủ chỗ cho file tạm trên ổ chứa Chrome (cần khoảng ${formatSize(options[start].size)}). Dọn bớt ổ đĩa hoặc chọn chất lượng thấp hơn.`
              : error.message;
          panel.finish("Không tải được video", message, true);
          return { ok: false, detail: message };
        }
      }
    }

    async function downloadQueued() {
      globalThis.__driveSaverRunning = true;
      let result;
      try {
        while (queued !== null) {
          const next = queued;
          queued = null;
          result = await download(next);
        }
        return result;
      } finally {
        globalThis.__driveSaverRunning = false;
      }
    }

    const { videoQuality = "max" } = await chrome.storage.local.get("videoQuality");
    queued = optionFor(options, videoQuality);
    if (!batch) showQualities(queued);
    return downloadQueued();
  }

  globalThis.DriveSaverVideo = { run };
})();
