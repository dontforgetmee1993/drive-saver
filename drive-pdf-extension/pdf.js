// Bộ ghi PDF tối giản: mỗi trang là một ảnh. Không dùng thư viện ngoài.
(() => {
  if (globalThis.DrivePdf) return;

  const JPEG_QUALITY = 0.92;
  const A4 = { short: 595.28, long: 841.89 };

  // Nén thẳng trong bộ nhớ. Đi vòng qua Blob/Response với ảnh lớn đôi khi báo "Failed to fetch".
  async function deflate(bytes) {
    const stream = new CompressionStream("deflate");
    const writer = stream.writable.getWriter();
    const written = writer.write(bytes).then(() => writer.close());
    written.catch(() => {}); // lỗi, nếu có, được báo ở vòng đọc bên dưới

    const chunks = [];
    let size = 0;
    const reader = stream.readable.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
    }
    await written;

    const out = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return out;
  }

  async function toJpeg(canvas) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
    return blob && new Uint8Array(await blob.arrayBuffer());
  }

  // Bỏ kênh alpha; nếu trang chỉ có màu xám thì lưu 1 kênh cho nhẹ.
  function toSamples(rgba) {
    const pixels = rgba.length / 4;
    let gray = true;
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i] !== rgba[i + 1] || rgba[i] !== rgba[i + 2]) {
        gray = false;
        break;
      }
    }
    const out = new Uint8Array(gray ? pixels : pixels * 3);
    if (gray) {
      for (let i = 0; i < pixels; i++) out[i] = rgba[i * 4];
    } else {
      for (let i = 0, j = 0; i < rgba.length; i += 4) {
        out[j++] = rgba[i];
        out[j++] = rgba[i + 1];
        out[j++] = rgba[i + 2];
      }
    }
    return { gray, bytes: out };
  }

  // Trang chữ thường nhẹ hơn khi nén không mất dữ liệu, trang ảnh/scan thì JPEG nhẹ hơn: chọn bản nhỏ hơn.
  async function encodeImage(img) {
    const width = img.naturalWidth;
    const height = img.naturalHeight;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0);

    const samples = toSamples(ctx.getImageData(0, 0, width, height).data);
    const [lossless, jpeg] = await Promise.all([
      deflate(samples.bytes),
      toJpeg(canvas),
    ]);
    canvas.width = canvas.height = 0;

    if (jpeg && jpeg.length < lossless.length) {
      return { width, height, data: jpeg, filter: "DCTDecode", colorSpace: "DeviceRGB" };
    }
    return {
      width,
      height,
      data: lossless,
      filter: "FlateDecode",
      colorSpace: samples.gray ? "DeviceGray" : "DeviceRGB",
    };
  }

  function utf16Hex(text) {
    let hex = "FEFF";
    for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16).padStart(4, "0");
    return `<${hex.toUpperCase()}>`;
  }

  function build(pages, title) {
    const encoder = new TextEncoder();
    const parts = [];
    const offsets = [];
    let length = 0;

    const push = (part) => {
      const chunk = typeof part === "string" ? encoder.encode(part) : part;
      parts.push(chunk);
      length += chunk.length;
    };
    const object = (id, ...body) => {
      offsets[id] = length;
      push(`${id} 0 obj\n`);
      body.forEach(push);
      push("\nendobj\n");
    };

    push("%PDF-1.4\n");
    push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    // Mỗi trang dùng 3 object: Page, Contents, Image; bắt đầu từ object số 4.
    const pageId = (i) => 4 + i * 3;
    object(1, "<< /Type /Catalog /Pages 2 0 R >>");
    object(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(" ")}] >>`);
    object(3, `<< /Title ${utf16Hex(title)} /Producer (Drive Saver) >>`);

    pages.forEach((page, i) => {
      const id = pageId(i);
      // Kích thước gốc không có trong ảnh, nên quy chiều ngang về khổ A4 dọc hoặc ngang.
      const w = page.width > page.height ? A4.long : A4.short;
      const h = (w * page.height) / page.width;
      const size = `${w.toFixed(2)} ${h.toFixed(2)}`;
      const content = `q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} 0 0 cm /Im0 Do Q`;
      object(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${size}] /Contents ${id + 1} 0 R /Resources << /XObject << /Im0 ${id + 2} 0 R >> >> >>`);
      object(id + 1, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
      object(
        id + 2,
        `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /${page.colorSpace} /BitsPerComponent 8 /Filter /${page.filter} /Length ${page.data.length} >>\nstream\n`,
        page.data,
        "\nendstream"
      );
    });

    const xref = length;
    const total = offsets.length;
    push(`xref\n0 ${total}\n0000000000 65535 f \n`);
    for (let id = 1; id < total; id++) push(`${String(offsets[id]).padStart(10, "0")} 00000 n \n`);
    push(`trailer\n<< /Size ${total} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

    return new Blob(parts, { type: "application/pdf" });
  }

  globalThis.DrivePdf = { encodeImage, build };
})();
