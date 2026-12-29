// Giao file đã tạo trong trang cho Chrome lưu, rồi chờ ghi xong.
(() => {
  if (globalThis.DriveSaverSave) return;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const send = (message) => chrome.runtime.sendMessage(message);

  async function saveBlob(blob, filename, signal, folder = "") {
    const url = URL.createObjectURL(blob);
    try {
      const { id, error } = await send({ type: "save", url, filename: folder ? `${folder}/${filename}` : filename });
      if (error) throw new Error(`Chrome không lưu được file (${error}).`);
      for (;;) {
        if (signal?.aborted) {
          await send({ type: "cancel-download", id });
          throw signal.reason;
        }
        const download = await send({ type: "download-state", id });
        if (download?.state === "complete") return;
        if (!download || /^USER_/.test(download.error)) throw new DOMException("Đã hủy", "AbortError");
        if (download.state === "interrupted") {
          throw new Error(
            download.error === "FILE_NO_SPACE" ? "Ổ đĩa chứa thư mục Tải xuống đã đầy." : `Chrome không lưu được file (${download.error}).`
          );
        }
        await sleep(400);
      }
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  globalThis.DriveSaverSave = { saveBlob };
})();
