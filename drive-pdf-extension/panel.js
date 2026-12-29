// Bảng tiến trình ở góc dưới bên phải trang, dùng chung cho PDF và video.
(() => {
  if (globalThis.DriveSaverPanel) return;

  const STYLE = `
    .box { width: 320px; box-sizing: border-box; padding: 16px; border-radius: 12px; background: #fff; color: #1f1f1f;
           font: 14px/1.45 "Google Sans", Roboto, Arial, sans-serif; box-shadow: 0 4px 24px rgba(0,0,0,.35); }
    .title { font-weight: 600; margin-bottom: 4px; }
    .text { color: #444746; overflow-wrap: anywhere; }
    progress { width: 100%; height: 6px; margin: 12px 0 0; accent-color: #0b57d0; display: block; }
    .row { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
    button { font: inherit; font-weight: 500; padding: 6px 14px; border: 0; border-radius: 16px; background: #e8f0fe;
             color: #0b57d0; cursor: pointer; }
    button:hover { background: #d3e3fd; }
    button:focus-visible { outline: 2px solid #0b57d0; outline-offset: 2px; }
    .quality { margin-right: auto; }
    .menu { margin-top: 12px; padding-top: 12px; border-top: 1px solid #e0e2e6; }
    .menu p { margin: 0 0 8px; color: #444746; font-size: 13px; }
    .menu button { display: flex; justify-content: space-between; width: 100%; padding: 8px 12px; border-radius: 8px;
                   background: none; color: #1f1f1f; font-weight: 400; }
    .menu button:hover { background: #f0f4f9; }
    .menu button[aria-checked="true"] { background: #e8f0fe; color: #0b57d0; font-weight: 500; }
    .error .title { color: #b3261e; }
    [hidden] { display: none !important; }
  `;

  function element(tag, className, text = "") {
    const e = document.createElement(tag);
    e.className = className;
    e.textContent = text;
    return e;
  }

  // batch: báo thêm tiến độ về trang tải cả thư mục, tối đa 2 lần mỗi giây.
  let lastReport = 0;
  function report(heading, detail) {
    const now = performance.now();
    if (now - lastReport < 500) return;
    lastReport = now;
    chrome.runtime.sendMessage({ type: "progress", text: `${heading}: ${detail}` }).catch(() => {});
  }

  function create(onCancel, batch = false) {
    document.getElementById("drive-saver")?.remove();
    const host = document.createElement("div");
    host.id = "drive-saver";
    host.style.cssText = "position:fixed;right:24px;bottom:24px;z-index:2147483647";
    const root = host.attachShadow({ mode: "open" });

    const box = element("div", "box");
    const title = element("div", "title");
    title.setAttribute("role", "status");
    const text = element("div", "text");
    const bar = document.createElement("progress");
    const row = element("div", "row");
    const quality = element("button", "quality");
    quality.hidden = true;
    const button = element("button", "main", "Hủy");
    const menu = element("div", "menu");
    menu.hidden = true;
    row.append(quality, button);
    box.append(title, text, bar, row, menu);
    root.append(element("style", "", STYLE), box);
    document.body.append(host);

    const toggleMenu = (open) => {
      menu.hidden = !open;
      quality.setAttribute("aria-expanded", String(open));
    };
    quality.onclick = () => toggleMenu(menu.hidden);

    let running = null;
    const setRunning = (value) => {
      if (running === value) return;
      running = value;
      bar.hidden = !value;
      button.textContent = value ? "Hủy" : "Đóng";
      button.disabled = false;
      button.onclick = value
        ? () => {
            button.disabled = true;
            onCancel();
          }
        : () => host.remove();
    };
    setRunning(true);

    return {
      progress(heading, detail, done, total) {
        setRunning(true);
        if (batch) report(heading, detail);
        box.classList.remove("error");
        title.textContent = heading;
        text.textContent = detail;
        if (total) {
          bar.max = total;
          bar.value = done;
        } else {
          bar.removeAttribute("value");
        }
      },
      finish(heading, detail, isError = false) {
        setRunning(false);
        title.textContent = heading;
        text.textContent = detail;
        box.classList.toggle("error", isError);
      },
      // items: [{ label, detail, selected }]
      qualities(current, items, onPick) {
        quality.hidden = false;
        quality.textContent = `Chất lượng: ${current}`;
        toggleMenu(false);
        const list = element("div", "");
        list.setAttribute("role", "radiogroup");
        list.setAttribute("aria-label", "Chất lượng video");
        items.forEach((item, i) => {
          const choice = element("button", "");
          choice.setAttribute("role", "radio");
          choice.setAttribute("aria-checked", String(item.selected));
          choice.append(element("span", "", item.label), element("span", "", item.detail));
          choice.onclick = () => onPick(i);
          list.append(choice);
        });
        menu.replaceChildren(element("p", "", "Chọn để tải lại ngay ở mức đó và dùng cho các lần sau."), list);
      },
      remove: () => host.remove(),
    };
  }

  globalThis.DriveSaverPanel = { create };
})();
