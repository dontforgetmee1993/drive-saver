// Chạy trong trang Drive từ lúc bắt đầu tải. Khi trình phát hỏi Drive danh sách luồng video,
// giữ lại câu trả lời để dùng lúc người dùng bấm biểu tượng. Không gửi thêm yêu cầu nào.
(() => {
  const PLAYBACK = /\/drive\/media\/([\w-]+)\/playback\b/;
  const responses = new Map();
  Object.defineProperty(window, "__driveSaverVideos", { value: responses });

  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    const id = PLAYBACK.exec(String(url))?.[1];
    if (id) {
      this.addEventListener("load", () => {
        if (this.status !== 200) return;
        const isText = this.responseType === "" || this.responseType === "text";
        responses.set(id, isText ? this.responseText : this.response);
      });
    }
    return open.call(this, method, url, ...rest);
  };
})();
