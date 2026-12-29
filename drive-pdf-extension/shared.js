// Dùng chung cho service worker và trang tải cả thư mục.

// Chạy trong trang: cho biết có đang mở video không và các luồng MP4 mà Drive đã cung cấp.
function readVideo() {
  const fileId = /\/file\/(?:u\/\d+\/)?d\/([\w-]+)/.exec(location.pathname)?.[1];
  const responses = window.__driveSaverVideos;
  // Trình phát có thể hiện ra chậm hơn danh sách luồng, nên một trong hai dấu hiệu là đủ.
  const playing = responses?.has(fileId) || [...document.querySelectorAll("iframe")].some(
    (f) => /^https:\/\/(youtube\.googleapis|www\.youtube)\.com\/embed\//.test(f.src) && f.offsetWidth > 0 && f.offsetHeight > 0
  );
  if (!playing) return null;

  if (!responses?.size) return { problem: "not-captured" };

  if (!responses.has(fileId)) return { problem: "not-captured" };

  try {
    const raw = responses.get(fileId);
    const media = (typeof raw === "string" ? JSON.parse(raw) : raw).mediaStreamingData;
    const { streamingData } = JSON.parse(media.serializedHouseBrandPlayerResponse);
    const title =
      document.querySelector('meta[itemprop="name"]')?.content ||
      document.title.replace(/ [-–] Google Drive$/, "");
    const pick = (list) =>
      (list ?? []).map(({ url, width, height, mimeType, bitrate, approxDurationMs, contentLength, qualityLabel }) => ({
        url,
        width: width ?? 0,
        height: height ?? 0,
        mimeType,
        // Ví dụ 1920×1032 vẫn được Drive gọi là 1080p.
        quality: parseInt(qualityLabel) || Math.min(width ?? 0, height ?? 0),
        bitrate: bitrate ?? 0,
        exactSize: Number(contentLength) || 0,
        size: Number(contentLength) || Math.round(((bitrate || 0) * (approxDurationMs || 0)) / 8000),
      }));
    return {
      title,
      combined: pick(streamingData.formats), // có sẵn cả hình lẫn tiếng
      separate: pick(streamingData.adaptiveFormats), // chỉ hình hoặc chỉ tiếng
    };
  } catch {
    return { problem: "no-stream" };
  }
}

const PROBLEMS = {
  "not-captured": ["Chưa đọc được video", "Tải lại trang (F5), chờ video hiện ra rồi bấm lại."],
  "no-stream": ["Drive chưa có bản MP4", "Video có thể còn đang được Drive xử lý. Thử lại sau."],
};

const PDF_FILES = ["save.js", "panel.js", "pdf.js", "content.js"];
const VIDEO_FILES = ["save.js", "panel.js", "mp4mux.js", "video.js"];

function isGoogleVideo(url) {
  const { protocol, hostname } = new URL(url);
  return protocol === "https:" && /\.(drive\.google|googlevideo)\.com$/.test(hostname);
}

// Mỗi mức chất lượng một bản, nét nhất trước. Mỗi bản có 1 file (đủ hình và tiếng) hoặc 2 file cần ghép.
function downloadOptions({ combined, separate }) {
  const usable = (list, type) => list.filter((f) => isGoogleVideo(f.url) && type.test(f.mimeType));
  const sound = usable(separate, /^audio\/mp4/).sort((a, b) => b.bitrate - a.bitrate)[0];
  const ready = usable(combined, /^video\/mp4/).map((f) => ({ ...f, files: [f] }));
  const pictures = usable(separate, /^video\/mp4/).map((f) => ({ ...f, size: f.size + (sound?.size ?? 0), files: [f, sound] }));

  // Cùng mức thì ưu tiên H.264 vì máy nào cũng phát được, rồi tới bản có sẵn cả hình lẫn tiếng.
  const rank = (f) => (/avc1/.test(f.mimeType) ? 2 : 0) + (f.files.length === 1 ? 1 : 0);
  const byQuality = new Map();
  for (const option of [...ready, ...(sound ? pictures : [])]) {
    const current = byQuality.get(option.quality);
    if (!current || rank(option) > rank(current)) byQuality.set(option.quality, option);
  }
  return [...byQuality.values()]
    .sort((a, b) => b.quality - a.quality)
    .map(({ quality, width, height, size, files }) => ({
      quality,
      width,
      height,
      size,
      files: files.map(({ url, exactSize }) => ({ url, exactSize })),
    }));
}

function mp4Name(title) {
  const base = title
    .replace(/\.(mp4|mov|mkv|webm|avi|m4v|wmv|flv|3gp|mpe?g)$/i, "")
    .replace(/[\\/:*?"<>|~\p{Cc}\p{Cf}]/gu, "_")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 150);
  return `${base || "video"}.mp4`;
}
