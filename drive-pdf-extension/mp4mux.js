// Ghép một luồng hình và một luồng tiếng (MP4 chia mảnh) thành một file MP4 thường, không nén lại.
// Mục lục (moov) đặt ở đầu file; dữ liệu hình/tiếng được dùng lại nguyên vẹn.
(() => {
  if (globalThis.DriveSaverMux) return;

  const HEADER = 8;
  const NOT_SYNC = 0x10000; // cờ sample_is_non_sync_sample

  const MAX_UINT32 = 0xffffffff;

  class FormatError extends Error {}
  const fail = (message) => {
    throw new FormatError(`MP4: ${message}`);
  };

  // ---------- Đọc ----------
  // Chỉ đọc phần mục lục vào bộ nhớ; dữ liệu hình/tiếng để nguyên trên ổ đĩa.
  async function read(file, start, length) {
    if (start < 0 || start + length > file.size) fail("file bị cắt ngang");
    return new Uint8Array(await file.slice(start, start + length).arrayBuffer());
  }

  function concat(arrays) {
    const out = new Uint8Array(arrays.reduce((sum, a) => sum + a.length, 0));
    let at = 0;
    for (const a of arrays) {
      out.set(a, at);
      at += a.length;
    }
    return out;
  }

  const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const typeAt = (bytes, at) => String.fromCharCode(...bytes.subarray(at + 4, at + 8));

  function boxHeader(bytes, at, limit) {
    const view = viewOf(bytes);
    let size = view.getUint32(at);
    let header = HEADER;
    if (size === 1) {
      size = Number(view.getBigUint64(at + 8));
      header = 16;
    } else if (size === 0) {
      size = limit;
    }
    if (size < header) fail("hộp có kích thước sai");
    return { type: typeAt(bytes, at), size, header };
  }

  // Các hộp con của một hộp đã nằm gọn trong bộ nhớ. "bytes" gồm cả phần đầu hộp.
  function children(bytes, start = HEADER) {
    const out = [];
    for (let at = start; at + HEADER <= bytes.length; ) {
      const { type, size } = boxHeader(bytes, at, bytes.length - at);
      if (at + size > bytes.length) fail(`hộp ${type} vượt quá hộp cha`);
      out.push({ type, bytes: bytes.subarray(at, at + size) });
      at += size;
    }
    return out;
  }

  const find = (bytes, type) => children(bytes).find((c) => c.type === type)?.bytes;
  const need = (bytes, type) => find(bytes, type) ?? fail(`thiếu hộp ${type}`);

  function readFragment(file, moof, moofStart, defaults, track) {
    const trafs = children(moof).filter((c) => c.type === "traf");
    if (trafs.length !== 1) fail("mảnh chứa nhiều hơn một luồng");
    const traf = trafs[0].bytes;

    const tfhd = need(traf, "tfhd");
    const head = viewOf(tfhd);
    const headFlags = head.getUint32(8) & 0xffffff;
    let at = 16;
    let base = moofStart;
    let { duration, size, flags } = defaults;
    if (headFlags & 0x1) (base = Number(head.getBigUint64(at))), (at += 8);
    if (headFlags & 0x2) at += 4;
    if (headFlags & 0x8) (duration = head.getUint32(at)), (at += 4);
    if (headFlags & 0x10) (size = head.getUint32(at)), (at += 4);
    if (headFlags & 0x20) flags = head.getUint32(at);

    const tfdt = find(traf, "tfdt");
    if (tfdt) {
      const view = viewOf(tfdt);
      const time = tfdt[8] === 1 ? Number(view.getBigUint64(12)) : view.getUint32(12);
      const gap = time - track.time;
      if (gap !== 0) {
        // Hở giữa hai mảnh: kéo dài khung trước để hình và tiếng không lệch nhau.
        if (gap < 0 || !track.durations.length) fail("mốc thời gian không liên tục");
        track.durations[track.durations.length - 1] += gap;
        track.time = time;
      }
    }

    let next = null;
    for (const { type, bytes } of children(traf)) {
      if (type !== "trun") continue;
      const view = viewOf(bytes);
      const runFlags = view.getUint32(8) & 0xffffff;
      const signed = bytes[8] >= 1;
      const count = view.getUint32(12);
      let p = 16;
      let offset = next;
      if (runFlags & 0x1) (offset = base + view.getInt32(p)), (p += 4);
      if (offset === null) fail("không rõ vị trí dữ liệu");
      let firstFlags = null;
      if (runFlags & 0x4) (firstFlags = view.getUint32(p)), (p += 4);

      const startTime = track.time;
      let length = 0;
      for (let i = 0; i < count; i++) {
        let sampleDuration = duration;
        let sampleSize = size;
        let sampleFlags = i === 0 && firstFlags !== null ? firstFlags : flags;
        let shift = 0;
        if (runFlags & 0x100) (sampleDuration = view.getUint32(p)), (p += 4);
        if (runFlags & 0x200) (sampleSize = view.getUint32(p)), (p += 4);
        if (runFlags & 0x400) (sampleFlags = view.getUint32(p)), (p += 4);
        if (runFlags & 0x800) (shift = signed ? view.getInt32(p) : view.getUint32(p)), (p += 4);
        track.durations.push(sampleDuration);
        track.sizes.push(sampleSize);
        track.shifts.push(shift);
        if (!(sampleFlags & NOT_SYNC)) track.syncs.push(track.sizes.length);
        track.time += sampleDuration;
        length += sampleSize;
      }
      next = offset + length;
      if (count) {
        if (offset < 0 || offset + length > file.size) fail("dữ liệu bị thiếu");
        track.chunks.push({ time: startTime / track.timescale, samples: count, length, data: file.slice(offset, offset + length) });
      }
    }
  }

  async function readTrack(file) {
    const track = { time: 0, durations: [], sizes: [], shifts: [], syncs: [], chunks: [] };
    let defaults = null;

    for (let at = 0; at < file.size; ) {
      const peek = await read(file, at, Math.min(16, file.size - at));
      if (peek.length < HEADER) fail("file bị cắt ngang");
      const { type, size } = boxHeader(peek, 0, file.size - at);
      if (type === "moov") {
        const moov = await read(file, at, size);
        const traks = children(moov).filter((c) => c.type === "trak");
        if (traks.length !== 1) fail("cần đúng một luồng mỗi file");
        track.mvhd = need(moov, "mvhd");
        track.trak = traks[0].bytes;
        track.timescale = timing(need(need(track.trak, "mdia"), "mdhd")).timescale;
        const trex = viewOf(need(need(moov, "mvex"), "trex"));
        defaults = { duration: trex.getUint32(20), size: trex.getUint32(24), flags: trex.getUint32(28) };
      } else if (type === "moof") {
        if (!defaults) fail("thiếu moov");
        readFragment(file, await read(file, at, size), at, defaults, track);
      }
      at += size;
      if (at > file.size) fail("file bị cắt ngang");
    }
    if (!track.chunks.length) fail("không có dữ liệu");
    return track;
  }

  // ---------- Ghi ----------
  function box(type, ...contents) {
    const body = concat(contents);
    const out = new Uint8Array(HEADER + body.length);
    viewOf(out).setUint32(0, out.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, HEADER);
    return out;
  }

  function uint32s(values) {
    const out = new Uint8Array(values.length * 4);
    const view = viewOf(out);
    values.forEach((value, i) => view.setUint32(i * 4, value));
    return out;
  }

  function uint64s(values) {
    const out = new Uint8Array(values.length * 8);
    const view = viewOf(out);
    values.forEach((value, i) => view.setBigUint64(i * 8, BigInt(value)));
    return out;
  }

  const table = (type, values, version = 0) => box(type, uint32s([version << 24]), uint32s(values));

  function runLengths(values) {
    const runs = [];
    let previous;
    let count = 0;
    for (const value of values) {
      if (count && value === previous) {
        count++;
      } else {
        if (count) runs.push(count, previous);
        previous = value;
        count = 1;
      }
    }
    if (count) runs.push(count, previous);
    return runs;
  }

  // mvhd và mdhd có cùng cách đặt timescale/duration.
  function timing(bytes) {
    const at = bytes[8] === 1 ? 28 : 20;
    return { at, timescale: viewOf(bytes).getUint32(at) };
  }

  function writeDuration(view, at, version, duration) {
    if (version === 1) view.setBigUint64(at, BigInt(duration));
    else view.setUint32(at, duration);
  }

  function withTiming(bytes, duration) {
    const out = bytes.slice();
    writeDuration(viewOf(out), timing(out).at + 4, out[8], duration);
    return out;
  }

  function withTrackHeader(bytes, id, duration) {
    const out = bytes.slice();
    const view = viewOf(out);
    const long = out[8] === 1;
    view.setUint32(long ? 28 : 20, id);
    writeDuration(view, long ? 36 : 28, out[8], duration);
    return out;
  }

  // Độ dài trong elst tính theo timescale của phim, mà hai file gốc có timescale khác nhau.
  function withEdits(edts, scale) {
    const out = edts.slice();
    const elst = need(out, "elst");
    if (elst[8] !== 0) fail("danh sách cắt không hỗ trợ");
    const view = viewOf(elst);
    for (let i = 0; i < view.getUint32(12); i++) {
      view.setUint32(16 + i * 12, Math.round(view.getUint32(16 + i * 12) * scale));
    }
    return out;
  }

  function sampleTable(track, offsets, large) {
    const stbl = need(need(need(track.trak, "mdia"), "minf"), "stbl");
    const stts = runLengths(track.durations);
    const stsc = [];
    track.chunks.forEach(({ samples }, i) => {
      if (!i || samples !== track.chunks[i - 1].samples) stsc.push(i + 1, samples, 1);
    });

    const boxes = [need(stbl, "stsd"), table("stts", [stts.length / 2].concat(stts))];
    if (track.shifts.some((shift) => shift !== 0)) {
      const ctts = runLengths(track.shifts);
      boxes.push(table("ctts", [ctts.length / 2].concat(ctts), 1));
    }
    if (track.syncs.length !== track.sizes.length) {
      boxes.push(table("stss", [track.syncs.length].concat(track.syncs)));
    }
    boxes.push(
      table("stsc", [stsc.length / 3].concat(stsc)),
      table("stsz", [0, track.sizes.length].concat(track.sizes)),
      large ? box("co64", uint32s([0, offsets.length]), uint64s(offsets)) : table("stco", [offsets.length].concat(offsets))
    );
    return box("stbl", ...boxes);
  }

  function buildTrack(track, id, movieScale, offsets, large) {
    const movieDuration = Math.round((track.time / track.timescale) * movieScale);
    const sourceScale = timing(track.mvhd).timescale;
    // Dựng lại hộp cha, thay riêng những hộp con có trong "replace".
    const rebuild = (type, bytes, replace) =>
      box(type, ...children(bytes).map((c) => (replace[c.type] ? replace[c.type](c.bytes) : c.bytes)));

    return rebuild("trak", track.trak, {
      tkhd: (b) => withTrackHeader(b, id, movieDuration),
      edts: (b) => withEdits(b, movieScale / sourceScale),
      mdia: (mdia) =>
        rebuild("mdia", mdia, {
          mdhd: (b) => withTiming(b, track.time),
          minf: (minf) => rebuild("minf", minf, { stbl: () => sampleTable(track, offsets, large) }),
        }),
    });
  }

  function buildMovie(tracks, offsets, large) {
    const movieScale = timing(tracks[0].mvhd).timescale;
    const duration = Math.max(...tracks.map((t) => Math.round((t.time / t.timescale) * movieScale)));
    const mvhd = withTiming(tracks[0].mvhd, duration);
    viewOf(mvhd).setUint32(mvhd.length - 4, tracks.length + 1); // next_track_ID
    return box("moov", mvhd, ...tracks.map((t, i) => buildTrack(t, i + 1, movieScale, offsets[i], large)));
  }

  // Nhận [file hình, file tiếng] dạng Blob, trả về các mảnh để tạo Blob kết quả.
  async function mux(files) {
    const tracks = await Promise.all(files.map(readTrack));
    const order = tracks
      .flatMap((track, t) => track.chunks.map((chunk, c) => ({ t, c, chunk })))
      .sort((a, b) => a.chunk.time - b.chunk.time || a.t - b.t);

    const text = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
    const ftyp = box("ftyp", text("isom"), uint32s([512]), text("isomiso2avc1mp41"));
    const dataSize = order.reduce((sum, { chunk }) => sum + chunk.length, 0);
    // Gần 4 GB trở lên phải dùng vị trí 64-bit; chừa 64 MB cho mục lục.
    const large = dataSize > MAX_UINT32 - 64 * 1024 * 1024;
    const mdatHeader = large ? 16 : HEADER;

    const offsets = tracks.map((track) => track.chunks.map(() => 0));
    // Bảng vị trí có độ dài cố định nên kích thước moov không đổi sau khi điền vị trí thật.
    let at = ftyp.length + buildMovie(tracks, offsets, large).length + mdatHeader;
    for (const { t, c, chunk } of order) {
      offsets[t][c] = at;
      at += chunk.length;
    }

    const mdat = new Uint8Array(mdatHeader);
    viewOf(mdat).setUint32(0, large ? 1 : dataSize + mdatHeader);
    mdat.set(text("mdat"), 4);
    if (large) viewOf(mdat).setBigUint64(8, BigInt(dataSize + mdatHeader));
    return [ftyp, buildMovie(tracks, offsets, large), mdat, ...order.map(({ chunk }) => chunk.data)];
  }

  globalThis.DriveSaverMux = { mux, FormatError };
})();
